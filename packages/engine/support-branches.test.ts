import { expect, test } from "vitest";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";

function setup(name = "英美奧援", faction = "federalists", others: Record<string, string> = {}, event = "東突厥集中營") {
  const factions = { a: faction, r: "red_army", ...others };
  const game = new Game(Object.keys(factions).map((id) => [id, id]), "sample_53", factions, new GameRandom(42));
  game.game_phase = "main";
  game.pending_base_choices = {};
  game.pending_choice = null;
  game.event_modifiers = [];
  game.event_deck.draw_pile = [game._event_by_name(event)!];
  game._start_event_phase();
  for (const p of game.players) {
    p.hand = [];
    p.deck.discard_pile = [];
    p.organizations = {};
  }
  const [actor, red, ally, other] = game.players;
  actor.base = "成都";
  actor.organizations = { 北京: 1 };
  actor.hand = [name.endsWith("奧援") ? game._make_support_card(name) : new Card(name, "spy")];
  actor.deck.draw_pile = [game._starter_card("追隨者"), game._starter_card("樂捐者")];
  red.base = "西安";
  red.organizations = { 天津: 1 };
  red.hand = [game._starter_card("追隨者")];
  return { game, actor, red, ally, other };
}

function openSupport(game: Game, tier: number) {
  expect(game.play_card(0, "action")).toMatchObject({ success: true, pending_choice: true, tier });
  return game.project("a").pending_choice;
}

function choose(game: Game, index = 0, id = "a") {
  const result = game.resolve_pending_choice(id, index, null, game.project(id).pending_choice.choice_id);
  expect(result).toMatchObject({ success: true });
  return result;
}

const names = (cards: Card[]) => cards.map((card) => card.name);
const towns = (entries: { town: string }[]) => entries.map((entry) => entry.town);

test("unknown cards and missing print text do not acquire a support effect", () => {
  const { game, actor } = setup();
  const normal = game._starter_card("追隨者");
  expect(game._support_taxonomy_entry("不存在的卡_xyz")).toBeNull();
  expect(game._support_card_runtime_type("不存在的卡_xyz")).toBe("support");
  expect(game._is_starter_support_card("英美奧援")).toBe(false);
  expect(game._is_support_card(normal)).toBe(false);
  expect(game._support_card_variant_info(normal)).toBeNull();
  expect(game._support_card_tier(actor, new Card("不存在的卡_xyz", "support"))).toEqual([1, null, []]);
  expect(game._support_card_effect_text("英美奧援", 1, 999)).toBeNull();
  expect(game._resolve_support_card_effect("英美奧援", 1, 999)).toEqual([null, null]);
});

const ordinary = [
  ["英美奧援", "", { money: 1 }],
  ["東洋奧援", "東京", { built: 1 }],
  ["南洋奧援", "臺北", { hand: ["樂捐者", "追隨者"] }],
  ["印度奧援", "", { discarded: ["分神"] }],
  ["天方奧援", "佬沃", { discarded: ["追隨者"] }],
  ["歐洲奧援", "", { propaganda: 2 }],
  ["北國奧援", "東京", { enemy: 0 }],
  ["臺灣奧援", "臺北", { enemy: 0, built: 1 }],
] as const;

test.each(ordinary)("%s applies its effect and triggers 商貿組織 exactly once", (name, town, effect) => {
  const { game, actor, red } = setup(name);
  if (town) actor.organizations[town] = 1;
  const before = actor.total_organizations();
  expect(game.play_card(0, "action")).toMatchObject({ success: true });
  if (game.pending_choice) {
    expect(actor.hand).toEqual([]);
    choose(game);
  }
  expect(game.pending_choice).toBeNull();
  expect({
    ...actor.resources, hand: names(actor.hand), built: actor.total_organizations() - before,
    discarded: names(red.deck.discard_pile), enemy: red.total_organizations(),
  }).toMatchObject({ hand: ["樂捐者"], ...effect });
  expect(game.turn_log.faction_first_money_triggered).toBe(true);
  expect(game.project("a").action_log.filter((line) => line.includes("triggered 商貿組織"))).toHaveLength(1);
});

test.each(ordinary)("%s I credits 東突厥集中營 on play, before any choices", (name) => {
  const { game, actor } = setup(name, "liberals");
  expect(game._support_card_tier(actor, actor.hand[0])[0]).toBe(1);
  expect(game.play_card(0, "action")).toMatchObject({ success: true });
  expect(game.project("a").current_event?.progress).toMatchObject({ count: 1, succeeded: true, last_actor_id: "a" });
});

test("南洋奧援 I triggers 商貿組織 after the mandatory discard", () => {
  const { game, actor } = setup("南洋奧援");
  expect(openSupport(game, 1).choice_key).toBe("draw_then_discard_choice");
  expect(choose(game).discarded_card).toBe("樂捐者");
  expect(names(actor.hand)).toEqual(["追隨者"]);
});

test.each(["天方奧援", "臺灣奧援"])("%s with no target is disabled before play and earns no credit", (name) => {
  const { game, actor, red } = setup(name);
  if (name === "天方奧援") {
    game.current_player_index = 1;
    [actor.hand, red.hand] = [red.hand, actor.hand];
    actor.organizations = { 臺北: 1 };
  } else {
    actor.organizations.東京 = 1;
    red.organizations = {};
  }
  const id = game.current_player().id;
  const before = game.project(id);
  expect(before.players[game.current_player_index].hand_action_legality).toEqual([
    { playable: false, no_legal_target: true, reason: "這張奧援卡目前沒有合法目標。" },
  ]);
  expect(game.play_card(0, "action")).toMatchObject({ no_legal_target: true });
  expect(game.project(id)).toEqual(before);
  expect(game.event_progress).toMatchObject({ count: 0, succeeded: false });
});

test.each([false, true])("印度研究分析室 waits for the reaction to 印度奧援 (cancel: %s)", (cancel) => {
  const { game, actor, red } = setup("印度奧援", "tibet_dehradun", {}, "全國人大召開");
  if (cancel) actor.organizations.德里 = 1;
  red.hand = [new Card("爆料黑幕", "reaction")];
  game.static_purchase_supply.分神 = 3;
  game.turn_phase = "event";
  expect(game.project("a")).toMatchObject({
    turn_phase: "event", pending_choice: null,
    current_event: { name: "全國人大召開", progress: { required: 1, status: "active" } },
  });
  expect(game.play_card(0, "action")).toEqual({ error: "Not in ACTION phase" });
  expect(game.advance_turn_phase().success).toBe(true);
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  expect(game.project("r").pending_choice.choice_key).toBe("cancel_other_player_action");
  expect(game.event_progress.count).toBe(0);
  choose(game, Number(cancel), "r");
  expect(actor.resources.money).toBe(cancel ? 0 : 2);
  expect(game.turn_log.india_flag_money_triggered).toBe(!cancel);
  expect(game.event_progress).toMatchObject({ count: Number(!cancel), succeeded: !cancel });
  expect(game.static_purchase_supply.分神).toBe(cancel ? 3 : 2);
  expect(names(red.deck.discard_pile)).toEqual([cancel ? "爆料黑幕" : "分神"]);
  expect(names(actor.deck.discard_pile)).toEqual(["印度奧援"]);
  expect(game.action_log.filter((line) => line.includes("triggered 印度研究分析室"))).toHaveLength(Number(!cancel));
});

test.each(["resource", "action", "cancel"])("紅軍奧援: printed resources are not purchase costs (%s)", (mode) => {
  const { game, actor, red } = setup("紅軍奧援", "liberals");
  game.current_player_index = 1;
  red.hand = actor.hand;
  actor.hand = mode === "cancel" ? [new Card("爆料黑幕", "reaction")] : [];
  const card = red.hand[0];
  expect(game._is_starter_support_card(card.name)).toBe(true);
  expect(card.resources).toEqual({ money: 1, propaganda: 1 });
  expect(game._card_purchase_cost(card)).toEqual({ money: 0, propaganda: 0 });
  const decks = game.players.map((p) => [...p.deck.draw_pile]);
  const result = game.play_card(0, mode === "cancel" ? "action" : mode);
  expect(result).toMatchObject(mode === "cancel" ? { pending_choice: true } : { success: true });
  expect(game.event_progress).toMatchObject({ count: 0, succeeded: false });
  if (mode === "cancel") {
    expect(choose(game, 1).canceled).toBe(true);
    expect(game.turn_log.canceled_propaganda_card).toBe(false);
    expect(game.event_progress).toMatchObject({ count: 1, last_actor_id: actor.id });
    expect(actor.hand).toEqual([]);
  } else if (mode === "action") {
    choose(game, 0, "r");
  } else {
    expect(red.resources).toEqual({ money: 1, propaganda: 1 });
    expect(red.deck.discard_pile).toEqual([card]);
    expect(actor.deck.discard_pile).toEqual([]);
  }
  if (mode !== "action") expect(game.players.map((p) => p.deck.draw_pile)).toEqual(decks);
  expect(game.pending_choice).toBeNull();
});

function green(name: string, extra: Record<string, string> = {}) {
  const state = setup(name, "taiwan_green", { b: "gender_revolution", ...extra });
  const { actor, ally, red } = state;
  actor.base = "臺北";
  actor.organizations = { 臺北: 1 };
  ally.base = "天津";
  ally.organizations = { 天津: 1 };
  red.organizations = { 北京: 1 };
  return state;
}

test.each([[1, "", 1], [2, "佬沃", 1], [3, "利雅德", 2]] as const)(
  "天方奧援 %i reaches 北京 from the shared 天津 base", (tier, town, count) => {
    const { game, actor, red } = green("天方奧援");
    if (town) actor.organizations[town] = 1;
    red.base = "北京";
    red.hand.push(game._starter_card("樂捐者"), game._starter_card("追隨者"));
    expect(openSupport(game, tier).targets).toMatchObject([{ player_id: "r" }]);
    choose(game);
    if (tier === 1) expect(choose(game, 1, "r").discarded_card).toBe("樂捐者");
    expect(red.hand).toHaveLength(3 - count);
    expect(red.deck.discard_pile).toHaveLength(count);
    expect(game.pending_choice).toBeNull();
  },
);

test.each([
  ["東洋奧援", 2, "臺北", [], 1],
  ["北國奧援", 2, "東京", ["北京"], 0],
  ["北國奧援", 3, "海參崴", ["北京", "濟南"], 0],
  ["臺灣奧援", 2, "東京", ["北京"], 0],
  ["臺灣奧援", 3, "臺北", ["北京"], 1],
] as const)("%s %i uses 天津 as a shared origin through confirmation", (name, tier, town, enemies, built) => {
  const { game, actor, red } = green(name);
  actor.organizations = { [town]: 1 };
  red.organizations = Object.fromEntries(enemies.map((t) => [t, 1]));
  const choice = openSupport(game, tier);
  expect(choice.choice_key).toBe("support_interaction");
  choose(game, towns(enemies.length ? choice.targets : choice.towns).indexOf("北京"));
  if (enemies.length === 2) {
    expect(game.project("a").pending_choice.targets).toMatchObject([{ town: "濟南" }]);
    choose(game);
  }
  expect(game.pending_choice).toBeNull();
  expect(red.organizations).toEqual({});
  expect(actor.organizations.北京 ?? 0).toBe(built);
});

test.each(["fresh", "old"])("天方 I: submit the %s menu after a shared target expires", (menu) => {
  const { game, ally, red, other } = green("天方奧援", { c: "liberals" });
  ally.organizations.南京 = 1;
  other.organizations = { 上海: 1 };
  other.hand = [game._starter_card("樂捐者")];
  const old = openSupport(game, 1);
  expect(old.targets).toMatchObject([{ player_id: "r" }, { player_id: "c" }]);
  red.hand = [];
  const submitOld = () => game.resolve_pending_choice("a", 0, null, old.choice_id);
  expect(submitOld()).toMatchObject({ error: "Target player has no hand cards", retryable: true });
  expect(game.project("a").pending_choice.targets).toMatchObject([{ player_id: "c" }]);
  if (menu === "old") return expect(submitOld()).toEqual({ error: "Stale pending choice" });
  choose(game);
  choose(game, 0, "c");
  expect(other.hand).toEqual([]);
});

test.each(["fresh", "old"])("東洋 III: submit the %s menu after a town becomes occupied", (menu) => {
  const { game, actor, red } = setup("東洋奧援");
  actor.organizations.東京 = 1;
  const old = openSupport(game, 3);
  const stale = old.towns[0].town;
  red.organizations[stale] = 1;
  const submitOld = () => game.resolve_pending_choice("a", 0, null, old.choice_id);
  expect(submitOld()).toMatchObject({ error: "Invalid build town", retryable: true, pending_choice: true });
  const fresh = towns(game.project("a").pending_choice.towns);
  expect(fresh).not.toContain(stale);
  if (menu === "old") return expect(submitOld()).toEqual({ error: "Stale pending choice" });
  choose(game);
  expect(actor.organizations[fresh[0]]).toBe(1);
  expect(game.pending_choice).toBeNull();
});

test("粵 can build, discard and dissolve from shared 廣州; 北國 I charges 香港 only on confirmation", () => {
  const { game, actor, ally, red } = setup("北國奧援", "yue", { b: "hong_kong" });
  actor.organizations = {};
  ally.organizations = { 廣州: 1 };
  red.organizations = { 深圳: 1 };
  expect(game._organization_towns_for_player(actor)).toEqual(["廣州"]);
  expect(towns(game._interactive_support_build_towns(actor, true))).toContain("梅州");
  expect(game._player_has_org_within_steps_of_player(actor, red)).toBe(true);
  expect(game._interactive_support_dissolve_targets(actor, false, 1, null, null, true))
    .toContainEqual(expect.objectContaining({ player_id: "r", town: "深圳" }));
  expect(towns(openSupport(game, 1).towns)).toEqual(["廣州"]);
  choose(game);
  expect(ally.organizations).toEqual({ 廣州: 1 });
  expect(game.project("a").pending_choice.targets).toMatchObject([{ player_id: "r", town: "深圳" }]);
  choose(game);
  expect([ally.organizations, red.organizations]).toEqual([{}, {}]);
  expect(game.action_log.join("\n")).toContain("廣州（實體屬於b） for 北國奧援");
});

test("臺灣 III offers 廣州 only under its physical owner, not its sharing partner", () => {
  const { game, actor, ally, other, red } = setup("臺灣奧援", "federalists", { b: "yue", c: "hong_kong" });
  actor.organizations = { 臺北: 1, 深圳: 1 };
  red.organizations = {};
  other.organizations = { 廣州: 1 };
  expect(openSupport(game, 3).targets).toMatchObject([{ player_id: "c", town: "廣州" }]);
  expect(game._can_replace_dissolved_org_with_own(actor, ally, "廣州")).toBe(false);
  expect(other.organizations).toEqual({ 廣州: 1 });
});

test.each([[1, ["福州"]], [2, ["福州", "廈門"]]] as const)(
  "派遣間諜 keeps the inner-wall restriction at range %i from 馬祖", (range, targets) => {
    const { game, actor, ally, red } = setup("派遣間諜", "yue", { b: "hong_kong" });
    actor.organizations = {};
    const owner = range === 1 ? actor : ally;
    owner.organizations = { 馬祖: 1 };
    red.organizations = { 金門: 1, 福州: 1, 廈門: 1 };
    game.event_modifiers = [{ type: "scoped_card_range", card_types: ["spy"], range, target_region: "china" }];
    expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
    choose(game);
    if (owner === ally) choose(game, 1, "b");
    const choice = game.project("a").pending_choice;
    expect(towns(choice.targets)).toEqual(targets);
    expect(choice.prompt).toContain(`${range} 格內`);
    expect(owner.organizations).toEqual({ 馬祖: 1 });
    choose(game, targets.length - 1);
    expect(owner.organizations).toEqual({});
    expect(red.organizations).toEqual(range === 1 ? { 金門: 1, 廈門: 1 } : { 金門: 1, 福州: 1 });
  },
);

test.each(["內應間諜", "情報網"])("%s rechecks the selected town, not just its owner", (name) => {
  const { game, actor, red } = setup(name, "yue");
  const intel = name === "情報網";
  actor.organizations = intel ? { 桃園: 1 } : { 臺北: 1 };
  red.organizations = { 新北: 1, 新竹: 1 };
  if (!intel) game.event_modifiers = [{ type: "scoped_card_range", card_types: ["spy"], range: 2 }];
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  if (intel) choose(game, 1);
  const choice = game.project("a").pending_choice;
  expect(towns(choice.targets)).toEqual(["新北", "新竹"]);
  actor.organizations = { 臺北: 1 };
  const result = game.resolve_pending_choice("a", 1, null, choice.choice_id);
  expect(result).toMatchObject(intel ? { error: "Target organization is no longer within range" } : { success: true });
  expect(red.organizations).toEqual(intel ? { 新北: 1, 新竹: 1 } : { 新北: 1 });
});

test("a legacy own-only 天方 target cannot silently switch to shared 廣州", () => {
  const { game, actor, red, ally } = setup("天方奧援", "yue", { b: "hong_kong" });
  actor.organizations = { 廣州: 1, 佬沃: 1 };
  ally.organizations = { 廣州: 1 };
  red.organizations = { 深圳: 1 };
  expect(openSupport(game, 2).targets).toMatchObject([{ player_id: "r" }]);
  game.pending_choice!.context.include_shared_source = false;
  const ownRange = () => game._player_has_org_within_steps_of_player(actor, red, 1, null, false);
  expect(ownRange()).toBe(true);
  delete actor.organizations.廣州;
  expect(ownRange()).toBe(false);
  expect(game._player_has_org_within_steps_of_player(actor, red)).toBe(true);
  expect(choose(game)).toMatchObject({ effect_fizzled: true, reason: "Target player is not within range" });
  expect(names(red.hand)).toEqual(["追隨者"]);
});

test.each([["北國奧援", ["東洋"]], ["臺灣奧援", ["東洋", "南洋"]]] as const)(
  "%s II includes tied 東洋 and leading preferences, never trailing 歐洲", (name, matches) => {
    const { game, actor, red } = setup(name);
    actor.organizations = { 巴黎: 1, 東京: 1, 佬沃: 1 };
    red.organizations = { 日內瓦: 1, 慕尼黑: 1, 大阪: 1 };
    expect(game._support_card_tier(actor, actor.hand[0])).toEqual([2, 0, matches]);
  },
);

test("sharing opens origins, never regional leadership", () => {
  const { game, actor, red, ally } = setup("英美奧援", "hong_kong", { b: "yue" });
  actor.organizations = {};
  ally.organizations = { 巴黎: 1 };
  red.organizations = { 日內瓦: 1 };
  expect(game._organization_towns_for_player(actor)).toEqual(["巴黎"]);
  expect(game._support_card_tier(actor, actor.hand[0])).toEqual([1, 0, []]);
});

test("臺灣: eight owned plus two shared cannot beat nine owned", () => {
  const { game, actor, red, ally } = green("臺灣奧援");
  const taiwan = [...game.towns_by_ruler.臺灣];
  expect(taiwan.length).toBeGreaterThanOrEqual(19);
  for (const [player, count] of [[actor, 8], [ally, 2], [red, 9]] as const) {
    player.organizations = Object.fromEntries(taiwan.splice(0, count).map((town) => [town, 1]));
  }
  expect(game._support_card_tier(actor, actor.hand[0])).toEqual([1, 0, []]);
});

test("purchase copies retain their own print through discard, shuffle and draw", () => {
  const { game, actor } = setup();
  actor.organizations = { 東京: 1 };
  actor.resources = { money: 10, propaganda: 10 };
  actor.deck.draw_pile = [];
  actor.hand = [];
  const cards = [
    game._make_support_card("英美奧援", 1),
    game._make_support_card("北國奧援", 1),
    new Card("領導", "command"),
  ];
  const fixed = game._static_purchase_cards();
  game.purchase_area = [...fixed, ...cards];
  const prints = [["東洋", "臺灣"], ["天方", "印度"]].map((tier2_regions) => ({ variant_index: 1, tier2_regions }));
  expect(game.buy_cards(cards.map((_, i) => fixed.length + i)).success).toBe(true);
  expect(game.project("r").players[0].discard_variants).toMatchObject([...prints, null]);
  expect(actor.deck.discard_pile[2]).not.toHaveProperty("variant_index");
  actor.hand = actor.deck.draw(3);
  const index = names(actor.hand).indexOf("英美奧援");
  expect(game.project("a").players[0].hand_variants[index]).toMatchObject(prints[0]);
  expect(game._support_card_tier(actor, actor.hand[index])).toEqual([2, 1, ["東洋"]]);
});

test.each([
  ["臺灣奧援", 2, ["東洋", "南洋"]], ["北國奧援", 1, ["自訂區域"]],
] as const)("%s reports the supplied tier and matches when opening its menu", (name, tier, matches) => {
  const { game, actor, red } = setup(name, tier === 2 ? "taiwan_green" : "liberals");
  actor.base = tier === 2 ? "臺北" : "海參崴";
  actor.organizations = tier === 2 ? { 臺北: 1, 屏東: 1, 佬沃: 1, 馬祖: 1 } : { 巴黎: 1, 日內瓦: 1 };
  red.organizations = tier === 2 ? { 北京: 1, 福州: 1 } : { 慕尼黑: 1 };
  // The original proof route injects these matches independently of the board.
  game._support_card_tier = () => [tier, 0, [...matches]];
  expect(game.play_card(0, "action")).toMatchObject({ success: true, pending_choice: true, tier, matched_rulers: matches });
  expect(game.project("a").pending_choice.choice_key).toBe("support_interaction");
  expect(game.event_progress).toMatchObject({ count: 1, succeeded: true });
});
