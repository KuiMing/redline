"""情報網 B（瓦解己方組織範圍內的 1 個對手組織）沒有合法目標時必須無副作用地拒絕。

Bug：選 B 但沒有合法目標時，伺服器仍清掉 choose_one、寫 log 並結算延後的打出觸發，整張牌白白
消耗。修正後回傳固定錯誤並保留同一個 choose_one（同一 choice_id），玩家可改選 A，或在目標
出現後重選 B；有合法目標的 B（含取消 rollback）不變。
"""
import copy
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from server import main
from server.cards import Card
from server.game import Game, GamePhase, TurnPhase
from server.game_card_play import INTEL_NETWORK_RECIPIENT_CHOICE_KEY
from test_action_card_regressions import card, names, pin_noop_event

ERROR = "目前沒有可瓦解的對手組織。"
OPTION_A, OPTION_B = 0, 1


def _game(actor_faction="liberals", enemy_faction="hong_kong"):
    game = Game([("p1", "P1"), ("p2", "P2"), ("p3", "P3")])
    game.game_phase = GamePhase.MAIN
    game.turn_phase = TurnPhase.ACTION
    game.current_player_index = 0
    game.pending_base_choices = {}
    pin_noop_event(game)
    for player in game.players:
        player.faction_id = "liberals"
        player.base = None
        player.organizations = {}
        player.hand = []
        player.deck.discard_pile = []
    actor, enemy, _ = game.players
    actor.faction_id = actor_faction
    enemy.faction_id = enemy_faction
    actor.organizations = {"北京": 1}
    actor.hand = [card(game, "情報網")]
    return game


def _open_choose_one(game):
    actor = game.players[0]
    played = game.play_card(0, mode="action")
    assert played.get("success") and played.get("pending_choice"), played
    assert game.pending_choice["choice_key"] == "choose_one"
    return game.pending_choice, game.state(actor.id)["pending_choice"]["choice_id"]


def _snapshot(game):
    return copy.deepcopy({
        "states": {p.id: game.state(p.id) for p in game.players},
        "turn_log": game.turn_log,
        "event_progress": game.event_progress,
        "action_log": game.action_log,
        "supply": game.static_purchase_supply,
        "zones": {
            p.id: [names(zone) for zone in (p.hand, p.deck.draw_pile, p.deck.discard_pile)]
            for p in game.players
        },
        "queued": len(game._queued_card_build_choices),
    })


def _assert_option_b_rejected(game, choice, choice_id):
    actor = game.players[0]
    before = _snapshot(game)
    choice_before = copy.copy(choice)
    context_before = dict(choice["context"])
    deferred = game._deferred_build_choice

    result = game.resolve_pending_choice(actor.id, OPTION_B, expected_choice_id=choice_id)

    assert result == {"error": ERROR}
    assert game.pending_choice is choice
    assert choice == choice_before
    assert choice["context"] == context_before
    assert choice["choice_id"] == choice_id
    assert "is_final_confirmation" not in choice
    assert game._deferred_build_choice is deferred
    assert _snapshot(game) == before


@pytest.mark.parametrize("enemy_faction, enemy_organizations", [
    ("hong_kong", {}),
    ("hong_kong", {"倫敦": 1}),  # 範圍外
    ("mongol", {"天津": 1}),  # 盟旗學校：打出情報網後沒有手牌可付棄牌代價
])
def test_option_b_without_legal_target_is_rejected_without_side_effects(enemy_faction, enemy_organizations):
    game = _game(enemy_faction=enemy_faction)
    game.players[1].organizations = dict(enemy_organizations)
    choice, choice_id = _open_choose_one(game)

    # 重複送出 B 仍是同一個錯誤、同一個選擇，不會累積任何副作用。
    _assert_option_b_rejected(game, choice, choice_id)
    _assert_option_b_rejected(game, choice, choice_id)


def test_rejected_option_b_still_allows_option_a_on_the_same_choice(monkeypatch):
    game = _game()
    actor, p2, p3 = game.players
    calls = []
    original = game._apply_card_play_faction_abilities

    def spy(player, **kwargs):
        calls.append((player.id, kwargs["played_card"].name))
        return original(player, **kwargs)

    monkeypatch.setattr(game, "_apply_card_play_faction_abilities", spy)
    choice, choice_id = _open_choose_one(game)
    _assert_option_b_rejected(game, choice, choice_id)
    assert calls == []

    opened = game.resolve_pending_choice(actor.id, OPTION_A, expected_choice_id=choice_id)

    assert opened.get("pending_choice") is True, opened
    assert game.pending_choice["choice_key"] == INTEL_NETWORK_RECIPIENT_CHOICE_KEY
    assert game.resolve_pending_choice(actor.id, None, target_player_ids=[p2.id]).get("success") is True
    assert game.pending_choice is None
    assert [names(p.deck.discard_pile) for p in (actor, p2, p3)] == [["情報網"], ["內鬥"], []]
    assert calls == [(actor.id, "情報網")]
    assert sum("resolved choose_one" in line for line in game.action_log) == 1


def test_rejected_option_b_does_not_fire_money_trigger_until_option_a_is_confirmed():
    game = _game(actor_faction="federalists")
    actor, p2, _ = game.players
    actor.deck.draw_pile = [Card("商貿組織抽到", "command", {})]
    choice, choice_id = _open_choose_one(game)
    _assert_option_b_rejected(game, choice, choice_id)
    assert not game.turn_log.get("faction_first_money_triggered")
    assert game.turn_log["_money_cost_card_refs"] == 1

    game.resolve_pending_choice(actor.id, OPTION_A)
    game.resolve_pending_choice(actor.id, None, target_player_ids=[p2.id])

    assert game.turn_log.get("faction_first_money_triggered") is True
    assert game.turn_log["_money_cost_card_refs"] == 1
    assert names(actor.hand) == ["商貿組織抽到"]


@pytest.mark.parametrize("finish", ["confirm", "cancel"])
def test_option_b_can_be_retried_once_a_target_becomes_legal(finish):
    game = _game()
    actor, enemy, _ = game.players
    choice, choice_id = _open_choose_one(game)
    _assert_option_b_rejected(game, choice, choice_id)

    enemy.organizations = {"天津": 1}
    retried = game.resolve_pending_choice(actor.id, OPTION_B, expected_choice_id=choice_id)

    assert retried.get("success") is True and retried.get("pending_choice") is True, retried
    assert game.pending_choice["choice_key"] == "intel_network_dissolve_target"
    assert [(t["player_id"], t["town"]) for t in game.pending_choice["targets"]] == [(enemy.id, "天津")]
    if finish == "confirm":
        assert game.resolve_pending_choice(actor.id, 0).get("success") is True
        assert enemy.organizations == {}
        assert names(actor.deck.discard_pile) == ["情報網"]
    else:
        assert game.cancel_pending_choice(actor.id).get("cancelled") is True
        assert enemy.organizations == {"天津": 1}
        assert names(actor.hand) == ["情報網"]
        assert names(actor.deck.discard_pile) == []
        assert game.turn_log["_money_cost_card_refs"] == 0
        assert game.turn_log["played_nonstarter_names"] == []
    assert game.pending_choice is None


def test_option_b_is_rejected_after_opponent_declines_reaction():
    game = _game()
    reactor = game.players[1]
    reactor.hand = [card(game, "爆料黑幕")]
    assert game.play_card(0, mode="action").get("pending_choice") is True
    assert game.pending_choice["type"] == "reaction_choice"
    assert game.resolve_pending_choice(reactor.id, 0).get("success") is True
    choice = game.pending_choice
    assert choice["choice_key"] == "choose_one"

    _assert_option_b_rejected(game, choice, game.state("p1")["pending_choice"]["choice_id"])


def test_rejected_option_b_keeps_the_parked_dissolve_choice():
    game = _game()
    actor, enemy, _ = game.players
    enemy.organizations = {"天津": 1}
    actor.hand = [card(game, "內應間諜"), card(game, "情報網")]
    assert game.play_card(0, mode="action").get("pending_choice") is True
    choice, choice_id = _open_choose_one(game)
    parked = game._deferred_build_choice
    assert parked["choice_key"] == "card_dissolve_interaction"
    enemy.organizations = {}

    _assert_option_b_rejected(game, choice, choice_id)

    assert game._deferred_build_choice is parked


def test_websocket_reports_exact_error_and_keeps_choice_open_for_option_a():
    client = TestClient(main.app)
    setup = client.post("/test/setup-intel-network-proof", json={
        "viewer_faction": "liberals",
        "enemy_a_organizations": {"倫敦": 1},
        "enemy_c_organizations": {"巴黎": 1},
    }).json()
    assert setup.get("success") is True, setup
    game = main.manager.games[setup["game_id"]]
    pin_noop_event(game)
    viewer = game.players[0]
    with client.websocket_connect(f"/ws/{setup['game_id']}/{viewer.id}") as ws:
        ws.receive_json()
        ws.send_json({"action": "play_card", "index": 0, "mode": "action"})
        option = ws.receive_json()["pending_choice"]
        assert option["choice_key"] == "choose_one"
        log_before = list(game.action_log)

        ws.send_json({"action": "resolve_choice", "index": OPTION_B, "choice_id": option["choice_id"]})
        rejected = ws.receive_json()
        assert rejected["error"] == ERROR
        assert rejected["pending_choice"] == option
        assert game.action_log == log_before

        ws.send_json({"action": "resolve_choice", "index": OPTION_A, "choice_id": option["choice_id"]})
        accepted = ws.receive_json()
        assert accepted.get("error") is None, accepted
        assert accepted["pending_choice"]["choice_key"] == INTEL_NETWORK_RECIPIENT_CHOICE_KEY
