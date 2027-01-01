"""Lobby formation routes: create/join/resume a room, choose faction/base,
mark ready, and start the game — the pre-game-start state machine.

Once /start hands a game_id off to `manager.games[game_id]`, everything
past that point (websocket connections, in-game state, reaction timeouts)
is a separate concern that stays in main.py. This is a verbatim move from
main.py, not a rewrite — nothing about the logic changed.
"""

import json
import secrets
import threading
import time
import uuid
from collections import OrderedDict

from fastapi import APIRouter

from server.faction_presentation import faction_base_resolved, faction_category
from server.game import Game, GamePhase, STATIC_PURCHASE_CARD_SUPPLY, TurnPhase
from server.game_catalog import FACTIONS_PATH, load_json
from server.game_manager import manager
from server.red_army_ai_runtime import forget_game

router = APIRouter()

lobby = {}        # {game_id: [(player_id, name)]}
lobby_hosts = {}  # {game_id: host_player_id}
lobby_factions = {}  # {game_id: {player_id: faction_id}}
lobby_bases = {}  # {game_id: {player_id: base_name}}
lobby_ready = {}  # {game_id: {player_id: bool}}
lobby_market_mode = {}  # {game_id: "sample_53" | "all_cards"}
lobby_player_credentials = {}  # {game_id: {player_id: {device_id, resume_token}}}
lobby_ai_red_army = {}  # {game_id: bool} — host-owned toggle; see set_ai_red_army(). Defaults
# to False (off) for every room so existing human-vs-human flow is unchanged
# unless the host opts in. Immutable once manager.games[game_id] exists.

lobby_control_mode = {}  # {game_id: "computer" | "joycon"} — fixed by the creator at /create
lobby_joycon_count = {}  # {game_id: int 1..4 | None} — controllers paired before the room existed
lobby_create_requests = OrderedDict()  # {request id: (created_at, canonical payload, create response)}
_lobby_create_lock = threading.Lock()
CREATE_REQUEST_TTL_SECONDS = 15 * 60
CREATE_REQUEST_CACHE_MAX = 512

# A synthetic "virtual seat" player_id prefix used only inside start_game()
# when lobby_ai_red_army[game_id] is True — never written into `lobby`,
# `lobby_ready`, or `lobby_player_credentials` (it is not a human join and
# must never be resumable/connectable like one). See start_game().
AI_RED_ARMY_PLAYER_ID_PREFIX = "ai-red-army-"
AI_RED_ARMY_PLAYER_NAME = "AI 紅軍"


def _ai_red_army_player_id(game_id: str) -> str:
    return f"{AI_RED_ARMY_PLAYER_ID_PREFIX}{game_id}"


def _max_human_players(game_id: str) -> int:
    """Room capacity for human joiners. Normally 4; capped at 3 when AI Red
    Army is enabled for this room, since the 4th seat is always the AI's."""
    return 3 if lobby_ai_red_army.get(game_id) else 4


def _parse_create_settings(payload: dict):
    """Validate the start-flow settings sent with /create. Absent keys keep the
    legacy defaults, so a bare /create is unchanged. Returns (settings, error)."""
    ai_red_army = payload.get("ai_red_army", False)
    if not isinstance(ai_red_army, bool):
        return None, "Invalid value"
    market_mode = payload.get("market_mode", "sample_53")
    if market_mode not in {"sample_53", "all_cards"}:
        return None, "Invalid game difficulty"
    control_mode = payload.get("control_mode", "computer")
    if control_mode not in {"computer", "joycon"}:
        return None, "Invalid control mode"
    count = payload.get("joycon_count")
    if control_mode == "joycon":
        # bool is an int subclass; reject it explicitly.
        if not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= 4:
            return None, "Joy-Con count must be between 1 and 4"
        if ai_red_army and count > 3:
            return None, "AI 紅軍佔用一個席位，最多只能配對 3 支 Joy-Con"
    elif count is not None:
        return None, "Joy-Con count requires Joy-Con control mode"
    return {
        "ai_red_army": ai_red_army,
        "market_mode": market_mode,
        "control_mode": control_mode,
        "joycon_count": count,
    }, None


def _prune_create_requests(now: float) -> None:
    """Drop expired credential-bearing replay records in insertion order."""
    while lobby_create_requests:
        _, (created_at, _, _) = next(iter(lobby_create_requests.items()))
        if now - created_at <= CREATE_REQUEST_TTL_SECONDS:
            break
        lobby_create_requests.popitem(last=False)


@router.post("/create")
def create_room(payload: dict = None):
    payload = payload or {}
    settings, error = _parse_create_settings(payload)
    if error:
        return {"error": error}
    assert settings is not None
    request_id = payload.get("create_request_id")
    if request_id is not None:
        if not isinstance(request_id, str) or not 16 <= len(request_id) <= 200:
            return {"error": "Invalid create request id"}
        signature = json.dumps({
            "name": str(payload.get("name") or "").strip(),
            "device_id": str(payload.get("device_id") or "").strip(),
            **settings,
        }, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        # The lookup and room creation are one critical section. Concurrent retries
        # with the same high-entropy key can therefore create only one room.
        with _lobby_create_lock:
            now = time.monotonic()
            _prune_create_requests(now)
            previous = lobby_create_requests.get(request_id)
            if previous:
                _, previous_signature, previous_response = previous
                if previous_signature != signature:
                    return {"error": "Create request payload conflict"}
                return dict(previous_response)
            # Capacity eviction applies only to a genuinely new request. A replay
            # at capacity must be served before its oldest record can be evicted.
            while len(lobby_create_requests) >= CREATE_REQUEST_CACHE_MAX:
                lobby_create_requests.popitem(last=False)
            response = _create_room(payload, settings)
            lobby_create_requests[request_id] = (now, signature, dict(response))
            return response
    return _create_room(payload, settings)


def _create_room(payload: dict, settings: dict):
    game_id = manager.create_room()
    host_id = str(uuid.uuid4())

    # 建房者的「行動代號」以前被無聲忽略（永遠叫 host）；現在採用前端帶來的名字，
    # 空值才 fallback 成 host（2026-07-18 自動桌測發現，2026-07-19 修正）。
    host_name = str(payload.get("name") or "").strip() or "host"
    lobby[game_id] = [(host_id, host_name)]  # host is immediately in lobby
    lobby_hosts[game_id] = host_id
    lobby_factions[game_id] = {}
    lobby_bases[game_id] = {}
    lobby_ready[game_id] = {host_id: False}
    lobby_market_mode[game_id] = settings["market_mode"]
    lobby_ai_red_army[game_id] = settings["ai_red_army"]
    lobby_control_mode[game_id] = settings["control_mode"]
    lobby_joycon_count[game_id] = settings["joycon_count"]
    device_id = str(payload.get("device_id") or "").strip()
    resume_token = secrets.token_urlsafe(32)
    lobby_player_credentials[game_id] = {
        host_id: {"device_id": device_id, "resume_token": resume_token}
    }

    return {"game_id": game_id, "host_id": host_id, "resume_token": resume_token}


@router.post("/join")
def join_game(payload: dict):
    game_id = payload.get("game_id")
    name = str(payload.get("name") or "").strip()
    requested_player_id = str(payload.get("player_id") or "").strip()
    device_id = str(payload.get("device_id") or "").strip()
    requested_resume_token = str(payload.get("resume_token") or "").strip()

    if game_id not in lobby:
        return {"error": "Game not found"}

    if not name:
        return {"error": "Name required"}

    credentials = lobby_player_credentials.setdefault(game_id, {})
    if requested_player_id:
        for idx, (pid, _) in enumerate(lobby[game_id]):
            if pid != requested_player_id:
                continue
            credential = credentials.get(pid) or {}
            token_matches = bool(requested_resume_token) and secrets.compare_digest(
                requested_resume_token, str(credential.get("resume_token") or "")
            )
            device_matches = bool(device_id) and device_id == credential.get("device_id")
            if credential and not (token_matches or device_matches):
                return {"error": "Resume authentication failed"}
            lobby[game_id][idx] = (requested_player_id, name)
            lobby_ready.setdefault(game_id, {}).setdefault(requested_player_id, False)
            return {
                "player_id": requested_player_id,
                "resume_token": credential.get("resume_token"),
                "resumed": True,
            }

    if len(lobby[game_id]) >= _max_human_players(game_id):
        return {"error": "Room full"}

    player_id = str(uuid.uuid4())
    resume_token = secrets.token_urlsafe(32)
    lobby[game_id].append((player_id, name))
    lobby_ready.setdefault(game_id, {})[player_id] = False
    credentials[player_id] = {"device_id": device_id, "resume_token": resume_token}
    return {"player_id": player_id, "resume_token": resume_token, "resumed": False}


@router.post("/resume")
def resume_game(payload: dict):
    game_id = str(payload.get("game_id") or "").strip()
    player_id = str(payload.get("player_id") or "").strip()
    device_id = str(payload.get("device_id") or "").strip()
    resume_token = str(payload.get("resume_token") or "").strip()
    if game_id not in lobby:
        return {"error": "Game not found"}
    seat = next(((pid, name) for pid, name in lobby[game_id] if pid == player_id), None)
    if seat is None:
        return {"error": "Player not found in lobby"}
    credential = lobby_player_credentials.get(game_id, {}).get(player_id) or {}
    token_matches = bool(resume_token) and secrets.compare_digest(
        resume_token, str(credential.get("resume_token") or "")
    )
    device_matches = bool(device_id) and device_id == credential.get("device_id")
    if not credential or not (token_matches or device_matches):
        return {"error": "Resume authentication failed"}
    return {
        "success": True,
        "game_id": game_id,
        "player_id": player_id,
        "name": seat[1],
        "resume_token": credential.get("resume_token"),
        "started": manager.games.get(game_id) is not None,
        "faction_id": lobby_factions.get(game_id, {}).get(player_id),
        "base": lobby_bases.get(game_id, {}).get(player_id),
    }


def _required_faction_for_player(game_id: str, player_id: str):
    """Return the faction forced by the remaining-seat rule, if any.

    Never applies when AI Red Army is enabled for this room: the red_army
    seat is already filled by the AI, no human seat is ever forced into it
    (and choose_faction() rejects a human trying to pick it anyway), so a
    room full of 4 humans must distribute entirely across non-red_army
    factions instead of being made to wait on a 4th that will never come.
    """
    if lobby_ai_red_army.get(game_id):
        return None
    players = lobby.get(game_id, [])
    chosen = lobby_factions.get(game_id, {})
    has_red_army = any(fid == 'red_army' for fid in chosen.values())
    if len(players) == 4 and not has_red_army and players[-1][0] == player_id:
        return 'red_army'
    return None


def _player_token_valid(game_id: str, player_id, payload: dict) -> bool:
    """A seat mutation must prove ownership of that seat. Fail closed: a seat
    with no stored credential is rejected, so a public player_id alone (the
    /lobby payload exposes them) is never enough."""
    if not isinstance(game_id, str) or not isinstance(player_id, str):
        return False
    credential = lobby_player_credentials.get(game_id, {}).get(player_id)
    if not credential:
        return False
    supplied = payload.get("resume_token")
    expected = credential.get("resume_token")
    if not isinstance(supplied, str) or not isinstance(expected, str):
        return False
    supplied = supplied.strip()
    if not supplied or not expected:
        return False
    # Encode to bytes: compare_digest raises TypeError on non-ASCII str.
    return secrets.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8"))


def _host_token_valid(game_id: str, player_id, payload: dict) -> bool:
    """Host mutations must prove ownership of the host seat (see _player_token_valid)."""
    return _player_token_valid(game_id, player_id, payload)


@router.post("/market-mode")
def set_lobby_market_mode(payload: dict):
    game_id = payload.get("game_id")
    player_id = payload.get("player_id")
    market_mode = payload.get("market_mode")

    if game_id not in lobby:
        return {"error": "Game not found"}
    if lobby_hosts.get(game_id) != player_id:
        return {"error": "Only host can change game difficulty"}
    if not _host_token_valid(game_id, player_id, payload):
        return {"error": "Host authentication failed"}
    if manager.games.get(game_id) is not None:
        return {"error": "Game already started"}
    if market_mode not in {"sample_53", "all_cards"}:
        return {"error": "Invalid game difficulty"}

    lobby_market_mode[game_id] = market_mode
    return {"success": True, "market_mode": market_mode}


@router.post("/ai-red-army")
def set_ai_red_army(payload: dict):
    """Host-owned lobby toggle: when enabled, the red_army seat is taken
    over by the red_army_policy engine as soon as /start runs (see
    start_game() below) instead of being joinable by a human. Three
    distinct rejection cases, enforced server-side (not just hidden in the
    UI) — a non-host caller, a non-boolean value, and any attempt to
    change it once the game has actually started.
    """
    game_id = payload.get("game_id")
    player_id = payload.get("player_id")
    enabled = payload.get("enabled")

    if game_id not in lobby:
        return {"error": "Game not found"}
    if lobby_hosts.get(game_id) != player_id:
        return {"error": "Only host can change AI Red Army setting"}
    if not _host_token_valid(game_id, player_id, payload):
        return {"error": "Host authentication failed"}
    if manager.games.get(game_id) is not None:
        return {"error": "Game already started"}
    if not isinstance(enabled, bool):
        return {"error": "Invalid value"}

    if enabled:
        if any(fid == 'red_army' for fid in lobby_factions.get(game_id, {}).values()):
            return {"error": "請先取消已選擇紅軍的玩家，才能開啟 AI 紅軍"}
        if len(lobby.get(game_id, [])) > 3:
            return {"error": "房間人數已達上限，無法開啟 AI 紅軍"}

    lobby_ai_red_army[game_id] = enabled
    return {"success": True, "ai_red_army": lobby_ai_red_army[game_id]}


def _load_factions_by_id():
    return {f['id']: f for f in load_json(FACTIONS_PATH)['factions']}


def _base_towns(by_id, faction_id):
    groups = faction_base_resolved(by_id, faction_id)
    return {town for towns in groups.values() for town in towns}


def _reserved_base_error(by_id, faction_id, base_name):
    if base_name and faction_id != 'red_army' and _base_towns(by_id, 'red_army') == {base_name}:
        return {"error": f"{base_name}是紅軍唯一的起始基地，請選擇其他城鎮"}
    return None


@router.post("/start")
def start_game(payload: dict):
    game_id = payload.get("game_id")
    player_id = payload.get("player_id")

    if game_id not in lobby:
        return {"error": "Game not found"}

    ai_enabled = bool(lobby_ai_red_army.get(game_id))
    human_players = lobby[game_id]
    effective_player_count = len(human_players) + (1 if ai_enabled else 0)
    if effective_player_count < 2:
        return {"error": "Need at least 2 players"}

    if lobby_hosts.get(game_id) != player_id:
        return {"error": "Only host can start"}
    if not _host_token_valid(game_id, player_id, payload):
        return {"error": "Host authentication failed"}

    ready = lobby_ready.setdefault(game_id, {})
    for pid, _ in human_players:
        ready.setdefault(pid, False)
    if any(not ready.get(pid, False) for pid, _ in human_players):
        return {"error": "All players must be ready before start"}

    # For test/setup endpoints that already created a live game state,
    # preserve the prepared runtime instead of rebuilding a fresh one.
    if manager.games.get(game_id) is not None:
        return {"success": True, "reused": True}

    game_chosen = dict(lobby_factions.get(game_id, {}))
    if len(game_chosen) != len(human_players):
        return {"error": "All players must choose factions first"}
    human_red_army_count = sum(1 for fid in game_chosen.values() if fid == 'red_army')
    if ai_enabled:
        # choose_faction() already rejects a human picking red_army while AI
        # is on, but this is a server-authoritative invariant, not merely a
        # UI affordance — re-check it here too rather than trusting the
        # caller never raced around that guard.
        if human_red_army_count != 0:
            return {"error": "AI 紅軍已啟用，紅軍席位不可由玩家選擇"}
    elif human_red_army_count != 1:
        return {"error": "必須有且只能有一名玩家選擇紅軍，才能啟動行動"}

    chosen_bases = dict(lobby_bases.get(game_id, {}))
    by_id = _load_factions_by_id()
    for pid, _ in human_players:
        if error := _reserved_base_error(by_id, game_chosen.get(pid), chosen_bases.get(pid)):
            return error

    # When AI Red Army is enabled, the red_army seat is filled by a synthetic
    # "virtual seat" player — never added to `lobby`/`lobby_ready`/
    # `lobby_player_credentials` (it is not a human join, must never be
    # resumable or websocket-connectable like one), only ever handed to the
    # Game constructor below so the authoritative engine has a real Player
    # object to run turns/hand/resources against — exactly like a human
    # red_army player would get. game.ai_red_army_player_id (set further
    # down) is what server/red_army_ai_runtime.py's wake-up hook looks for.
    player_list = list(human_players)
    ai_player_id = None
    if ai_enabled:
        ai_player_id = _ai_red_army_player_id(game_id)
        player_list.append((ai_player_id, AI_RED_ARMY_PLAYER_NAME))
        game_chosen[ai_player_id] = 'red_army'

    # Pass the real chosen factions into the constructor rather than overriding
    # player.faction_id afterward: Game.__init__ may resolve the game's first
    # event card before returning (some are "auto" and restricted to a specific
    # faction, e.g. player_faction: "red_army"), and an override applied only
    # after construction is too late — that first event has already resolved
    # against whichever player construction's own random assignment happened
    # to pick, not the player who actually chose that faction in the lobby.
    game = Game(player_list, market_mode=lobby_market_mode.get(game_id, "sample_53"), factions=game_chosen)
    if ai_player_id:
        game.ai_red_army_player_id = ai_player_id
        game.ai_red_army_status = {"state": "idle"}
    game.faction_by_id = {f["id"]: f for f in game.factions}
    game.faction_by_id.update({
        "uyghur_family": {
            "id": "uyghur_family",
            "name": "維吾爾",
            "camp": "uyghur",
            "bases": [
                {"name": "伊斯坦堡", "variant_faction": "uyghur_istanbul"},
                {"name": "慕尼黑", "variant_faction": "uyghur_munich"},
                {"name": "華盛頓", "variant_faction": "uyghur_washington"},
                {"name": "阿拉木圖", "variant_faction": "uyghur_almaty"},
            ],
        },
        "tibet_family": {
            "id": "tibet_family",
            "name": "西藏",
            "camp": "tibet",
            "bases": [
                {"name": "達蘭薩拉", "variant_faction": "tibet_dharamsala"},
                {"name": "德拉敦", "variant_faction": "tibet_dehradun"},
                {"name": "哲古宗", "variant_faction": "tibet_chogu"},
            ],
        },
    })
    chosen_base_names = [base for player_id, base in chosen_bases.items() if player_id in {p.id for p in game.players} and base]
    duplicate_bases = sorted({base for base in chosen_base_names if chosen_base_names.count(base) > 1})
    if duplicate_bases:
        return {"error": f"Base already taken: {'、'.join(duplicate_bases)}"}

    for player in game.players:
        base_name = chosen_bases.get(player.id)
        if not base_name:
            continue
        faction = game.faction_by_id.get(player.faction_id, {})
        if player.faction_id in {"uyghur_family", "tibet_family"}:
            variant_map = {b.get("name"): b.get("variant_faction") for b in faction.get("bases", [])}
            player.faction_id = variant_map.get(base_name, player.faction_id)
        player.base = base_name
        player.organizations = {base_name: 1}
    game.static_purchase_supply = dict(STATIC_PURCHASE_CARD_SUPPLY)
    for player in game.players:
        game._apply_setup_abilities(player)
    game.pending_base_choices = game._compute_pending_base_choices()
    if game.pending_base_choices:
        game.game_phase = GamePhase.BASE_SELECTION
    else:
        game._assign_starting_bases()
        game.game_phase = GamePhase.MAIN
        game.open_round_after_red()  # Red always acts last in a round
        if game.turn_phase in {TurnPhase.EVENT, TurnPhase.ACTION} and not game.current_event:
            game._start_event_phase()

    forget_game(game_id)  # no stale AI pacing state for a fresh game
    manager.games[game_id] = game
    manager.connections.setdefault(game_id, {})

    return {
        "success": True,
        "market_mode": lobby_market_mode.get(game_id, "sample_53"),
        "ai_red_army": ai_enabled,
    }


@router.post("/choose-faction")
def choose_faction(payload: dict):
    game_id = payload.get("game_id")
    player_id = payload.get("player_id")
    faction_id = payload.get("faction_id")
    base_name = payload.get("base_name")

    if game_id not in lobby:
        return {"error": "Game not found"}

    if player_id not in [pid for pid, _ in lobby[game_id]]:
        return {"error": "Player not found in lobby"}

    if not _player_token_valid(game_id, player_id, payload):
        return {"error": "Invalid player credentials"}

    if faction_id == 'red_army' and lobby_ai_red_army.get(game_id):
        return {"error": "AI 紅軍已啟用，紅軍席位由電腦控制，玩家不可選擇"}

    by_id = _load_factions_by_id() if base_name else {}

    # prevent duplicate category selection (主陣營唯一)
    taken = lobby_factions.get(game_id, {})
    wanted_category = faction_category(faction_id)
    required_faction = _required_faction_for_player(game_id, player_id)
    if required_faction and faction_id != required_faction:
        return {"error": "房間尚無紅軍；最後一個席位只能選擇紅軍"}
    if any(pid != player_id and faction_category(fid) == wanted_category for pid, fid in taken.items()):
        return {"error": "Faction category already taken"}

    if base_name:
        if base_name not in _base_towns(by_id, faction_id):
            return {"error": "Invalid base option"}
        if error := _reserved_base_error(by_id, faction_id, base_name):
            return error
        occupied_bases = lobby_bases.get(game_id, {})
        if any(pid != player_id and chosen_base == base_name for pid, chosen_base in occupied_bases.items()):
            return {"error": "Base already taken"}

    lobby_factions.setdefault(game_id, {})[player_id] = faction_id
    lobby_ready.setdefault(game_id, {})[player_id] = False
    if base_name:
        lobby_bases.setdefault(game_id, {})[player_id] = base_name
    else:
        lobby_bases.setdefault(game_id, {}).pop(player_id, None)
    return {"success": True, "factions": lobby_factions[game_id], "bases": lobby_bases.get(game_id, {})}


@router.post("/ready")
def set_ready(payload: dict):
    game_id = payload.get("game_id")
    player_id = payload.get("player_id")
    is_ready = bool(payload.get("ready"))

    if game_id not in lobby:
        return {"error": "Game not found"}
    if player_id not in [pid for pid, _ in lobby[game_id]]:
        return {"error": "Player not found in lobby"}
    if not _player_token_valid(game_id, player_id, payload):
        return {"error": "Invalid player credentials"}
    if is_ready and player_id not in lobby_factions.get(game_id, {}):
        return {"error": "Choose faction before ready"}

    ready = lobby_ready.setdefault(game_id, {})
    ready[player_id] = is_ready
    return {"success": True, "ready": ready}


@router.get("/lobby/{game_id}")
def lobby_state(game_id: str):
    if game_id not in lobby:
        return {"error": "Game not found"}

    ready = lobby_ready.setdefault(game_id, {})
    for pid, _ in lobby[game_id]:
        ready.setdefault(pid, False)

    return {
        "players": lobby[game_id],
        "host_id": lobby_hosts.get(game_id),
        "count": len(lobby[game_id]),
        "factions": lobby_factions.get(game_id, {}),
        "bases": lobby_bases.get(game_id, {}),
        "ready": ready,
        "started": manager.games.get(game_id) is not None,
        "market_mode": lobby_market_mode.get(game_id, "sample_53"),
        "ai_red_army": bool(lobby_ai_red_army.get(game_id, False)),
        "control_mode": lobby_control_mode.get(game_id, "computer"),
        "joycon_count": lobby_joycon_count.get(game_id),
        "required_faction_by_player": {
            pid: required
            for pid, _ in lobby[game_id]
            if (required := _required_faction_for_player(game_id, pid))
        },
    }
