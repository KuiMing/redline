"""強制棄牌的待決選擇只能讓手牌擁有者看到候選手牌。

武裝者／武裝小隊／武裝集團、誘導虛耗、天方奧援與時代加成（紅軍出牌）都會讓「目標玩家」從自己的手牌選牌棄掉，
`pending_choice.cards` 就是該玩家的完整手牌。出牌者與第三方只能知道有這個選擇（type／key／id／對象／來源／張數／公開提示），
不能看到候選牌名；選定之後進入棄牌堆的牌才是公開資訊。`state(None)`（內部診斷）維持完整內容。

前半直接驗證 `Game.state(viewer)`；後半用真 uvicorn＋每位玩家一條真 WebSocket，逐一檢查收到的完整 frame 原文。
"""
from __future__ import annotations

import json
import socket
import sys
import threading
import time
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server import main as server_main  # noqa: E402
from server.cards import Card  # noqa: E402
from server.game import Game, GamePhase, TurnPhase  # noqa: E402

# 名稱 → (打出的牌, choice_key, choice type, 棄牌張數, 投影的 count)
SCENARIOS = {
    "武裝者": ("武裝者", "armed_target_discard", "card_choice", 1, None),
    "武裝小隊": ("武裝小隊", "armed_target_discard", "multi_card_choice", 2, 2),
    "武裝集團": ("武裝集團", "armed_target_discard", "multi_card_choice", 2, 2),
    "誘導虛耗": ("誘導虛耗", "bait_exhaustion_target_discard", "card_choice", 1, None),
    "天方奧援": ("天方奧援", "tianfang_support_target_discard", "card_choice", 1, None),
    "時代加成": ("內應間諜", "era_bonus_discard_on_red_card", "card_choice", 1, None),
}
PUBLIC_METADATA = ("type", "choice_key", "choice_id", "player_id", "source_name", "count", "prompt")


class Table:
    """紅軍（出牌者）、香港（手牌擁有者）、第三方；擁有者手牌的牌名每次都唯一，方便在完整 frame 裡搜尋。"""

    def __init__(self, scenario, *, third_hand=()):
        self.card_name, self.choice_key, self.choice_type, self.discards, self.count = SCENARIOS[scenario]
        tag = uuid.uuid4().hex
        # 只用 ASCII，JSON 是否跳脫非 ASCII 都能在 frame 原文直接比對。
        self.sentinel = f"PRIVATE-SENTINEL-{tag}"
        self.discardable = [f"DISCARD-{n}-{tag}" for n in range(self.discards)]
        self.hand_names = [self.discardable[0], self.sentinel, *self.discardable[1:]]

        game = Game([(f"actor-{tag}", "Actor"), (f"owner-{tag}", "Owner"), (f"third-{tag}", "Third")])
        self.game = game
        self.actor, self.owner, self.third = game.players
        game.game_phase, game.turn_phase = GamePhase.MAIN, TurnPhase.ACTION
        game.current_player_index = 0
        game.pending_base_choices = {}
        # Game() 會隨機抽事件；固定為無效果事件，避免插入事件自己的待決選擇。
        game.current_event = dict(game._event_by_name("歲月靜好"))
        game.event_progress = {"count": 0, "required": 0, "succeeded": True, "settled": True, "status": "idle"}
        game.event_modifiers = []
        game.pending_choice = None
        for player, faction, orgs in (
            (self.actor, "red_army", {"北京": 1}),
            (self.owner, "hong_kong", {"天津": 1}),
            (self.third, "liberals", {}),
        ):
            player.faction_id, player.organizations = faction, dict(orgs)
            player.resources = {"money": 0, "propaganda": 0}
            player.deck.draw_pile = [Card("追隨者", "starter", {}) for _ in range(3)]
            player.deck.discard_pile = []
        self.actor.hand = [self._card(self.card_name)]
        self.owner.hand = [Card(name, "command", {}) for name in self.hand_names]
        self.third.hand = [self._card(name) for name in third_hand]
        if self.choice_key == "era_bonus_discard_on_red_card":
            game.era_engine.activate_era("hong_kong")

    def _card(self, name):
        if name.endswith("奧援"):
            return self.game._make_support_card(name)
        entry = next(c for c in self.game.structured_cards if c["name"] == name)
        return Card(entry["name"], entry["type"], dict(entry.get("resources") or {}))

    @property
    def others(self):
        return (self.actor, self.third)

    @property
    def discard_index(self):
        picks = [self.hand_names.index(name) for name in self.discardable]
        return picks if self.choice_type == "multi_card_choice" else picks[0]

    def open_choice(self, act):
        """用真正的出牌流程走到擁有者的棄牌選擇；`act(player, payload)` 送出一個動作。回傳途中經過的選擇 type。"""
        passed = []
        act(self.actor, {"action": "play_card", "index": 0, "mode": "action", "target_player_id": self.owner.id})
        for _ in range(4):
            choice = self.game.pending_choice
            assert choice, "棄牌選擇沒有開啟"
            if choice["choice_key"] == self.choice_key:
                break
            # 前置選擇：取消反應／移除自己的牌選第 0 項；選目標時選手牌擁有者。
            index = next(
                (i for i, t in enumerate(choice.get("targets") or []) if self.owner.id in (t.get("id"), t.get("player_id"))),
                0,
            )
            chooser = next(p for p in self.game.players if p.id == choice["player_id"])
            passed.append(choice["type"])
            act(chooser, {"action": "resolve_choice", "index": index})
        choice = self.game.pending_choice
        assert (choice["choice_key"], choice["type"], choice["player_id"]) == (self.choice_key, self.choice_type, self.owner.id)
        return passed


def act_directly(table):
    def act(player, payload):
        if payload["action"] == "play_card":
            result = table.game.play_card(payload["index"], mode=payload["mode"], target_player_id=payload["target_player_id"])
        else:
            result = table.game.resolve_pending_choice(player.id, payload["index"])
        assert result.get("success") or result.get("pending_choice"), result
        return result

    return act


def dump(state):
    return json.dumps(state, ensure_ascii=False, default=str)


def leaked(table, text, names=None):
    return [name for name in (table.hand_names if names is None else names) if name in text]


def assert_redacted_choice(table, choice, owner_choice):
    assert choice["cards"] == []
    assert {key: choice[key] for key in PUBLIC_METADATA} == {key: owner_choice[key] for key in PUBLIC_METADATA}
    assert choice["count"] == table.count
    assert choice["choice_id"] and choice["prompt"] and choice["source_name"]


# ---------- Game.state(viewer) ----------

@pytest.mark.parametrize("scenario", SCENARIOS)
def test_only_the_owner_sees_the_candidate_hand_cards(scenario):
    table = Table(scenario)
    table.open_choice(act_directly(table))
    game = table.game

    owner_choice = game.state(table.owner.id)["pending_choice"]
    assert owner_choice["cards"] == table.hand_names
    for viewer_id in (table.actor.id, table.third.id, "not-a-seat"):
        state = game.state(viewer_id)
        assert_redacted_choice(table, state["pending_choice"], owner_choice)
        assert leaked(table, dump(state)) == []


@pytest.mark.parametrize("scenario", SCENARIOS)
def test_internal_diagnostic_state_and_authoritative_choice_stay_complete(scenario):
    table = Table(scenario)
    table.open_choice(act_directly(table))
    game = table.game

    for viewer in table.others:
        game.state(viewer.id)  # 遮蔽只發生在投影，不得改到權威狀態
    assert game.state()["pending_choice"] == game.state(table.owner.id)["pending_choice"]
    assert game.state()["pending_choice"]["cards"] == table.hand_names
    assert [card.name for card in game.pending_choice["cards"]] == table.hand_names


@pytest.mark.parametrize("scenario", SCENARIOS)
def test_selected_cards_become_public_and_kept_cards_stay_private(scenario):
    table = Table(scenario)
    act = act_directly(table)
    table.open_choice(act)

    act(table.owner, {"action": "resolve_choice", "index": table.discard_index})

    for viewer in table.others:
        state = table.game.state(viewer.id)
        owner_entry = next(p for p in state["players"] if p["id"] == table.owner.id)
        assert owner_entry["discard_pile"] == table.discardable
        assert owner_entry["hand"] == ["未知手牌"]
        assert table.sentinel not in dump(state)


def test_era_bonus_discard_of_several_cards_is_redacted_too():
    table = Table("時代加成")
    table.game._start_era_followup_discard_choice({
        "era_id": "hong_kong", "era_name": "時代", "card_name": "內應間諜", "discard_count": 2,
        "target_player_id": table.owner.id, "initiator_player_id": table.actor.id,
    })
    table.count = 2

    owner_choice = table.game.state(table.owner.id)["pending_choice"]
    assert (owner_choice["type"], owner_choice["cards"]) == ("multi_card_choice", table.hand_names)
    for viewer in table.others:
        state = table.game.state(viewer.id)
        assert_redacted_choice(table, state["pending_choice"], owner_choice)
        assert leaked(table, dump(state)) == []


def test_unrelated_public_card_choice_is_still_shown_to_every_viewer():
    table = Table("武裝者")
    game = table.game
    game._set_pending_card_choice(
        table.actor, "use_purchase_area_card", list(game.purchase_area), "請從購買區選 1 張牌。", source_name="企業人脈",
    )
    expected = [card.name for card in game.purchase_area]
    assert expected
    for viewer_id in (table.actor.id, table.owner.id, table.third.id, None):
        assert game.state(viewer_id)["pending_choice"]["cards"] == expected


# ---------- 真 WebSocket：每位玩家收到的完整 frame ----------

@pytest.fixture(scope="module")
def ws_base():
    uvicorn = pytest.importorskip("uvicorn")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(server_main.app, host="127.0.0.1", port=port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.05)
    assert server.started, "測試用 uvicorn 沒有啟動"
    yield f"ws://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=10)


class Viewers:
    """每位玩家一條 WebSocket；保留收到的每一個 frame 原文。"""

    def __init__(self, base, game_id, table):
        self.base, self.game_id, self.table = base, game_id, table
        self.frames = {p.id: [] for p in table.game.players}
        self.sockets = {}
        for player in table.game.players:
            self.sockets[player.id] = self.connect(player)

    def connect(self, player):
        from websockets.sync.client import connect

        ws = connect(f"{self.base}/ws/{self.game_id}/{player.id}", open_timeout=10, ping_interval=None)
        self.receive(player, ws)
        return ws

    def receive(self, player, ws=None):
        raw = (ws or self.sockets[player.id]).recv(timeout=10)
        self.frames[player.id].append(raw)
        return json.loads(raw)

    def send(self, player, payload):
        if payload["action"] == "resolve_choice":
            payload = {"choice_id": self.table.game.pending_choice["choice_id"], **payload}
        self.sockets[player.id].send(json.dumps(payload))

    def act(self, player, payload):
        """合法動作會廣播：每條連線各收一個完整 frame。"""
        self.send(player, payload)
        received = {p.id: self.receive(p) for p in self.table.game.players}
        assert "error" not in received[player.id], received[player.id].get("error")
        return received

    def rejected(self, player, payload):
        """被拒絕的動作只回給送出者，內容是附上 error 的完整狀態。"""
        self.send(player, payload)
        frame = self.receive(player)
        assert frame.get("error"), frame
        return frame

    def last(self, player):
        return json.loads(self.frames[player.id][-1])

    def close(self):
        for ws in self.sockets.values():
            ws.close()


@pytest.mark.parametrize(
    ("scenario", "third_hand"),
    [*((name, ()) for name in SCENARIOS), pytest.param("武裝者", ("爆料黑幕",), id="武裝者-經過取消反應視窗")],
)
def test_websocket_frames_never_carry_the_owners_private_hand(ws_base, scenario, third_hand):
    table = Table(scenario, third_hand=third_hand)
    game_id = f"forced-discard-privacy-{uuid.uuid4().hex}"
    server_main.manager.games[game_id] = table.game
    server_main.manager.connections[game_id] = {}
    viewers = None
    try:
        viewers = Viewers(ws_base, game_id, table)
        passed = table.open_choice(viewers.act)
        assert ("reaction_choice" in passed) is bool(third_hand)

        owner_choice = viewers.last(table.owner)["pending_choice"]
        assert owner_choice["cards"] == table.hand_names
        for viewer in table.others:
            assert_redacted_choice(table, viewers.last(viewer)["pending_choice"], owner_choice)

        # 待決期間的錯誤回覆與重新連線也是完整狀態。
        viewers.rejected(table.actor, {"action": "resolve_choice", "index": 0})
        viewers.rejected(table.third, {"action": "advance"})
        for viewer in table.others:
            viewers.connect(viewer).close()
            assert_redacted_choice(table, viewers.last(viewer)["pending_choice"], owner_choice)
        for viewer in table.others:
            for raw in viewers.frames[viewer.id]:
                assert leaked(table, raw) == []

        resolved = viewers.act(table.owner, {"action": "resolve_choice", "index": table.discard_index})

        for viewer in table.others:
            frame = resolved[viewer.id]
            result = frame["last_action_result"]
            assert (result.get("chosen_cards") or [result.get("discarded_card")]) == table.discardable
            assert next(p for p in frame["players"] if p["id"] == table.owner.id)["discard_pile"] == table.discardable
            assert not any(table.sentinel in raw for raw in viewers.frames[viewer.id])
        assert any(table.sentinel in raw for raw in viewers.frames[table.owner.id])
    finally:
        if viewers is not None:
            viewers.close()
        task = server_main.reaction_timeout_tasks.pop(game_id, None)
        if task is not None:
            task.get_loop().call_soon_threadsafe(task.cancel)
        server_main.manager.games.pop(game_id, None)
        server_main.manager.connections.pop(game_id, None)
