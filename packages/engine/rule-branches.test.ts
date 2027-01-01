import { expect, test } from "vitest";
import { base_option_to_towns, classify_base_options, resolve_starting_base } from "./base-setup.ts";
import * as build from "./build-eligibility-rules.ts";
import { active_event_modifiers, card_build_effects, card_matches_types } from "./card-rules.ts";
import { catalog } from "./catalog.ts";
import { choice_is_card_map_interaction } from "./choice-rules.ts";
import { apply } from "./dispatch.ts";
import * as faction from "./faction-rules.ts";
import { Game } from "./game.ts";
import { project_action_log } from "./log-rules.ts";
import { town_matches_region_alias, town_neighbors, towns_for_region_alias } from "./map-rules.ts";
import * as cost from "./market-cost-rules.ts";
import { allocate_purchase_payments, purchase_payment_policy } from "./market-transactions.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";

function setup(id = "hong_kong", base = "香港城") {
  const game = new Game(
    [["a", "Actor"], ["r", "Red"]], "sample_53", { a: id, r: "red_army" }, new GameRandom(42),
    { a: base, r: "北京" },
  );
  game.current_event = game._event_by_name("全國人大召開");
  game.event_progress = game._new_event_progress(game.current_event);
  game.event_modifiers = [];
  game.pending_choice = null;
  const [player, red] = game.players;
  return { game, player, red };
}

function expectCongress(game: Game, count: number) {
  expect(game.event_progress).toMatchObject({
    succeeded: count > 0, player_progress: { a: { count, met: count > 0 } },
  });
}

function answer(game: Game, index: number | number[]) {
  return apply(game, "a", { action: "resolve_choice", choice_id: game.pending_choice!.choice_id, index });
}

test("base selection waits for Hong Kong, retains both bases and starts with the seat after Red", () => {
  const game = new Game(
    [["r", "Red"], ["a", "HK"]], "sample_53", { r: "red_army", a: "hong_kong" }, new GameRandom(42),
  );
  expect(game.project("a")).toMatchObject({ game_phase: "base_selection", current_player_id: "r" });
  expect(Object.keys(game.pending_base_choices)).toEqual(["a"]);
  expect(game.pending_base_choices.a.resolved.香港城).toEqual(["香港城"]);
  expect(apply(game, "a", { action: "set_base", label: "香港城", town: "香港城" })).toEqual({ success: true });
  expect(game.players).toMatchObject([
    { faction_id: "red_army", base: "北京", organizations: { 北京: 1 } },
    { faction_id: "hong_kong", base: "香港城", organizations: { 香港城: 1 } },
  ]);
  expect(game.pending_base_choices).toEqual({});
  expect(game.project("a")).toMatchObject({ game_phase: "main", current_player_id: "a" });
});

test("preselected bases start a three-seat game directly with the first non-Red player", () => {
  const game = new Game(
    [["r", "Red"], ["a", "HK"], ["t", "Taiwan"]], "sample_53",
    { r: "red_army", a: "hong_kong", t: "taiwan_green" }, new GameRandom(42),
    { r: "北京", a: "香港城", t: "臺北" },
  );
  expect(game.pending_base_choices).toEqual({});
  expect(game.project("t")).toMatchObject({ game_phase: "main", current_player_id: "a" });
  expect(game.round_start_player_index).toBe(1);
});

test("fixed, special and flexible bases respect development rules and occupied towns", () => {
  const { game } = setup();
  const { map, towns_by_ruler, faction_by_id: { red_army, hong_kong, liberals } } = game;
  expect(classify_base_options(red_army)).toEqual(["fixed", ["北京"]]);
  expect(classify_base_options(hong_kong)).toEqual(["special", ["香港城", "臺北", "倫敦", "卡加利", "多倫多"]]);
  expect(classify_base_options(liberals)).toEqual(["flex", ["任意牆內城鎮"]]);
  const canDevelop = game.can_faction_develop_in_town.bind(game);
  for (const [side, used, expected] of [
    [red_army, [], "北京"], [red_army, ["北京"], null], [liberals, [], "三亞"], [liberals, ["三亞"], "上海"],
  ] as const) {
    expect(resolve_starting_base(map, towns_by_ruler, canDevelop, side, new Set(used))).toBe(expected);
  }
  for (const side of [red_army, liberals]) {
    expect(resolve_starting_base(map, towns_by_ruler, () => false, side, new Set())).toBeNull();
  }
  expect(base_option_to_towns(map, towns_by_ruler, () => false, liberals, "任意牆內城鎮")).toEqual([]);
});

test("all effective abilities resolve from the active factions and their bases", () => {
  const { game, player } = setup();
  const names = new Set<string>();
  for (const side of game.factions) {
    player.faction_id = side.id;
    for (const base of side.bases) {
      player.base = typeof base === "string" ? base : base.name;
      for (const ability of game._player_effective_abilities(player)) names.add(ability.name);
    }
  }
  expect(names).toEqual(new Set([
    "中紀委", "人同此心", "印度研究分析室", "各界資助", "商貿組織", "國安部", "國際線", "基金會", "安全屋",
    "展現實力", "攬炒策略", "政工部", "新疆社會管控", "星星之火", "本土社團", "東突厥斯坦政府", "殉道者",
    "民主陣線", "民國之心", "民族祭儀", "民族調和", "活動家", "游擊隊", "盟旗學校", "立場試探", "紅軍派系",
    "統戰部", "華文傳媒", "賭徒耳語", "達賴救援", "還我河山", "青山里", "非暴力",
  ]));
});

test("ability references and bracketed text resolve to the printed abilities", () => {
  const { faction_by_id: sides, ability_templates: templates } = setup().game;
  const trade = faction.resolve_ability_text(templates, "【商貿組織】當您每回合第1次打出購買費用含資金的牌時，抽1張牌。");
  expect(trade).toMatchObject({ name: "商貿組織", type: "triggered", effect: "抽1張牌" });
  expect(faction.resolve_ability_text(templates, "【賭徒耳語】")).toEqual({
    name: "賭徒耳語", type: "activated", effect: "將1張手牌放進牌庫底，猜牌庫頂牌購買費用奇偶；若猜中獲得3點宣傳與3點資金。",
  });
  expect(faction.resolve_ability_text(templates, "商貿組織")).toBeNull();
  expect(faction.resolve_faction_abilities(sides, templates, "yue")).toEqual([trade]);
  expect(faction.resolve_faction_abilities(sides, templates, "red_army").map(a => a.name))
    .toEqual(["統戰部", "政工部", "國安部", "中紀委"]);
});

test("camp tokens, canonical faction names and sharing partners stay distinct", () => {
  const { faction_by_id: sides } = setup().game;
  expect(["red_army", "hong_kong", "taiwan_blue", "nonexistent"].map(id => faction.camp_token_for_faction_id(sides, id)))
    .toEqual(["紅軍", "香港", "臺灣", null]);
  expect(["民國派", "滇", "unknown"].map(faction.canonical_faction_name_to_id)).toEqual(["republican", "dian", "unknown"]);
  expect(faction.factions_sharing_with(sides, "hong_kong")).toEqual(new Set(["yue", "aomen"]));
  expect(faction.factions_sharing_with(sides, "taiwan_blue")).toEqual(new Set(["republican", "dian"]));
});

test("camp filters accept either the group or faction ID and preserve seat order", () => {
  const { game: { faction_by_id: sides, players }, player, red } = setup("taiwan_blue", "臺北");
  expect(faction.player_camp(sides, player)).toBe("taiwan");
  expect(faction.player_camp({ taiwan_blue: {} }, player)).toBe("taiwan_blue");
  expect(faction.player_matches_camp(sides, player, "")).toBe(true);
  expect(faction.player_matches_camp(sides, red, "unknown")).toBe(false);
  for (const [filter, seats] of [
    ["", players], ["taiwan", [player]], ["taiwan_blue", [player]], ["red_army", [red]],
  ] as const) {
    expect(faction.players_matching_camp(sides, players, filter)).toEqual(seats);
  }
});

test("development uses camp tags and only blocks listed Red bases for the current turn", () => {
  const { game, player } = setup();
  const { map, faction_by_id, turn_log } = game;
  expect(build.camp_token_for_player(faction_by_id, player)).toBe("香港");
  const allowed = (id: string, town: string) =>
    build.can_faction_develop_in_town(map, faction_by_id, turn_log, id, town);
  expect(allowed("hong_kong", "香港城")).toBe(true);
  expect(allowed("hong_kong", "北京")).toBe(false);
  expect(allowed("hong_kong", "巴黎")).toBe(true);
  expect(allowed("red_army", "巴黎")).toBe(false);
  expect(allowed("red_army", "未知城鎮")).toBe(false);
  expect(build.red_army_base_build_blocked(turn_log, "red_army", "北京")).toBe(false);
  expect(allowed("red_army", "北京")).toBe(true);
  turn_log.red_army_base_build_blocks = ["北京"];
  expect(build.red_army_base_build_blocked(turn_log, "red_army", "北京")).toBe(true);
  expect(build.red_army_base_build_blocked(turn_log, "hong_kong", "北京")).toBe(false);
  expect(allowed("red_army", "北京")).toBe(false);
  expect(allowed("red_army", "天津")).toBe(true);
});

test("physical occupancy reports owners and counts, not empty towns", () => {
  const { game: { map, players }, player, red } = setup();
  expect(build.organization_entries_at(players, "香港城")).toEqual([[player, 1]]);
  expect(build.town_has_physical_organization(players, "香港城")).toBe(true);
  expect(build.town_has_physical_organization(players, "澳門")).toBe(false);
  expect(build.organization_occupancy_violations(map, players)).toEqual([]);
  red.organizations.香港城 = 1;
  expect(build.organization_occupancy_violations(map, players)).toEqual([{
    town: "香港城", entries: [{ player_id: "a", player: "Actor", count: 1 }, { player_id: "r", player: "Red", count: 1 }],
  }]);
});

test("rail reachability from Hong Kong includes the origin and stops at three steps", () => {
  const { game: { map, towns_by_ruler, faction_by_id, players }, player } = setup();
  const reachable = Object.keys(map.towns).filter(town =>
    build.rail_reachable_within_three(map, towns_by_ruler, faction_by_id, players, player, "香港城", town));
  expect(new Set(reachable)).toEqual(new Set([
    "香港城", "九龍城", "柴灣", "沙田", "油尖旺", "葵青", "西貢", "觀塘", "大埔", "深水埗", "荃灣", "赤臘角", "黃大仙",
  ]));
});

test.each([[0, 22], [1, 40]])("seat %i can place organization %i, but not one more", (seat, limit) => {
  const { game } = setup();
  const owner = game.players[seat];
  expect(build.org_supply_limit(owner)).toBe(limit);
  const towns = Object.keys(game.map.towns).filter(t => t !== "澳門" && game.can_develop_in_town(owner, t));
  for (const town of towns.slice(0, limit - 2)) owner.organizations[town] = 1;
  expect(owner.total_organizations()).toBe(limit - 1);
  expect(build.has_org_supply(owner)).toBe(true);
  expect(game.can_develop_in_town(owner, "澳門")).toBe(true);
  owner.organizations[towns[limit - 2]] = 1;
  expect(build.has_org_supply(owner)).toBe(false);
  expect(game.can_develop_in_town(owner, "澳門")).toBe(false);
});

test("安全屋 extends both build menus by one step only inside the wall, never from zero range", () => {
  const { game, player } = setup();
  const { map, faction_by_id, players, ability_templates } = game;
  const fallback = (range: number) =>
    build.restricted_build_fallback_towns(map, faction_by_id, players, ability_templates, player, range);
  const legal = ["九龍城", "柴灣", "澳門", "赤柱", "廣州", "沙田", "油尖旺", "葵青", "西貢", "觀塘", "赤臘角"];
  expect(fallback(0)).toEqual(new Set());
  expect(fallback(1)).toEqual(new Set(["香港城", ...legal]));
  const menus = () => [
    game._card_build_town_choices(player, { range: 1 }), game._interactive_support_build_towns(player, true),
  ];
  for (const menu of menus()) expect(menu).toEqual(legal.slice().sort().map(town => ({ town })));
  player.organizations.九龍城 = 1;
  expect(fallback(1).has("東沙")).toBe(true);
  expect(game.can_develop_in_town(player, "東沙")).toBe(true);
  for (const menu of menus()) expect(menu).not.toContainEqual({ town: "東沙" });
});

test.each([
  ["taiwan_green", "臺北", "成都", "本土社團"],
  ["taiwan_blue", "臺北", "曼谷", "民國之心"],
  ["republican", "三亞", "成都", "還我河山"],
])("%s records a build but only draws and earns congress credit at turn end", (id, base, town, ability) => {
  const { game, player } = setup(id, base);
  const bonus = new Card(`${ability}加抽`, "command");
  player.deck.draw_pile = [bonus];
  if (id === "taiwan_green") {
    const context = { effect_type: "interactive_build_anywhere_inner", card_name: "東洋奧援" };
    expect(game._resolve_support_interaction_result(player, { town }, { context })).toMatchObject({ success: true });
    expect(player.organizations[town]).toBe(1);
  } else {
    game._record_action_build(player, town);
  }
  expect(game.turn_log.built_towns).toEqual([town]);
  expect(player.hand).toHaveLength(5);
  expectCongress(game, 0);
  game._apply_turn_end_faction_abilities(player);
  expect(player.hand).toHaveLength(6);
  expect(player.hand.at(-1)).toBe(bonus);
  expect(game.action_log.join("\n")).toContain(`triggered ${ability} and drew 1 card`);
  expectCongress(game, 1);
});

test("游擊隊 waits behind the remaining build and does not discard for Red before the owner chooses", () => {
  const { game, player, red } = setup("uyghur_istanbul", "伊斯坦堡");
  player.organizations.烏魯木齊 = 1;
  player.hand = [new Card("組織經驗丙", "organization"), new Card("組織經驗丙", "organization")];
  red.hand = [new Card("追隨者", "propaganda")];
  for (let i = 0; i < 2; i++) expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  const chooseTown = (name: string) =>
    answer(game, game.pending_choice!.towns.findIndex(({ town }: { town: string }) => town === name));
  expect(chooseTown("吐魯番")).toMatchObject({ success: true, town: "吐魯番", pending_choice: true });
  expect(game.pending_choice?.choice_key).toBe("card_build_organization");
  expect(game._pending_guerrilla_players).toEqual([player.id]);
  expect(chooseTown("昌吉")).toMatchObject({ success: true, town: "昌吉", pending_choice: true });
  expect(game.pending_choice).toMatchObject({ choice_key: "guerrilla_reward", player_id: player.id });
  expect(red.hand).toHaveLength(1);
  expectCongress(game, 1);
});

test.each([
  ["reform_opening", "三亞", "紅軍派系", "era_inspect_deck_top_and_reorder"],
  ["aomen", "澳門", "賭徒耳語", "guess_ability_bottom_card"],
  ["zhuang", "南寧", "民族祭儀", "guess_ability_bottom_card"],
])("%s in %s: %s is only used and credited after selection", (id, base, name, key) => {
  const { game, player } = setup(id, base);
  player.hand = [new Card("追隨者", "propaganda"), new Card("樂捐者", "money")];
  const hand = player.hand.slice();
  player.deck.draw_pile = [new Card("甲", "command"), new Card("乙", "command"), new Card("武裝者", "armed")];
  const started = game._activated_faction_action(player, name, { guess: "even" });
  expect(started).toMatchObject({ success: true, pending_choice: true });
  expect(game.pending_choice?.choice_key).toBe(key);
  expect(player.hand).toEqual(hand);
  expectCongress(game, 0);
  expect(game.turn_log.faction_action_used).toBe(false);
  const choice_id = game.pending_choice!.choice_id;
  expect(apply(game, "a", { action: "cancel_choice", choice_id })).toEqual({ error: "This choice cannot be cancelled" });
  expect(game.pending_choice?.choice_id).toBe(choice_id);
  expectCongress(game, 0);
  expect(answer(game, name === "紅軍派系" ? [0, 1, 2] : 0)).toMatchObject({ success: true });
  expect(game.pending_choice).toBeNull();
  expect(game.turn_log.faction_action_used).toBe(true);
  expectCongress(game, 1);
});

test("立場試探 counts immediately, and 民族祭儀 counts before the missed-guess reward choice", () => {
  const probe = setup("liberals", "三亞");
  expect(probe.game._activated_faction_action(probe.player, "立場試探")).toMatchObject({ success: true });
  expectCongress(probe.game, 1);
  const { game, player } = setup("zhuang", "南寧");
  player.hand = [new Card("追隨者", "propaganda")];
  player.deck.draw_pile = [new Card("武裝者", "armed")];
  expect(game._activated_faction_action(player, "民族祭儀", { guess: "odd" })).toMatchObject({ pending_choice: true });
  expect(game.pending_choice?.choice_key).toBe("ethnic_ritual_miss_reward");
  expectCongress(game, 1);
  expect(answer(game, 0)).toMatchObject({ success: true });
  expect(player.resources.propaganda).toBe(2);
  expectCongress(game, 1);
});

test("賭徒耳語 with one hand card reveals only the top card and keeps the bottom card private", () => {
  const { game, player } = setup("aomen", "澳門");
  const bottom = new Card("追隨者", "propaganda");
  const top = new Card("宣傳家", "propaganda");
  player.hand = [bottom];
  player.deck.draw_pile = [top];
  const result = game._activated_faction_action(player, "賭徒耳語", { guess: "odd" });
  expect(result).toMatchObject({ success: true, result: { revealed_card: "宣傳家", hit: true } });
  expect(result.result).not.toHaveProperty("bottom_card");
  expect(game.project("r").action_log.join("\n")).not.toContain(bottom.name);
  expect(game.pending_choice).toBeNull();
  expect(player.hand).toEqual([]);
  expect(player.deck.draw_pile).toEqual([bottom, top]);
});

test("the market projects each viewer's faction restrictions using the payment rules", () => {
  for (const [id, base, reason] of [
    ["tibet_dharamsala", "達蘭薩拉", "非暴力"], ["tibet_dehradun", "德拉敦", "印度研究分析室"],
  ]) {
    const { game, player } = setup(id, base);
    game.current_player_index = 0;
    player.resources = { money: 20, propaganda: 20 };
    game.purchase_area[6] = reason === "非暴力" ? new Card("武裝者", "armed") : game._make_support_card("東洋奧援");
    const error = game.project("a").purchase_area_restrictions[6];
    expect(error).toContain(reason);
    expect(game.project("r").purchase_area_restrictions[6]).toBeNull();
    expect(game.buy_cards([0, 6])).toEqual({ error });
    expect(player.resources).toEqual({ money: 20, propaganda: 20 });
  }
});

test("restriction checks do not earn congress credit", () => {
  const peaceful = setup("minyun", "巴黎");
  peaceful.player.hand = [new Card("武裝者", "armed")];
  expect(peaceful.game.play_card(0, "action").error).toContain("非暴力");
  expectCongress(peaceful.game, 0);
  const limited = setup("uyghur_munich", "慕尼黑");
  expect(limited.game._faction_restricts_ignore_distance_build(limited.player, "成都")).toBe(true);
  expectCongress(limited.game, 0);
  const { game, player } = setup("tibet_dehradun", "德拉敦");
  expect(game._can_player_gain_flag_card(player, game._make_support_card("東洋奧援"))[0]).toBe(false);
  expectCongress(game, 0);
});

test("unrelated abilities cannot trigger a first-money or expansion draw", () => {
  const { game, player } = setup();
  const hand = player.hand.slice();
  expect(game._maybe_trigger_first_money_draw(player, "其他能力", true)).toBe(false);
  expect(game._maybe_trigger_turn_end_expansion_draw(player, "本土社團", true, true)).toBe(false);
  expect(player.hand).toEqual(hand);
  expectCongress(game, 0);
});

test.each(["基金會", "共合會"])("%s grants two money only once and only on a money cost", name => {
  const { game, player } = setup("tibet_dharamsala", "達蘭薩拉");
  expect(game._maybe_trigger_first_money_gain(player, name, false)).toBe(false);
  expect(player.resources.money).toBe(0);
  expect(game._maybe_trigger_first_money_gain(player, name, true)).toBe(true);
  expect(game._maybe_trigger_first_money_gain(player, name, true)).toBe(false);
  expect(player.resources.money).toBe(2);
  expectCongress(game, 1);
});

test("印度研究分析室 needs both the ability and an India flag", () => {
  const { game, player, red } = setup("tibet_dehradun", "德拉敦");
  const flag = game._make_support_card("印度奧援");
  expect(game._maybe_trigger_india_research_room(player, null)).toBe(false);
  expect(game._maybe_trigger_india_research_room(red, flag)).toBe(false);
  expect(game._maybe_trigger_india_research_room(player, new Card("追隨者", "propaganda"))).toBe(false);
  expect([player.resources.money, red.resources.money]).toEqual([0, 0]);
  expect(game._maybe_trigger_india_research_room(player, flag)).toBe(true);
  expect(player.resources.money).toBe(2);
  expectCongress(game, 1);
});

test("the ruler index covers every map town; Tibet falls back to sorted camp tags", () => {
  const { map, towns_by_ruler } = setup().game;
  const towns = Object.entries(catalog.map.towns);
  expect(towns).toHaveLength(289);
  const byRuler: Record<string, string[]> = {};
  const tibet: string[] = [];
  for (const [town, info] of towns) {
    for (const ruler of info.ruler) (byRuler[ruler] ??= []).push(town);
    if (info.camp.some(camp => camp === "藏國")) tibet.push(town);
    expect(town_matches_region_alias(map, towns_by_ruler, town, "taiwan"), town).toBe(info.ruler.includes("臺灣"));
    expect(town_matches_region_alias(map, towns_by_ruler, town, "china"), town).toBe(info.ruler.includes("紅軍"));
  }
  for (const names of Object.values(byRuler)) names.sort();
  expect(towns_by_ruler).toEqual(byRuler);
  expect(byRuler.藏國).toBeUndefined();
  expect(towns_for_region_alias(map, towns_by_ruler, "tibet_region")).toEqual(tibet.sort());
  for (const region of [null, ""]) expect(town_matches_region_alias(map, towns_by_ruler, "臺北", region)).toBe(true);
  expect(town_neighbors(map, "")).toEqual(new Set());
});

test("active effects keep side order and modifiers default to one remaining turn", () => {
  const first = { id: "era1", effects: { red: { type: "x" }, non_red: { type: "y" } } };
  const second = { id: "era2", effects: { red: { type: "z" } } };
  expect(build.active_era_effects([])).toEqual([]);
  expect(build.active_era_effects([first, second])).toEqual([
    [first, "red", { type: "x" }], [first, "non_red", { type: "y" }], [second, "red", { type: "z" }],
  ]);
  const modifier = { type: "restrict_build" };
  expect(active_event_modifiers([modifier])).toEqual([modifier]);
});

test("card types allow an empty filter and unknown cards provide no build effects", () => {
  const armed = new Card("武裝者", "armed");
  expect(card_matches_types(armed, [])).toBe(true);
  expect(card_matches_types(armed, new Set(["armed", "equipment"]))).toBe(true);
  expect(card_matches_types(armed, new Set(["support"]))).toBe(false);
  expect(card_build_effects(setup().game._action_engine_cards(), new Card("未知牌", "command"))).toEqual([]);
});

test.each([
  ["support_interaction", "town", "interactive_build_near_inner", true],
  ["support_interaction", "target", "interactive_build_near_inner", false],
  ["support_interaction", "town", "gain_resource", false],
  ["draw_choice", "town", "interactive_build_near_inner", false],
] as const)("map selection: %s / %s / %s", (choice_key, step, effect_type, expected) => {
  expect(choice_is_card_map_interaction({ choice_key, step, context: { effect_type } })).toBe(expected);
});

test("missing log rules retain public entries and align private overrides with the newest entry", () => {
  const rule = { private_messages: { a: "private" }, public_message: "public" };
  expect(project_action_log(["plain"], [null], "a")).toEqual(["plain"]);
  expect(project_action_log(["old", "raw"], [rule], "a")).toEqual(["old", "private"]);
  expect(project_action_log(["old", "raw"], [rule], "r")).toEqual(["old", "public"]);
});

test("printed costs agree across the support catalog, purchase area and top-card checks", () => {
  const { structured_cards: cards, support_taxonomy: supports } = setup().game;
  for (const { name } of supports) {
    const expected = name === "紅軍奧援" ? { money: 0, propaganda: 0 } : { money: 1, propaganda: 2 };
    expect(cost.support_card_cost(supports, name), name).toEqual(expected);
  }
  for (const [name, type, money, propaganda] of [
    ["武裝者", "armed", 2, 0], ["宣傳家", "propaganda", 0, 3], ["資助者", "money", 2, 1],
    ["英美奧援", "support", 1, 2], ["未知牌", "command", 0, 0],
  ] as const) {
    const card = new Card(name, type);
    expect(cost.card_purchase_cost(cards, supports, card), name).toEqual({ money, propaganda });
    expect(cost.purchase_area_card_cost_money(cards, supports, card), name).toBe(money);
    expect(cost.purchase_area_card_cost_total(cards, supports, card), name).toBe(money + propaganda);
    expect(cost.top_card_cost_total(cards, supports, card), name).toBe(money + propaganda);
  }
});

test("only active discounts stack with armories and the Hong Kong era", () => {
  const { game, player } = setup();
  const armed = new Card("武裝者", "armed");
  const group = new Card("武裝集團", "armed");
  expect(cost.event_reduce_cost_amount([])).toBe(0);
  expect(cost.event_reduce_cost_amount(active_event_modifiers([
    { type: "reduce_cost", amount: 2, remaining_turns: 1 }, { type: "reduce_cost", amount: 1, remaining_turns: 1 },
    { type: "restrict_build", amount: 99, remaining_turns: 1 }, { type: "reduce_cost", amount: 5, remaining_turns: 0 },
  ]))).toBe(3);
  expect(game._effective_purchase_cost(player, armed)).toEqual({ money: 2, propaganda: 0 });
  // Synthetic ownership isolates the cost calculation: Hong Kong cannot develop an armory normally.
  player.organizations.美斯樂 = 1;
  expect(game._effective_purchase_cost(player, armed)).toEqual({ money: 1, propaganda: 0 });
  game.event_modifiers = [{ type: "reduce_cost", amount: 1, remaining_turns: 1 }];
  expect(game._effective_purchase_cost(player, armed)).toEqual({ money: 0, propaganda: 0 });
  expect(game._effective_purchase_cost(player, group)).toEqual({ money: 2, propaganda: 0 });
  expect(game.era_engine.activate_era("hong_kong")).toBe(true);
  expect(game._effective_purchase_cost(player, group)).toEqual({ money: 0, propaganda: 0 });
});

test("payment policy prefers 華文傳媒 over 國際線 and otherwise stays inactive", () => {
  expect(purchase_payment_policy(() => false)).toMatchObject({ active: false, ability_name: null });
  expect(purchase_payment_policy((name: string) => ["國際線", "華文傳媒"].includes(name))).toEqual({
    type: "propaganda_then_money_shortfall", active: true, ability_name: "華文傳媒",
    eligible_cost: "propaganda", allocation_scope: "batch",
  });
});

test("國際線 allocates propaganda in batch order and substitutes money only for the shortfall", () => {
  const policy = purchase_payment_policy((name: string) => name === "國際線");
  expect(policy).toMatchObject({ active: true, ability_name: "國際線" });
  const single = allocate_purchase_payments({ money: 10, propaganda: 1 }, policy, ["a"], [{ money: 2, propaganda: 3 }]);
  expect(single).toMatchObject({ success: true, payments: [{ money: 4, propaganda: 1 }], substitution_money: [2] });
  const price = { money: 0, propaganda: 2 };
  const batch = allocate_purchase_payments({ money: 0, propaganda: 3 }, policy, ["a", "b"], [price, price]);
  expect(batch).toMatchObject({
    success: false, payments: [{ money: 0, propaganda: 2 }, { money: 1, propaganda: 1 }], substitution_money: [0, 1],
  });
});
