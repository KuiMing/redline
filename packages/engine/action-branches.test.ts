import { expect, test } from "vitest";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function cards(game: Game, ...names: string[]) {
  return names.map((name) => {
    if (name.endsWith("奧援")) return game._make_support_card(name);
    if (["樂捐者", "追隨者"].includes(name)) return game._starter_card(name);
    const def = game.structured_cards.find((entry) => entry.name === name)!;
    return new Card(name, def.type, { ...def.resources });
  });
}

const names = (pile: Card[]) => pile.map((card) => card.name);

function setup(
  hand: string[] = [],
  other: string[] = [],
  { third, event = "歲月靜好", red = "a" }: { third?: string[]; event?: string; red?: "a" | "b" | "c" } = {},
) {
  const seats: [string, string][] = [["a", "P1"], ["b", "P2"]];
  if (third) seats.push(["c", "P3"]);
  const factions = {
    a: red === "b" ? "liberals" : "taiwan_green", b: "liberals", c: "hong_kong", [red]: "red_army",
  };
  const game = new Game(seats, "sample_53", factions, new GameRandom(42));
  game.game_phase = "main";
  game.turn_phase = "action";
  game.pending_base_choices = {};
  game.pending_choice = null;
  game.event_modifiers = [];
  const hands = [hand, other, third ?? []];
  for (const [i, player] of game.players.entries()) {
    player.hand = cards(game, ...hands[i]);
    player.deck.draw_pile = Array.from({ length: 6 }, () => game._starter_card("樂捐者"));
    player.deck.discard_pile = [];
  }
  game.event_deck.draw_pile = [game._event_by_name("歲月靜好")!, game._event_by_name(event)!];
  game._start_event_phase();
  return game;
}

function choose(game: Game, id: string, index: number) {
  const result = game.resolve_pending_choice(id, index, null, game.pending_choice!.choice_id);
  expect(result).toMatchObject({ success: true });
  return result;
}

function reaction(game: Game, id: string, actor: string, played: string, offered: string[]) {
  const choice = game.project(id).pending_choice;
  expect(choice).toMatchObject({
    type: "reaction_choice", choice_key: "cancel_other_player_action", player_id: id,
    acting_player_id: actor, played_card_name: played, cards: offered.map((name) => ({ name })),
  });
  return choice;
}

test("Game registers effects for all ten previously missing action cards", () => {
  const { action_engine } = setup();
  for (const name of ["企業人脈", "產業滲透", "企畫遊說", "行動募資", "點燃熱情", "樹立信心", "凝聚共識", "擴大戰果", "爆料黑幕", "乘勝追擊"]) {
    expect(action_engine.cards[name]?.effect, name).toContainEqual(expect.objectContaining({ type: expect.any(String) }));
  }
});

test.each([
  { discard: ["宣傳家", "合作談判", "走漏風聲"], offered: ["宣傳家", "走漏風聲"] },
  { discard: ["走漏風聲", "合作談判"], offered: ["走漏風聲"] },
])("乘勝追擊 filters $discard by cost without shifting the chosen card", ({ discard, offered }) => {
  const game = setup(["乘勝追擊"]);
  const actor = game.current_player();
  actor.deck.discard_pile = cards(game, ...discard);
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  expect(game.pending_choice).toMatchObject({
    type: "card_choice", choice_key: "gain_from_discard", source_name: "乘勝追擊", max_cost: 3,
  });
  expect(game.project("a").pending_choice.cards).toEqual(offered);
  expect(names(actor.deck.discard_pile)).toEqual([...discard, "乘勝追擊"]);
  expect(choose(game, "a", offered.indexOf("走漏風聲")).chosen_card).toBe("走漏風聲");
  expect(names(actor.hand)).toEqual(["走漏風聲"]);
  expect(names(actor.deck.discard_pile)).toEqual([...discard.filter((name) => name !== "走漏風聲"), "乘勝追擊"]);
  expect(game.pending_choice).toBeNull();
  expect(game.action_log.at(-1)).toContain("gained 走漏風聲 from discard via 乘勝追擊");
});

test("紅軍 can recruit from the remaining deck on consecutive 網羅人才 plays", () => {
  const game = setup(["網羅人才", "網羅人才"]);
  const actor = game.current_player();
  actor.deck.draw_pile = cards(game, "領導", "戰略");
  actor.deck.discard_pile = cards(game, "謀劃");
  for (const offered of [["領導", "戰略", "謀劃"], ["戰略", "謀劃", "網羅人才"]]) {
    expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
    expect(game.project("a").pending_choice.cards).toMatchObject(offered.map((name) => ({ name })));
    expect(choose(game, "a", 0)).toMatchObject({ chosen_card: offered[0], source_zone: "draw_pile" });
  }
  expect(names(actor.hand)).toEqual(["領導", "戰略"]);
});

test("上海合作組織 preserves both range and region through 情報網's branch choice", () => {
  const game = setup(["情報網"], [], { event: "上海合作組織" });
  const [actor, target] = game.players;
  // 伯力 is five steps from 亞巴坎; 共青城 is one farther. 北京 is adjacent but outside the region.
  actor.organizations = { 亞巴坎: 1, 石家莊: 1 };
  target.organizations = { 伯力: 1, 共青城: 1, 北京: 1 };
  expect(game.play_card(0, "action")).toMatchObject({ success: true });
  expect(game.pending_choice!.choice_key).toBe("choose_one");
  expect(choose(game, "a", 1).pending_choice).toBe(true);
  expect(game.project("a").pending_choice).toMatchObject({
    choice_key: "intel_network_dissolve_target", prompt: "情報網：選擇 1 個要瓦解的 5 格內敵方組織。",
    targets: [{ player_id: "b", town: "伯力" }],
  });
  choose(game, "a", 0);
  expect(target.organizations).toEqual({ 共青城: 1, 北京: 1 });
});

test.each(["派遣間諜", "內應間諜"])("%s cannot reach a distant opponent", (name) => {
  const game = setup([name]);
  const [actor, target] = game.players;
  actor.base = "北京";
  actor.organizations = { 北京: 1, 天津: 1 };
  target.organizations = { 香港城: 1 };
  const before = structuredClone(game.players);
  expect(game.play_card(0, "action", "b")).toEqual({ error: "No target organization within range" });
  expect(game.players).toEqual(before);
  expect(game.pending_choice).toBeNull();
});

test.each(["dissolve", "force_discard"])("%s without an explicit target leaves all opponents alone", (type) => {
  const game = setup([], ["追隨者"], { third: ["樂捐者"] });
  const [actor, b, c] = game.players;
  actor.organizations = { 北京: 1 };
  b.organizations = { 天津: 1 };
  c.organizations = { 石家莊: 1 };
  const before = structuredClone(game.players);
  const result = game.effect_engine.execute({ type, count: 1, range: 1 }, actor, game, { card_name: "Probe" });
  expect(result).toEqual({ no_target: true });
  expect(game.players).toEqual(before);
  expect(game.action_log.at(-1)).toContain(`Probe had no explicit ${type === "dissolve" ? type : "discard"} target`);
});

test.each([
  ["東洋奧援", "臺北", "Invalid build town"],
  ["北國奧援", "大阪", "Target organization is no longer within range"],
  ["天方奧援", "新加坡", "Target player is not within range"],
])("%s rejects a previously legal choice after its origin disappears", (name, region, error) => {
  const game = setup([name], ["追隨者"], { third: ["樂捐者"] });
  const [actor, b, c] = game.players;
  actor.organizations = { 北京: 1, 上海: 1, [region]: 1 };
  b.organizations = name === "東洋奧援" ? {} : { 天津: 1 };
  c.organizations = { 杭州: 1 };
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true, tier: 2 });
  const choice = game.project("a").pending_choice;
  const index = name === "東洋奧援"
    ? choice.towns.findIndex((t: { town: string }) => t.town === "天津")
    : choice.targets.findIndex((t: { player_id: string }) => t.player_id === "b");
  expect(index).toBeGreaterThanOrEqual(0);
  delete actor.organizations.北京;
  const before = structuredClone(game.players);
  expect(game.resolve_pending_choice("a", index, null, choice.choice_id)).toMatchObject({ error, retryable: true });
  expect(game.players).toEqual(before);
});

test.each([
  ["紅軍奧援", "爆料黑幕", 1, 1],
  ["樂捐者", "產業滲透", 1, 0],
  ["追隨者", "爆料黑幕", 0, 1],
] as const)("%s as a resource ignores an attempted %s reaction", (name, reply, money, propaganda) => {
  const game = setup([name], [reply]);
  const [actor, other] = game.players;
  if (name === "紅軍奧援") actor.hand = [new Card(name, "support")]; // Legacy card without printed resources.
  expect(game.play_card(0, "resource", null, null, { player_id: "b", card_index: 0 })).toEqual({ success: true });
  expect(game.pending_choice).toBeNull();
  expect(actor.resources).toEqual({ money, propaganda });
  expect(actor.hand).toEqual([]);
  expect(names(actor.deck.discard_pile)).toEqual([name]);
  expect(names(other.hand)).toEqual([reply]);
  expect(other.deck.discard_pile).toEqual([]);
  expect(game.turn_log).not.toHaveProperty("canceled_money_cost_card");
  expect(game.turn_log).not.toHaveProperty("canceled_propaganda_card");
});

test("declining one action leaves all three reactions available against the next draw", () => {
  const replies = ["情報網", "爆料黑幕", "產業滲透"];
  const game = setup(["點燃熱情"], replies);
  const [actor, other] = game.players;
  actor.deck.draw_pile = cards(game, "謀劃", "領導");
  expect(game.play_card(0, "action").pending_choice).toBe(true);
  expect(reaction(game, "b", "a", "點燃熱情", replies).prompt).toBe("P1 打出 點燃熱情。是否要取消對方的行動？");
  expect(actor.hand).toEqual([]);
  expect(actor.deck.discard_pile).toEqual([]);
  expect(names(actor.deck.draw_pile)).toEqual(["謀劃", "領導"]);
  expect(choose(game, "b", 0).skipped_reaction).toBe(true);
  expect(names(actor.hand)).toEqual(["領導"]);
  expect(names(actor.deck.discard_pile)).toEqual(["點燃熱情"]);
  expect(names(other.hand)).toEqual(replies);
  expect(game.play_card(0, "action").pending_choice).toBe(true);
  reaction(game, "b", "a", "領導", replies);
  expect(choose(game, "b", 2)).toMatchObject({ reaction_card: "爆料黑幕", canceled_card: "領導" });
  expect(game.pending_choice).toBeNull();
  expect(actor.hand).toEqual([]);
  expect(names(actor.deck.draw_pile)).toEqual(["謀劃"]);
  expect(names(actor.deck.discard_pile)).toEqual(["點燃熱情", "領導"]);
  expect(names(other.hand)).not.toContain("爆料黑幕");
});

test("a pass hands the same action to the next reactor and allows a counter", () => {
  const game = setup(["點燃熱情"], ["產業滲透"], { third: ["爆料黑幕"] });
  const [actor, b, c] = game.players;
  game.play_card(0, "action");
  reaction(game, "b", "a", "點燃熱情", ["產業滲透"]);
  expect(choose(game, "b", 0)).toMatchObject({ skipped_reaction: true, next_reactor_id: "c" });
  reaction(game, "c", "a", "點燃熱情", ["爆料黑幕"]);
  expect(choose(game, "c", 1)).toMatchObject({
    reaction_card: "爆料黑幕", canceled_card: "點燃熱情", opened_counter_layer: true,
  });
  expect(c.hand).toEqual([]);
  reaction(game, "b", "c", "爆料黑幕", ["產業滲透"]);
  choose(game, "b", 0);
  expect(game.pending_choice).toBeNull();
  expect(actor.hand).toEqual([]);
  expect(names(actor.deck.discard_pile)).toEqual(["點燃熱情"]);
  expect(names(c.deck.discard_pile)).toEqual(["爆料黑幕"]);
  expect(names(b.hand)).toEqual(["產業滲透"]);
});

test.each([false, true])("the first cancel closes C's window; B can counter again only with a spare card: %s", (spare) => {
  const replies = spare ? ["情報網", "產業滲透"] : ["情報網"];
  let game = setup(["領導", "爆料黑幕"], replies, { third: ["爆料黑幕"] });
  game.current_player().deck.draw_pile = cards(game, "樂捐者", "追隨者");
  game.play_card(0, "action");
  reaction(game, "b", "a", "領導", replies);
  expect(game.pending_choice!.remaining_candidates[0].player).toBe(game.players[2]);
  expect(choose(game, "b", 1).opened_counter_layer).toBe(true);
  expect(names(game.players[1].hand)).toEqual(replies.slice(1));
  game = restore(JSON.parse(JSON.stringify(snapshot(game))));
  const [actor, b, c] = game.players;
  reaction(game, "a", "b", "情報網", ["爆料黑幕"]);
  expect(game.pending_choice!.remaining_candidates).toEqual([]);
  expect(game.project("c").pending_choice).toMatchObject({ player_id: "a", cards: [], choice_id: null });
  const counter = choose(game, "a", 1);
  if (spare) {
    expect(counter.opened_counter_layer).toBe(true);
    reaction(game, "b", "a", "爆料黑幕", ["產業滲透"]);
    expect(game.pending_choice!.remaining_candidates).toEqual([]);
    expect(choose(game, "b", 1)).toMatchObject({ reaction_card: "產業滲透", canceled_card: "爆料黑幕" });
  }
  expect(game.pending_choice).toBeNull();
  expect(game.resolve_pending_choice("c", 1)).toEqual({ error: "No pending choice" });
  expect(names(actor.hand)).toEqual(spare ? [] : ["追隨者", "樂捐者"]);
  expect(names(actor.deck.draw_pile)).toEqual(spare ? ["樂捐者", "追隨者"] : []);
  expect(names(actor.deck.discard_pile)).toEqual(["爆料黑幕", "領導"]);
  expect(names(b.deck.discard_pile)).toEqual(spare ? ["產業滲透", "情報網"] : ["情報網"]);
  expect(names(b.hand)).toEqual(spare ? ["樂捐者"] : []);
  expect(names(c.hand)).toEqual(["爆料黑幕"]);
  expect(c.deck.discard_pile).toEqual([]);
});

test.each([["爆料黑幕", "爆料黑幕"], ["產業滲透"]])("宣傳家 and then 東洋奧援 each offer %s", (...replies) => {
  const game = setup(["宣傳家", "東洋奧援"], replies);
  game.current_player().organizations = { 北京: 1, 大阪: 1 };
  game.play_card(0, "action");
  reaction(game, "b", "a", "宣傳家", replies);
  choose(game, "b", 0);
  expect(game.pending_choice!.choice_key).toBe("card_build_organization");
  choose(game, "a", 0);
  game.play_card(0, "action");
  reaction(game, "b", "a", "東洋奧援", replies);
  expect(choose(game, "b", 1).canceled).toBe(true);
});

test("an unplayable 東洋奧援 is refused before asking for 爆料黑幕", () => {
  const game = setup(["東洋奧援"], ["爆料黑幕"]);
  const actor = game.current_player();
  actor.organizations = { 北京: 1, 大阪: 1 };
  for (const town of game._towns_for_region_alias("china")) {
    if (!game._has_org_supply(actor)) break;
    if (game.can_develop_in_town(actor, town)) actor.organizations[town] = 1;
  }
  expect(game.play_card(0, "action")).toMatchObject({
    no_legal_target: true, error: "No legal target for interactive support card",
  });
  expect(game.pending_choice).toBeNull();
  expect(game.players.map((p) => names(p.hand))).toEqual([["東洋奧援"], ["爆料黑幕"]]);
});

test("爆料黑幕 cancels 紅軍奧援 before either drawing or passing it", () => {
  const game = setup(["紅軍奧援"], ["爆料黑幕"]);
  const [red, other] = game.players;
  const deck = [...red.deck.draw_pile];
  game.play_card(0, "action");
  reaction(game, "b", "a", "紅軍奧援", ["爆料黑幕"]);
  expect(choose(game, "b", 1).canceled).toBe(true);
  expect(game.pending_choice).toBeNull();
  expect(red.hand).toEqual([]);
  expect(red.deck.draw_pile).toEqual(deck);
  expect(names(red.deck.discard_pile)).toEqual(["紅軍奧援"]);
  expect(names(other.hand)).not.toContain("爆料黑幕");
  expect(names(other.deck.discard_pile)).toEqual(["爆料黑幕"]);
});

test.each([false, true])("重大災難 credits the reactor even if countered: %s", (counter) => {
  const game = setup(counter ? ["乘勝追擊", "爆料黑幕"] : ["乘勝追擊"], ["爆料黑幕"], {
    third: ["爆料黑幕"], red: "c", event: "重大災難",
  });
  game.play_card(0, "action");
  const result = choose(game, "b", 1);
  expect(game.event_progress.player_progress).toMatchObject({ a: { met: false }, b: { met: true } });
  if (counter) {
    expect(result.opened_counter_layer).toBe(true);
    reaction(game, "a", "b", "爆料黑幕", ["爆料黑幕"]);
    expect(game.pending_choice!.remaining_candidates).toEqual([]);
    choose(game, "a", 1);
  }
  expect(game.pending_choice).toBeNull();
  expect(names(game.players[2].hand)).toEqual(["爆料黑幕"]);
  expect(game.event_progress.player_progress.b.met).toBe(true);
});

test.each([
  ["統戰部", "產業滲透", "Red Army faction action limit reached this turn"],
  ["政工部", "爆料黑幕", "政工部 already used on this player this turn"],
  ["國安部", "情報網", "no_dissolve_target"],
])("cancelling %s with %s consumes the allowance and blocks retry", (name, reply, reason) => {
  const targeted = name !== "統戰部";
  const game = setup([], [reply], { third: targeted ? [] : undefined });
  const [red, other, third] = game.players;
  red.organizations = { 北京: 1 };
  other.base = "臺北";
  other.organizations = { 石家莊: 1 };
  if (third) third.organizations = {};
  if (name === "國安部") {
    game.ai_red_army_player_id = red.id;
    expect(game.project("a").red_army_state_security_targets).toEqual([{ player_id: "b", town: "石家莊" }]);
  }
  const activate = () => game._activated_faction_action(red, name, targeted ? { target_player_id: "b" } : {});
  expect(activate().pending_choice).toBe(true);
  reaction(game, "b", "a", name, [reply]);
  expect(choose(game, "b", 1).canceled).toBe(true);
  expect(game.turn_log.red_army_action_count).toBe(1);
  if (targeted) expect(game.turn_log.red_army_targeted_actions[`${name}:b`]).toBe(true);
  if (name === "國安部") {
    expect(game.project("a").red_army_state_security_targets).toEqual([]);
    expect(activate()).toMatchObject({ success: false, result: { reason } });
  } else {
    expect(activate()).toEqual({ error: reason });
  }
  expect(other.organizations).toEqual({ 石家莊: 1 });
  expect(game.pending_choice).toBeNull();
  expect(game.turn_log.red_army_action_count).toBe(1);
});

test.each([
  { id: "a", own: ["爆料黑幕"], other: [] },
  { id: "b", own: [], other: ["高效行動"] },
])("an inline reaction from $id without a valid opposing card does nothing", ({ id, own, other }) => {
  const game = setup(["點燃熱情", ...own], other);
  expect(game.play_card(0, "action", null, null, { player_id: id, card_index: 0 }).success).toBe(true);
  expect(game.players.map((p) => names(p.hand))).toEqual([[...own, "樂捐者"], other]);
  expect(game.players[1].deck.discard_pile).toEqual([]);
});

test("an empty hand cannot counter an inline 爆料黑幕 with the reactor's spare copy", () => {
  const game = setup(["點燃熱情"], ["爆料黑幕", "爆料黑幕"]);
  const reaction = { player_id: "b", card_index: 0, reaction: { player_id: "a", card_index: 0 } };
  expect(game.play_card(0, "action", null, null, reaction).success).toBe(true);
  expect(game.players.map((p) => names(p.hand))).toEqual([[], ["爆料黑幕", "樂捐者"]]);
  expect(game.players.map((p) => names(p.deck.discard_pile))).toEqual([["點燃熱情"], ["爆料黑幕"]]);
});

test("skipping a reaction to 領導 reshuffles the old discard before discarding 領導 and permits handoff", () => {
  const game = setup(["領導"], ["爆料黑幕"]);
  const actor = game.current_player();
  actor.deck.draw_pile = [];
  actor.deck.discard_pile = cards(game, "追隨者");
  game.play_card(0, "action");
  expect(reaction(game, "b", "a", "領導", ["爆料黑幕"]).player_name).toBe("P2");
  expect(game.action_log.at(-1)).toContain("played 領導; waiting up to 10 seconds for P2 to choose cancel reaction");
  expect(actor.hand).toEqual([]);
  expect(choose(game, "b", 0).skipped_reaction).toBe(true);
  expect(game.pending_choice).toBeNull();
  expect(names(actor.hand)).toEqual(["追隨者"]);
  expect(names(actor.deck.discard_pile)).toEqual(["領導"]);
  expect(game.advance_turn_phase().success).toBe(true);
  expect(game.turn_phase).toBe("action");
  expect(game.current_player().id).toBe("b");
});

test.each([["點燃熱情", "產業滲透"], ["領導", "爆料黑幕"]])("%s can be canceled by a fresh %s this turn and next", (play, reply) => {
  const game = setup([play, play], [reply]);
  const [actor, other] = game.players;
  actor.deck.draw_pile.push(...cards(game, play));
  other.deck.draw_pile.push(...cards(game, reply, "樂捐者", reply));
  function cancel() {
    const spent = other.hand.find((card) => card.name === reply);
    expect(game.turn_log).not.toHaveProperty("reaction_prompted_player_ids");
    expect(game.play_card(0, "action").pending_choice).toBe(true);
    reaction(game, "b", "a", play, [reply]);
    expect(choose(game, "b", 1).reaction_card).toBe(reply);
    expect(other.deck.discard_pile.at(-1)).toBe(spent);
    expect(other.hand).not.toContain(spent);
  }
  cancel();
  cancel(); // The first cancellation drew a fresh copy.
  expect(names(other.hand)).not.toContain(reply);
  for (const id of ["b", "a"]) {
    expect(game.advance_turn_phase().success).toBe(true);
    expect(game.current_player().id).toBe(id);
  }
  cancel();
  expect(names(other.hand)).not.toContain(reply);
});

test.each(["twice", "end turn", "no purchases"])("行動預告 topdeck rights: %s", (mode) => {
  const manual = mode === "twice";
  const game = setup(manual ? ["行動預告", "行動預告"] : ["行動預告"]);
  const actor = game.current_player();
  for (const count of manual ? [1, 2] : [1]) {
    expect(game.play_card(0, "action").success).toBe(true);
    expect(actor.resources.propaganda).toBe(count);
    expect(game.turn_log.pending_topdeck_uses).toBe(count);
  }
  if (mode === "no purchases") {
    expect(game.advance_turn_phase()).toEqual({ success: true });
    expect(game.action_log.some((line) => line.includes("沒有可頂的牌，作廢"))).toBe(true);
  } else {
    actor.resources = { money: 5, propaganda: 5 };
    const purchases = ["宣傳家", "資助者"];
    const market = names(game.purchase_area);
    expect(game.buy_cards(purchases.map((name) => market.indexOf(name))).success).toBe(true);
    const result = manual ? game.use_pending_topdeck_right() : game.advance_turn_phase();
    expect(result).toMatchObject({ pending_choice: true });
    expect(game.project("a").pending_choice).toMatchObject({ choice_key: "topdeck_purchased_choice", cards: purchases });
    expect(actor.hand).toEqual([]);
    choose(game, "a", 0);
    if (manual) {
      expect(game.turn_log.pending_topdeck_uses).toBe(1);
      expect(actor.deck.draw_pile.at(-1)?.name).toBe("宣傳家");
      expect(game.use_pending_topdeck_right()).toEqual({ success: true });
      expect(game.turn_log.pending_topdeck_uses).toBe(0);
      expect(names(actor.deck.draw_pile.slice(-2))).toEqual(purchases);
      return;
    }
    expect(names(actor.hand)).toContain("宣傳家");
    expect(names(actor.deck.discard_pile)).toContain("資助者");
  }
  expect(game.pending_choice).toBeNull();
  expect(game.turn_phase).toBe("action");
  expect(game.current_player().id).toBe("b");
});

test("立場試探 treats a starter 樂捐者 as even despite its printed money", () => {
  const game = setup(["追隨者"], [], { red: "b" });
  const actor = game.current_player();
  expect(game._activated_faction_action(actor, "立場試探").success).toBe(true);
  expect(names(actor.hand)).toEqual(["追隨者"]);
  expect(names(actor.deck.discard_pile)).toEqual(["樂捐者"]);
  expect(game.action_log.at(-1)).toBe("[Turn 1] P1 triggered 立場試探 and discarded 樂捐者");
});

test.each([
  ["樹立信心", "c", null, ["a"]], ["樹立信心", "a", null, []],
  ["合作談判", "c", "b", ["a", "b"]], ["合作談判", "a", "c", ["c"]],
] as const)("北京政爭 credits only non-Red drawers of %s (Red: %s)", (name, red, target, credited) => {
  const game = setup([name], [], { third: [], red, event: "北京政爭" });
  const [actor, b, c] = game.players;
  b.deck.draw_pile = cards(game, "追隨者");
  c.deck.draw_pile = cards(game, "領導");
  expect(game.play_card(0, "action", target).success).toBe(true);
  expect(names(actor.hand)).toEqual(["樂捐者"]);
  expect(names(b.hand)).toEqual(target === "b" ? ["追隨者"] : []);
  expect(names(c.hand)).toEqual(target === "c" ? ["領導"] : []);
  expect(actor.resources.propaganda).toBe(target ? 2 : 0);
  for (const player of game.players.filter((p) => p.id !== red)) {
    expect(game.event_progress.player_progress[player.id].met).toBe(credited.some((id) => id === player.id));
  }
  expect(game.event_progress).toMatchObject({ count: credited.length, succeeded: credited.length === 2 });
});
