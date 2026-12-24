"""Deterministic board fixtures. Each recipe is played by both engines."""

import json
import random
import subprocess
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch


def fixtures():
    def case(name, *ops, **values):
        return {"name": name, "ops": ops, **values}

    play = ["play_card", 0, "action"]
    resolve = ["resolve_pending_choice", "a", 0]
    move = ["move_organization", "天津", "承德", "road"]
    build = ["build_organization", "三亞"]
    spy = dict(hand=["內應間諜"], own={"北京": 1}, enemy={"天津": 1})
    yield case("towns", ["routes"])
    yield case("bases", ["bases"])
    yield case("setup", ["set_base_choice", "a", "北京"], ["set_base_choice", "a", "三亞"], setup=True)
    yield case("variant", ["set_base_choice", "a", "伊斯坦堡"], faction="uyghur_family", setup=True)
    yield case("relocate", ["relocate_hong_kong_base", "a", "多倫多"],
               ["relocate_hong_kong_base", "a", "臺北"], faction="hong_kong",
               own={"香港城": 1, "臺北": 1}, enemy={"多倫多": 1}, hk=True)
    yield case("build", ["build_organization", "天津"], build, own={"三亞": 1})
    yield case("supported", ["build_organization_with_support", "三亞", "濟南"],
               ["build_organization_with_support", "天津", "濟南"])
    yield case("road", move)
    yield case("rail", ["move_organization", "天津", "濟南", "rail"])
    yield case("blocked", ["move_organization", "天津", "北京", "rail"], move, moves=0)
    yield case("distance", ["move_organization", "天津", "臺北", "rail"])
    yield case("base-hit", ["dissolve", "北京"], ["dissolve", "北京"])
    yield case("protected", ["dissolve", "臺北"], ["dissolve", "新北"],
               defender="taiwan_green", enemy={"臺北": 1, "新北": 1})
    yield case("queue", play, play, resolve, resolve, resolve,
               hand=["組織經驗丙", "組織經驗乙"])
    yield case("cancel", play, ["cancel_pending_choice", "a"], **spy)
    yield case("confirm", play, resolve, **spy)
    yield case("no-target", play, hand=["內應間諜"], enemy={})
    yield case("spy-shared", play, resolve, ["resolve_pending_choice", "b", 1], ["select-origin"],
               faction="hakka", own={"梅州": 1}, hand=["派遣間諜"], enemy={"北京": 1, "濟南": 1}, shared=True)
    yield case("reaction", play, ["resolve_pending_choice", "r", 1], hand=["領導"], other=["爆料黑幕"])
    yield case("decline", play, ["resolve_pending_choice", "r", 0], hand=["領導"], other=["爆料黑幕"])
    yield case("counter", play, ["resolve_pending_choice", "r", 1],
               ["resolve_pending_choice", "a", 1], hand=["領導", "爆料黑幕"], other=["情報網"])
    yield case("required", ["discard"], build, move, ["dissolve", "北京"],
               ["resolve_pending_choice", "a", [0]], ["resolve_pending_choice", "a", [0, 2]],
               hand=["資助者", "資助者", "宣傳家"])
    for mode in ("sample_53", "all_cards"):
        yield case(mode, ["buy_cards", [0, 6]], mode=mode)
        yield case(mode + "-reject", ["buy_cards", [0, 1]], ["buy_cards", [0, 0]],
                   ["buy_cards", []], ["buy_cards", [999]], mode=mode, funds=0)
    yield case("empty-supply", ["return"])

    # Test the actual charge, not only the price shown in the market.
    market = ["武裝集團", "武裝者", "英美奧援", "印度奧援", "領導"]
    armories = ["佬沃", "美斯樂", "賀猛", "芒賽"]
    for count in range(5):
        cost = 4 - min(count, 3) + max(0, 2 - count)
        yield case(f"armory-{count}", ["buy_cards", [6, 7, 0]], market=market,
                   own=dict.fromkeys(armories[:count], 1), payment={"money": cost, "propaganda": 3})
    for name, faction, indices, accept in [
        ("nonviolent", "minyun", [0, 6], False),
        ("nonviolent-legal", "minyun", [0, 10], True),
        ("india-other", "tibet_dehradun", [0, 8], False),
        ("india-own", "tibet_dehradun", [0, 9], True),
        ("distraction", "liberals", [0, 4], False),
        ("conflict", "liberals", [0, 5], False),
        ("sold-out", "liberals", [6, 0], False),
    ]:
        yield case(name, ["buy_cards", indices], faction=faction, market=market, accept=accept)


def prepare(c):
    from server.cards import Card
    from server.game import Game

    seats = [("a", "A"), ("r", "R")]
    factions = {"a": c.get("faction", "liberals"), "r": c.get("defender", "red_army")}
    if c.get("shared"):
        seats.insert(1, ("b", "B"))
        factions["b"] = "taiwan_green"
    g = Game(seats, c.get("mode", "sample_53"), factions)
    if c.get("setup"):
        return g
    a, r = g.players[0], g.players[-1]
    a.base = "香港城" if c.get("hk") else "三亞"
    if c.get("shared"):
        a.base = "梅州"
        b = g.players[1]
        b.base, b.organizations, b.hand = "臺北", {"臺北": 1, "天津": 1}, []
    r.base = "臺北" if c.get("defender") else "北京"
    a.organizations = c.get("own", {"三亞": 1, "天津": 1}).copy()
    r.organizations = c.get("enemy", {"北京": 1}).copy()
    a.moves_left = c.get("moves", 3)
    a.resources = dict.fromkeys(["money", "propaganda"], c.get("funds", 20))
    g.current_player_index = 0
    g.game_phase, g.turn_phase = "main", "action"
    g.pending_base_choices, g.pending_choice = {}, None
    g.hk_free_base_relocation = c.get("hk", False)
    g.current_event = dict(g._event_by_name("歲月靜好"))
    g.event_progress = {"count": 0, "required": 0, "succeeded": True, "settled": True, "status": "idle"}
    g.event_notification = g._event_display_payload()
    g.turn_log = g._new_turn_log()
    definitions = {card["name"]: card for card in g.structured_cards}

    def card(name):
        item = definitions[name]
        return Card(name, item["type"], item.get("resources", {}))

    a.hand = list(map(card, c.get("hand", [])))
    r.hand = list(map(card, c.get("other", [])))
    if "market" in c:
        g.purchase_area = g._static_purchase_cards() + [
            g._make_support_card(n) if n.endswith("奧援") else card(n) for n in c["market"]
        ]
        if "payment" in c:
            assert all(g.map["towns"][t]["type"] == "軍火庫" for t in a.organizations)
        if c["name"] == "sold-out":
            g.static_purchase_supply["宣傳家"] = 0
    if c["name"] == "empty-supply":
        g.static_purchase_supply[g.purchase_area[0].name] = 0
    return g


def apply(g, op, *args):
    a, r = g.players[0], g.players[-1]
    if op == "select-origin":
        targets = [target["town"] for target in g.pending_choice["targets"]]
        if "天津" in targets:
            g.resolve_pending_choice("a", targets.index("天津"))
        return {"options": targets, "天津": str(g.players[1].organizations.get("天津"))}
    if op == "routes":
        from server.game_map_rules import REGION_ALIAS_TO_RULER

        return {"towns": {t: [g._is_inside_wall_town(t), sorted(g._town_neighbors(t)),
                               sorted(g._towns_within_steps([t], 2))] for t in g.map["towns"]},
                "aliases": {k: g._towns_for_region_alias(k) for k in REGION_ALIAS_TO_RULER}}
    if op == "bases":
        return {f["id"]: g._candidate_base_names(f) for f in g.faction_by_id.values()}
    if op == "return":
        return g._return_removed_card_to_purchase_supply(g.purchase_area[0])
    if op == "dissolve":
        return g.dissolve_organization(a, r, *args)
    if op == "discard":
        return g._apply_event_effect_discard_self(a, 2, "failure")
    return getattr(g, op)(*args)


def play(c):
    from game_replay_harness import capture_step

    game = prepare(c)
    trace = []
    for op in [["init"], *c["ops"]]:
        result = None if op[0] == "init" else apply(game, *op)
        step = capture_step(game, op[0], result)
        step["zones"] = [[card.name for card in cards] for p in game.players
                         for cards in [p.hand, p.deck.draw_pile, p.deck.discard_pile]]
        trace.append(json.loads(json.dumps(step)))
    if "market" in c:
        result = trace[1]["extra"]
        if "payment" in c:
            assert result["payment"] == c["payment"], c["name"]
            assert game.players[0].resources == {k: 20 - v for k, v in c["payment"].items()}
        elif c["accept"]:
            assert result.get("success"), c["name"]
        else:
            assert result.get("error"), c["name"]
            for key in ("zones", "states"):
                assert trace[1][key] == trace[0][key], c["name"]
    return trace


def summary(trace):
    def describe(result):
        if "error" in result:
            return result["error"]
        if "options" in result:
            return "/".join(result["options"]) + "; 天津=" + result["天津"]
        if "payment" in result:
            return f'{"/".join(result["purchased_cards"])}: {result["payment"]["money"]}資金 + {result["payment"]["propaganda"]}宣傳'
        if "zone" in result:
            return f'{result["zone"]}={result["count"]}'
        if "towns" in result and "aliases" in result:
            return f'{len(result["towns"])} towns/{len(result["aliases"])} regions'
        return "pending" if result.get("pending_choice") else "ok"

    return " → ".join(describe(step["extra"]) for step in trace[1:])


def empty_supply_change(trace, runs, first_difference):
    # Only the return count and its three projections can differ. Keep the raw trace for the report.
    if len(trace) != 2 or runs.keys() != {"live", "restore"}:
        return False
    before, after = deepcopy(trace)
    if after["extra"] != {"zone": "static_supply", "name": "宣傳家", "count": 2}:
        return False
    after["extra"]["count"] = 1
    viewers = {"a", "r", "__public__"}
    if before["states"].keys() != viewers or after["states"].keys() != viewers:
        return False
    for viewer in viewers:
        initial = before["states"][viewer]["static_purchase_supply"]
        supply = after["states"][viewer]["static_purchase_supply"]
        if first_difference([initial.get("宣傳家"), supply.get("宣傳家")], [0, 2]):
            return False
        supply["宣傳家"] = 1
    return all(first_difference([before, after], run) is None for run in runs.values())


def compare(first_difference):
    cases = list(fixtures())
    output = subprocess.check_output(["node", "--import", "tsx", Path(__file__).with_suffix(".ts")],
                                     input=json.dumps(cases), text=True)
    with patch.multiple(random, shuffle=lambda xs: None, choice=lambda xs: xs[0],
                        sample=lambda xs, n: xs[:n], randrange=lambda n: 0):
        for c, runs in zip(cases, json.loads(output), strict=True):
            expected = play(c)
            actual = runs["live"]
            restore_diff = first_difference(actual, runs["restore"])
            mode = "live" if restore_diff else "live+restore"
            diff = first_difference(expected, actual)
            if restore_diff and not diff:
                mode, actual, diff = "restore", runs["restore"], restore_diff
            status = "different" if diff else "match"
            evidence = f'steps/board.py:{c["name"]} {mode}'
            if diff:
                path, left, right = diff
                evidence += f" {path}: {str(left)[:120]} → {str(right)[:120]}"
                if c["name"] == "empty-supply" and empty_supply_change(expected, runs, first_difference):
                    status = "intentional"
                    evidence += " (LOCAL_VALIDATION.md §差異與回復 1)"
            condition = c["name"]
            if "market" in c:
                condition += f' {c.get("faction", "liberals")} 買' + "、".join(
                    expected[0]["states"]["a"]["purchase_area"][i] for i in c["ops"][0][1])
            purchase = c["ops"][0][0] == "buy_cards"
            yield dict(id="board." + c["name"], condition=condition,
                       action=json.dumps(c["ops"], ensure_ascii=False, separators=(",", ":")),
                       source="server/game.py:buy_cards" if purchase else "server/game.py + game_card_play.py",
                       entry="packages/engine/game.ts:buy_cards" if purchase else "packages/engine/game.ts + card-play.ts",
                       expected=summary(expected), actual=summary(actual), status=status, evidence=evidence)
