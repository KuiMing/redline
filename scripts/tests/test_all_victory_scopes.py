from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server.game import Game


def make_game(actor_faction="liberals", include_taiwan=False):
    players = [("actor", "actor"), ("red", "red")]
    if include_taiwan:
        players.append(("taiwan", "taiwan"))
    game = Game(players, market_mode="all_cards")
    actor = game.players[0]
    actor.id = "actor"
    actor.name = "actor"
    actor.faction_id = actor_faction
    actor.organizations = {}
    red = game.players[1]
    red.id = "red"
    red.name = "red"
    red.faction_id = "red_army"
    red.organizations = {}
    if include_taiwan:
        taiwan = game.players[2]
        taiwan.id = "taiwan"
        taiwan.name = "taiwan"
        taiwan.faction_id = "taiwan_green"
        taiwan.organizations = {}
    return game, actor, red


def faction(game, faction_id):
    return game.faction_by_id[faction_id]


def inside_towns(game):
    return [town for town in game.map["towns"] if game._is_inside_wall_town(town)]


def outside_towns(game):
    return [town for town in game.map["towns"] if not game._is_inside_wall_town(town)]


def set_orgs(player, towns):
    player.organizations = {town: 1 for town in dict.fromkeys(towns)}


def complete_locations(condition):
    locations = list(condition.get("required_locations") or [])
    for group in condition.get("required_any_of") or []:
        locations.append(group[0])
    return locations


def fill_distinct(seed, pool, count):
    result = list(dict.fromkeys(seed))
    for town in pool:
        if town not in result:
            result.append(town)
        if len(result) >= count:
            break
    assert len(result) >= count
    return result


def wall_count_only_factions(game):
    return [
        row["id"]
        for row in game.faction_by_id.values()
        if any(
            condition.get("type") == "count_only" and condition.get("scope") == "牆內"
            for condition in row.get("win_conditions", [])
        )
    ]


@pytest.mark.parametrize("faction_id", wall_count_only_factions(make_game()[0]))
def test_every_inside_wall_count_only_victory_rejects_outside_and_honors_boundary(faction_id):
    game, actor, _red = make_game(faction_id)
    condition = next(
        condition for condition in faction(game, faction_id)["win_conditions"]
        if condition.get("type") == "count_only" and condition.get("scope") == "牆內"
    )
    required = condition["count"]
    inside = inside_towns(game)
    outside = outside_towns(game)
    assert len(inside) >= required and len(outside) >= required

    set_orgs(actor, outside[:required])
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False

    set_orgs(actor, inside[: required - 1])
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False

    set_orgs(actor, inside[:required])
    assert game.victory_engine._check_player_conditions(actor, game) == (True, actor.name)


@pytest.mark.parametrize("faction_id", ["republican", "chaoxian"])
def test_inside_wall_required_location_victories_keep_scope_and_location_requirements(faction_id):
    game, actor, _red = make_game(faction_id)
    condition = faction(game, faction_id)["win_conditions"][0]
    required_count = condition["count"]
    mandatory = complete_locations(condition)
    inside = inside_towns(game)
    outside = outside_towns(game)
    scoped_mandatory = [town for town in mandatory if game._is_inside_wall_town(town)]
    outside_mandatory = [town for town in mandatory if not game._is_inside_wall_town(town)]

    winning_inside = fill_distinct(scoped_mandatory, inside, required_count)
    set_orgs(actor, winning_inside + outside_mandatory)
    assert game.victory_engine._check_player_conditions(actor, game) == (True, actor.name)

    set_orgs(actor, winning_inside[:-1] + outside_mandatory)
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False

    missing_required = mandatory[0]
    replacements = [town for town in inside + outside if town not in mandatory]
    replacement = next(town for town in replacements if town not in actor.organizations)
    set_orgs(actor, [town for town in winning_inside + outside_mandatory if town != missing_required] + [replacement])
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False


def test_every_global_count_and_required_victory_honors_count_and_required_locations():
    game, _actor, _red = make_game()
    all_towns = list(game.map["towns"])
    conditions = [
        (row["id"], condition)
        for row in game.faction_by_id.values()
        for condition in row.get("win_conditions", [])
        if condition.get("type") == "count_and_required" and condition.get("scope") == "牆內與牆外"
    ]
    assert conditions

    for faction_id, condition in conditions:
        local, actor, _red = make_game(faction_id)
        mandatory = complete_locations(condition)
        required_count = condition["count"]
        winning = fill_distinct(mandatory, all_towns, required_count)
        set_orgs(actor, winning)
        assert local.victory_engine._check_player_conditions(actor, local) == (True, actor.name), faction_id

        set_orgs(actor, winning[:-1])
        assert local.victory_engine._check_player_conditions(actor, local)[0] is False, faction_id

        missing_required = mandatory[0]
        replacement = next(town for town in all_towns if town not in winning)
        set_orgs(actor, [town for town in winning if town != missing_required] + [replacement])
        assert len(actor.organizations) == required_count
        assert local.victory_engine._check_player_conditions(actor, local)[0] is False, faction_id


def test_kazakh_completed_condition_precedes_turn20_red_survival_fallback():
    game, actor, _red = make_game("kazakh")
    condition = faction(game, "kazakh")["win_conditions"][0]
    assert condition == {
        "type": "count_and_required",
        "scope": "牆內與牆外",
        "count": 19,
        "required_locations": ["阿勒泰", "塔城", "伊寧"],
    }
    winning = fill_distinct(condition["required_locations"], list(game.map["towns"]), condition["count"])
    set_orgs(actor, winning)
    game.turn = 21

    assert game.victory_engine._check_player_conditions(actor, game) == (True, actor.name)
    assert game.victory_engine.evaluate(game) == (True, actor.name)


def test_red_taiwan_override_requires_taiwan_player_and_fourteen_taiwan_organizations():
    game, _actor, red = make_game(include_taiwan=False)
    taiwan_towns = list(game.towns_by_ruler["臺灣"])
    assert len(taiwan_towns) >= 14
    set_orgs(red, taiwan_towns[:14])
    assert game.victory_engine._check_player_conditions(red, game)[0] is False

    game, _actor, red = make_game(include_taiwan=True)
    taiwan_towns = list(game.towns_by_ruler["臺灣"])
    red.organizations = {taiwan_towns[0]: 14}
    assert game.victory_engine._check_player_conditions(red, game)[0] is False

    set_orgs(red, taiwan_towns[:13])
    assert game.victory_engine._check_player_conditions(red, game)[0] is False
    red.organizations[taiwan_towns[13]] = 1
    assert game.victory_engine._check_player_conditions(red, game) == (True, "red_army")


def test_wan_expansion_condition_counts_南陽_and_the_20_wan_map_towns():
    from server.victory import WAN_EXPANSION_TOWNS

    game, actor, _red = make_game("wan")
    assert len(WAN_EXPANSION_TOWNS) == 21
    assert "南陽" in WAN_EXPANSION_TOWNS
    assert WAN_EXPANSION_TOWNS <= set(game.map["towns"])

    # Orgs outside the scope don't count, even with plenty of them.
    outside_scope_towns = [town for town in game.map["towns"] if town not in WAN_EXPANSION_TOWNS]
    set_orgs(actor, outside_scope_towns[:20])
    assert game.victory_engine._count_scope(actor, "宛地", game) == 0
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False

    # 13 orgs inside the scope: not yet enough.
    scope_towns = sorted(WAN_EXPANSION_TOWNS)
    set_orgs(actor, scope_towns[:13])
    assert game.victory_engine._count_scope(actor, "宛地", game) == 13
    assert game.victory_engine._check_player_conditions(actor, game)[0] is False

    # 14 orgs spread across the scope (南陽 + wan-expansion towns): condition met.
    set_orgs(actor, scope_towns[:14])
    assert game.victory_engine._count_scope(actor, "宛地", game) == 14
    assert game.victory_engine._check_player_conditions(actor, game) == (True, actor.name)


def test_every_runtime_victory_scope_is_explicitly_supported():
    game, _actor, _red = make_game()
    supported = {"牆內", "牆內與牆外", "宛地"}
    scopes = {
        condition["scope"]
        for row in game.faction_by_id.values()
        for condition in row.get("win_conditions", [])
        if condition.get("scope")
    }
    assert scopes <= supported


def test_socket_progress_is_seat_only_and_counts_shared_towns_once():
    from server.main import _player_ws_state

    game, actor, red = make_game("min", include_taiwan=True)
    ally = game.players[2]
    ally.name = actor.name
    actor.organizations = {"福州": 3, "倫敦": 1}
    ally.organizations = {"廈門": 2, "福州": 1}
    view = _player_ws_state(game, actor.id)
    assert view["victory_progress"] == [{
        "type": "count_and_required", "label": "牆內與牆外組織", "current": 3, "target": 12,
        "requirements": [{"label": "福州", "met": True}, {"label": "廈門", "met": True}],
    }]
    assert all("victory_progress" not in player for player in view["players"])
    assert view["players"][2]["hand"] == ["未知手牌"] * len(ally.hand)
    assert _player_ws_state(game, ally.id)["victory_progress"] == [{
        "type": "count_only", "label": "牆內組織", "current": 2, "target": 14, "requirements": [],
    }]
    assert "victory_progress" not in _player_ws_state(game, "unknown")
    assert "victory_progress" not in game.state(actor.id)
    assert "victory_progress" not in game.state()
    assert _player_ws_state(game, red.id)["victory_progress"][1]["type"] == "taiwan_override"


def test_progress_requires_both_the_mandatory_town_and_an_outside_alternative():
    game, actor, _red = make_game("chaoxian")
    set_orgs(actor, [town for town in inside_towns(game) if town != "延邊"][:12])
    assert game.project(actor.id)["victory_progress"] == [{
        "type": "count_and_required", "label": "牆內組織", "current": 12, "target": 12,
        "requirements": [{"label": "延邊", "met": False}, {"label": "平壤或首爾", "met": False}],
    }]
    actor.organizations["延邊"] = 1
    assert game.victory_engine.evaluate(game) == (False, None)
    actor.organizations["首爾"] = 1
    goal, = game.project(actor.id)["victory_progress"]
    assert goal["current"] == 13
    assert all(r["met"] for r in goal["requirements"])
    assert game.victory_engine.evaluate(game) == (True, actor.name)
    assert game.winner is None

    # A rival with the same name as the saved Red Army result still prevents survival.
    actor.name = "red_army"
    game.turn = 21
    game._check_victory()
    assert game.project("red")["victory_progress"][0]["current"] == 19


def test_progress_keeps_alternative_counts_distinct_from_wan_scope():
    from server.victory import VictoryEngine

    game, actor, _red = make_game("wan")
    actor.organizations = {"南陽": 1, "十堰": 3, "上海": 1}
    wan = {"type": "count_only", "label": "宛地組織", "current": 2, "target": 14, "requirements": []}
    assert game.project(actor.id)["victory_progress"] == [wan]
    game.victory_engine = VictoryEngine([{"id": "wan", "win_conditions": [
        *faction(game, "wan")["win_conditions"], {"type": "map_specific_count", "count": 5},
    ]}])
    assert game.project(actor.id)["victory_progress"] == [
        wan, {"type": "map_specific_count", "label": "全圖組織", "current": 5, "target": 5, "requirements": []},
    ]
    assert game.victory_engine.evaluate(game) == (True, actor.name)


def test_red_progress_counts_only_settled_survival_rounds_and_applicable_taiwan_override():
    game, actor, red = make_game()
    red.organizations = {"臺北": 14, "北京": 1}
    game.turn = 20
    survival = {"type": "default_survival", "label": "無人達標的回合", "current": 19, "target": 20, "requirements": []}
    assert game.project(red.id)["victory_progress"] == [survival]
    actor.faction_id = "taiwan_blue"
    assert game.project(red.id)["victory_progress"] == [
        survival, {"type": "taiwan_override", "label": "臺灣組織", "current": 1, "target": 14, "requirements": []},
    ]
    game.turn = 21
    game._era_turn_preincremented = True
    assert game.project(red.id)["victory_progress"][0] == survival
    game._era_turn_preincremented = False
    game._check_victory()
    assert game.project(red.id)["victory_progress"][0]["current"] == 20
    assert game.winner == "red_army"
