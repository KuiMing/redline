"""uv run --frozen python tests/parity/ai/run.py /path/to/python-baseline"""

import asyncio
import json
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
BASE = Path(sys.argv[1]).resolve()
if not (BASE / "red_army_policy/policy.py").is_file():
    raise SystemExit(f"Missing Red Army policy under {BASE}")
sys.path.insert(0, str(BASE))

from cases import projections
from red_army_policy import action_submitter, run_red_army_turn
from red_army_policy.policy import SubmitDeferred, step
from red_army_policy.scoring import candidate_signature
from server import red_army_ai_runtime as runtime
from server.cards import Card
from server.game import Game
from server.game_models import GamePhase, TurnPhase


def wire(action):
    """Only translate dispatch fields; do not invent omitted targets or base choices."""
    kind = action["kind"]
    if kind == "resolve_pending_choice":
        return {"action": "resolve_choice", "choice_id": action.get("choice_id"),
                "index": action.get("indices", action.get("index"))}
    if kind == "move_organization":
        return {"action": "move", "from": action["from_town"], "to": action["to_town"], "mode": action["mode"]}
    fields = ("index", "mode", "name", "target_player_id", "target_player_ids", "guess", "town", "label")
    return {"action": "advance" if kind == "advance_turn" else kind,
            **{key: action[key] for key in fields if key in action}}


class Projection:
    def __init__(self, state):
        self.view = state
        self.turn_log = {"purchased_cards_this_turn": [None] * state.get("purchased_cards_this_turn_count", 0)}

    def state(self, player_id):
        assert player_id == "red"
        return dict(self.view)


def ranked(state):
    # Enumerate every effective fallback with the baseline's own rejection signatures.
    # The actual three-attempt budget is tested separately on the live dispatch path.
    game = Projection(state)
    excluded, actions = set(), []

    def capture(action):
        signature = candidate_signature(action)
        if signature in excluded:
            raise RuntimeError(f"Repeated excluded signature: {signature}")
        excluded.add(signature)
        actions.append(wire(action))
        raise SubmitDeferred

    capture.accepts_action = True
    while True:
        try:
            step(game, "red", excluded_signatures=excluded, pre_submit=capture)
            return actions
        except SubmitDeferred:
            if state.get("pending_choice") or state.get("turn_phase") == "event":
                return actions


RUNS = {
    "handoff": (6, "事件→三張資源→換手→停止"),
    "reaction": (2, "政工部觸發對方爆料黑幕，等待對方"),
    "fallback": (1, "內鬥與分神皆無庫存，政工部失敗後改試統戰部"),
    "budget": (1, "注入連續拒絕，三張手牌後尚有 advance"),
    "refresh": (2, "只拒絕首張一次，成功後重讀手牌並清空排除清單"),
    "security": (2, "國安部指定天津的蒙古組織，有手牌可支付"),
    "blocked": (2, "國安部指定天津的蒙古組織，無手牌支付盟旗學校"),
    "optional": (1, "中紀委可棄零張"),
    "discard": (1, "事件強制三選二，min_count=null"),
}


def resource(name):
    kind = "propaganda" if name == "追隨者" else "money"
    return Card(name, kind, {kind: 1})


def fixture(name):
    game = Game([("red", "Red"), ("a", "A")], factions={"red": "red_army", "a": "mongol"})
    assert game.game_phase == GamePhase.BASE_SELECTION
    red, other = game.players
    other.base, other.organizations = "烏蘭巴托", {"烏蘭巴托": 1}
    game.pending_base_choices = {}
    game.game_phase = GamePhase.MAIN
    game.current_event = {"name": "Idle", "type": "idle"}
    game.current_player_index = game.round_start_player_index = 0
    game.ai_red_army_player_id = red.id
    game.purchase_area = []
    game.purchase_deck.draw_pile = []
    for player in game.players:
        player.moves_left = 0
        player.resources = {"money": 0, "propaganda": 0}
        player.hand = []
        player.deck.draw_pile = [resource("追隨者") for _ in range(6)]
        player.deck.discard_pile = []
    if name in ("handoff", "budget", "refresh", "discard", "optional"):
        red.hand = [resource(card) for card in ("追隨者", "樂捐者", "追隨者")]
    if name in ("handoff", "budget", "refresh"):
        game.turn_log["red_army_action_count"] = 1
    if name == "handoff":
        game.turn_phase = TurnPhase.EVENT
    if name == "fallback":
        game.static_purchase_supply.update({"內鬥": 0, "分神": 0})
    if name in ("security", "blocked"):
        other.organizations["天津"] = 1
    if name == "security":
        red.hand = [resource("追隨者")]
    if name == "reaction":
        other.hand = [Card("爆料黑幕", "action")]
    if name == "discard":
        game._apply_event_effect_discard_self(red, 2, "failure")
    if name == "optional":
        game._activated_faction_action(red, "中紀委")
    if game.pending_choice:
        game.pending_choice["choice_id"] = "ch1"
    return game


def trace(name, ticks):
    game = fixture(name)
    history = []
    submit = action_submitter.submit
    reject_once = name == "refresh"

    def dispatch(game, player_id, action):
        nonlocal reject_once
        if name == "budget" or reject_once:
            reject_once = False
            return {"error": "test rejection"}
        return submit(game, player_id, action)

    for _ in range(ticks):
        if (game.pending_choice or {}).get("player_id") == "red":
            game.pending_choice["choice_id"] = "ch1"
        with patch.object(action_submitter, "submit", dispatch):
            run = run_red_army_turn(game, "red", max_successful_actions=1)
        attempts = []
        for decision in run.decisions:
            action = decision.get("chosen_submitted_action", decision["chosen"])
            error = action_submitter.action_error_message(decision["submit_result"])
            attempts.append({**wire(action), "result": error or "accepted"})
        red = game.players[0]
        history.append({
            "attempts": attempts, "actor": game.current_player().id, "phase": game.turn_phase.value,
            "hand": [card.name for card in red.hand], "resources": dict(red.resources),
            "used": game.turn_log["red_army_action_count"], "pending": (game.pending_choice or {}).get("player_id"),
            "choice": (game.pending_choice or {}).get("choice_key"), "organizations": dict(game.players[1].organizations),
            "stalled": run.status.startswith("blocked_"),
        })
    return history


async def pacing(mode):
    game = fixture("handoff")
    runtime.set_public_hold(game, True)
    events, time = [], 0.0

    async def sleep(delay):
        nonlocal time
        time += delay
        if time > 60:
            raise RuntimeError("AI did not release the public hold")
        if mode == "ack" and game.ai_red_army_ack:
            runtime.acknowledge_ai_turn(game)

    async def broadcast():
        ack = game.ai_red_army_ack
        state = "hold" if ack and not ack["released"] else game.current_player().id
        events.append(f"{round(time * 1000)}:{state}")

    try:
        await runtime.drive_red_army_turns(mode, game, broadcast, sleep=sleep, clock=lambda: time)
    finally:
        runtime.forget_game(mode)
    return " → ".join(events)


def compact(action):
    name = action["action"]
    if name == "play_card":
        name = f'{action["mode"]}[{action["index"]}]'
    elif name == "buy_card":
        name = f'buy[{action["index"]}]'
    elif name == "move":
        name = f'{action["mode"]}:{action["from"]}→{action["to"]}'
    elif name == "faction_action":
        name = action["name"]
    elif name == "resolve_choice":
        name = f'{action["choice_id"]}:{action["index"]}'
    elif name == "set_base":
        name = f'base:{action.get("label")}/{action.get("town")}'
    if "target_player_id" in action:
        name += "@" + action["target_player_id"]
    if action.get("result", "accepted") != "accepted":
        name += "✗"
    return name


def summary(value):
    if isinstance(value, str):
        return value
    if not value:
        return "stop"
    if "attempts" not in value[0]:
        return " > ".join(map(compact, value))
    steps = ["/".join(map(compact, tick["attempts"])) or "stop" for tick in value]
    last = value[-1]
    end = "pending:" + last["pending"] if last["pending"] else "actor:" + last["actor"]
    if last["stalled"]:
        end = "stalled, " + end
    return " → ".join(steps) + "; " + end


def first_diff(left, right, path=""):
    if isinstance(left, list) and isinstance(right, list):
        for i, (a, b) in enumerate(zip(left, right)):
            if a != b:
                return first_diff(a, b, f"{path}[{i}]")
        return f"{path}.length {len(left)}→{len(right)}"
    if isinstance(left, dict) and isinstance(right, dict):
        for key in dict.fromkeys([*left, *right]):
            if key not in left or key not in right or left[key] != right[key]:
                return first_diff(left.get(key, "missing"), right.get(key, "missing"), f"{path}.{key}")
    return f"{path} {left!r}→{right!r}"


DISCARD_FIX = "e2d161b packages/ai/targets.ts；docs/records/typescript-local/contracts.md:69 min_count ?? count"
TURN_FIX = "2ce7958 packages/ai/index.ts；packages/ai/index.test.ts: "


def row(key, condition, expected, actual, *, action, source, entry, fix=None):
    evidence = f"tests/parity/ai/run.py#{key}"
    if key == "run-blocked":
        evidence += "; " + expected[1]["attempts"][0]["result"]
    status = "match"
    if expected != actual:
        status = "intentional" if fix else "different"
        evidence += "; " + first_diff(expected, actual, "result")
        if fix:
            evidence += "; " + fix
    # For reviewed departures check the full dispatch, not just its human-readable label.
    def display(value):
        if "--port" in sys.argv[2:] and key in {"base-select", "missing-choice-id", "run-blocked"}:
            return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return summary(value)

    return {"id": "ai/" + key, "condition": condition, "action": action, "source": source, "entry": entry,
            "expected": display(expected), "actual": display(actual), "status": status, "evidence": evidence}


def audit():
    cases = list(projections())
    answers = [[], [0, 1]]
    payload = {"projections": [state for _, _, state in cases], "answers": answers,
               "runs": [{"name": key, "ticks": ticks} for key, (ticks, _) in RUNS.items()]}
    ts = json.loads(subprocess.check_output(
        ["node", "--import", "tsx", str(Path(__file__).with_name("probe.ts"))],
        input=json.dumps(payload, ensure_ascii=False), text=True,
    ))
    for (key, condition, state), actual in zip(cases, ts["rankings"], strict=True):
        expected = ranked(state)
        choice = key.startswith("choice-")
        fix = None
        if key in ("choice-fixed", "choice-omitted") and expected and actual:
            if expected[0]["index"] == [] and actual == [{**expected[0], "index": [0, 1]}]:
                fix = DISCARD_FIX
        if expected and not actual:
            if key in ("twins-legacy", "twins-other"):
                fix = TURN_FIX + "only accepts unambiguous legacy turns"
            if key in ("winner", "hk-wait"):
                fix = TURN_FIX + "respects special owners before ordinary turns"
        yield row(key, condition, expected, actual, fix=fix,
                  action="送出選擇索引" if choice else "比對全部有效候選、順序與目標",
                  source="red_army_policy/target_selector.py:select_pending_choice_submission" if choice else "red_army_policy/policy.py:step",
                  entry="packages/ai/targets.ts:choiceIndex" if choice else "packages/ai/index.ts:candidates")
    for (key, (ticks, condition)), actual in zip(RUNS.items(), ts["traces"], strict=True):
        expected = trace(key, ticks)
        fix = None
        if key == "discard":
            rejected = {"action": "resolve_choice", "choice_id": "ch1", "index": [], "result": "Invalid choice count"}
            accepted = {**rejected, "index": [0, 1], "result": "accepted"}
            corrected = {**expected[0], "attempts": [accepted], "hand": ["追隨者"],
                         "choice": None, "pending": None, "stalled": False}
            if expected[0]["attempts"] == [rejected] * 3 and expected[0]["stalled"] and actual == [corrected]:
                fix = DISCARD_FIX
        yield row("run-" + key, condition, expected, actual, fix=fix,
                  action="逐步比較提交、拒絕(✗)、手牌、資源、待選與停止",
                  source="red_army_policy/policy.py:run_red_army_turn", entry="packages/room/session.ts:Session.fire/decide")
    for mode, condition in [("ack", "公開顯示，等待 200ms 後確認"), ("timeout", "公開顯示，無人確認")]:
        yield row("pace-" + mode, condition, asyncio.run(pacing(mode)), ts["pacing"][mode],
                  action="虛擬時鐘記錄每次推進、等待與換手（ms）",
                  source="server/red_army_ai_runtime.py:drive_red_army_turns", entry="packages/room/session.ts:Session.fire")
    for indices, actual in zip(answers, ts["legality"], strict=True):
        answer = {"kind": "resolve_pending_choice", "choice_id": "ch1", "indices": indices}
        result = action_submitter.submit(fixture("discard"), "red", answer)
        expected = action_submitter.action_error_message(result) or "accepted"
        yield row(f"legal-discard-{len(indices)}", "事件強制三選二，略過策略", expected, actual,
                  action=f"兩引擎皆直接提交 {indices}", source="server/game_card_play.py:_resolve_multi_card_choice",
                  entry="packages/engine/card-play.ts:_resolve_multi_card_choice")


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        rows = list(audit())
    print(json.dumps(rows, ensure_ascii=False))
