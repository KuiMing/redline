import { expect, test, vi } from "vitest";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function card(game: Game, name: string) {
  if (name.endsWith("奧援")) return game._make_support_card(name);
  if (name === "追隨者") return game._starter_card(name);
  const def = game.structured_cards.find((entry) => entry.name === name)!;
  return new Card(name, def.type, { ...def.resources });
}

const orgs = (towns: string[]) => Object.fromEntries(towns.map((town) => [town, 1]));
const names = (cards: Card[]) => cards.map((c) => c.name);

function start(
  hand: string[],
  { faction = "liberals", own = ["北京", "上海"], enemy = ["天津", "杭州"], third = "" } = {},
) {
  const seats: [string, string][] = [
    ["a", "Actor"],
    ["r", "Red"],
  ];
  if (third) seats.push(["b", "Other"]);
  const game = new Game(seats, "sample_53", { a: faction, r: "red_army", b: third }, new GameRandom(42));
  game.game_phase = "main";
  game.turn_phase = "action";
  game.pending_base_choices = {};
  game.pending_choice = null;
  game.current_event = game._event_by_name("香港抗暴之戰");
  game.event_progress = game._new_event_progress(game.current_event);
  game.event_notification = game._event_display_payload();
  game.event_modifiers = [];
  for (const player of game.players) {
    player.hand = [];
    player.deck.discard_pile = [];
  }
  const [actor, red] = game.players;
  actor.base = own[0];
  actor.organizations = orgs(own);
  actor.hand = hand.map((name) => card(game, name));
  actor.deck.draw_pile = Array.from({ length: 6 }, () => game._starter_card("樂捐者"));
  red.base = "西安";
  red.organizations = orgs(enemy);
  return game;
}

function reload(game: Game) {
  const copy = restore(JSON.parse(JSON.stringify(snapshot(game))));
  expect(copy.pending_choice?.choice_id).toBe(game.pending_choice?.choice_id);
  return copy;
}

function play(game: Game) {
  const result = apply(game, "a", { action: "play_card", mode: "action", index: 0 });
  expect(result).toMatchObject({ pending_choice: true });
  return result;
}

function choose(game: Game, index = 0, id = "a") {
  const result = apply(game, id, { action: "resolve_choice", index, choice_id: game.pending_choice!.choice_id });
  expect(result).toMatchObject({ success: true });
  return result;
}

function towns(game: Game, field: "towns" | "targets" = "targets"): string[] {
  return game.project("a").pending_choice[field].map((entry: { town: string }) => entry.town);
}

function target(game: Game, town: string, field: "towns" | "targets" = "targets") {
  const index = towns(game, field).indexOf(town);
  expect(index, town).toBeGreaterThanOrEqual(0);
  return choose(game, index);
}

function cancel(game: Game) {
  const choice = game.project("a").pending_choice;
  expect(choice.cancellable).toBe(true);
  expect(apply(game, "a", { action: "cancel_choice", choice_id: choice.choice_id })).toMatchObject({
    success: true,
    cancelled: true,
  });
}

function expectIdle(game: Game) {
  expect(game.pending_choice).toBeNull();
  expect(game._deferred_build_choice).toBeNull();
  expect(game._queued_card_build_choices).toEqual([]);
}

function rollbackState(game: Game) {
  return structuredClone({
    players: game.players,
    turn: game.turn_log,
    progress: game.event_progress,
    supply: game.static_purchase_supply,
    market: game.purchase_area,
    deck: game.purchase_deck,
    phase: game.turn_phase,
    current: game.current_player_index,
  });
}

function expectMoney(game: Game, count: number, drawn: boolean) {
  expect(game.turn_log).toMatchObject({
    _money_cost_card_refs: count,
    _propaganda_cost_card_refs: count,
    played_money_card: count > 0,
    played_propaganda_card: count > 0,
  });
  expect(game.event_progress.player_progress.a.count).toBe(count);
  expect(game.event_progress.succeeded).toBe(count >= game.current_event.trigger.count);
  if (count) expect(game.event_progress).toMatchObject({ last_actor_id: "a", last_actor_name: "Actor" });
  expect(!!game.turn_log.faction_first_money_triggered).toBe(drawn);
  expect(game.action_log.filter((line) => line.includes("triggered 商貿組織"))).toHaveLength(Number(drawn));
  expect(game.players[0].deck.draw_pile).toHaveLength(6 - Number(drawn));
}

test.each([
  ["北國奧援", "cancel", "cancel"],
  ["北國奧援", "cancel", "confirm"],
  ["北國奧援", "confirm", "cancel"],
  ["北國奧援", "confirm", "confirm"],
  ["情報網", "cancel", "cancel"],
  ["派遣間諜", "confirm", "confirm"],
])("內應間諜 then %s: %s first, %s second after the preliminary choice", (second, firstAction, secondAction) => {
  let game = start(["內應間諜", second], { faction: "federalists" });
  // As in the original regression, both plays count but neither completes this three-card mission.
  game.current_event.trigger = { type: "play_card_with_money", count: 3 };
  game.event_progress = game._new_event_progress(game.current_event);
  game.event_notification = game._event_display_payload();
  if (second === "北國奧援") game.players[0].hand[1] = game._make_support_card(second, 1);
  const before = rollbackState(game);
  const { hand, deck } = before.players[0];
  play(game);
  const head = game.pending_choice!.choice_id;
  const firstToken = game.event_progress.last_actor_token;
  expectMoney(game, 1, false);
  play(game);
  const secondToken = game.event_progress.last_actor_token;
  expect(secondToken).not.toBe(firstToken);
  expect(game._deferred_build_choice.choice_id).toBe(head);
  expect(game.pending_choice).toMatchObject(
    second === "情報網" ? { choice_key: "choose_one" } : { step: "sacrifice_town" },
  );
  expectMoney(game, 2, false);
  game = reload(game);
  choose(game, second === "情報網" ? 1 : 0);
  expect(game.pending_choice).toMatchObject({ choice_id: head, source_name: "內應間諜" });
  expect(game._deferred_build_choice).toBeNull();
  expect(game._queued_card_build_choices).toMatchObject([{ source_name: second, cancellable: true }]);
  expect(game.players[0].hand).toEqual([]);
  expectMoney(game, 2, false);

  game = reload(game);
  const first = firstAction === "confirm";
  const last = secondAction === "confirm";
  if (first) target(game, "天津");
  else cancel(game);
  expect(game.pending_choice).toMatchObject({ source_name: second, cancellable: true });
  expect(game.players[0].organizations).toEqual({ 北京: 1, 上海: 1 });
  expect(game.event_progress.last_actor_token).toBe(secondToken);
  expectMoney(game, first ? 2 : 1, first);

  game = reload(game);
  if (last) target(game, "杭州");
  else cancel(game);
  expectIdle(game);
  expectMoney(game, Number(first) + Number(last), first || last);
  const [actor, red] = game.players;
  expect(red.organizations).toEqual({ ...(!first && { 天津: 1 }), ...(!last && { 杭州: 1 }) });
  expect(actor.organizations).toEqual(last ? { 北京: 1 } : { 北京: 1, 上海: 1 });
  const committed = [first, last];
  expect(actor.deck.discard_pile).toEqual(hand.filter((_, i) => committed[i]));
  expect(game.turn_log.played_nonstarter_names).toEqual(names(actor.deck.discard_pile));
  if (first || last) {
    expect(game.event_progress.last_actor_token).toBe(last ? secondToken : firstToken);
    expect(actor.hand).toEqual([...hand.filter((_, i) => !committed[i]), deck.draw_pile.at(-1)]);
  } else {
    // Both plays used slot zero. Only the order of the two restored copies may differ.
    const after = rollbackState(game);
    for (const state of [before, after]) state.players[0].hand.sort((a, b) => a.name.localeCompare(b.name));
    expect(after).toEqual(before);
  }
});

test("cancelling 北國奧援 before the sacrifice restores the original choice and its mission credit", () => {
  let game = start(["內應間諜", "北國奧援"], { faction: "federalists" });
  play(game);
  const progress = structuredClone(game.event_progress);
  const head = game.pending_choice!.choice_id;
  expect(play(game).tier).toBe(1);
  game = reload(game);
  cancel(game);
  expect(game.pending_choice!.choice_id).toBe(head);
  expect(game.event_progress).toEqual(progress);
  expect(names(game.players[0].hand)).toEqual(["北國奧援"]);
  target(game, "天津");
  expectMoney(game, 1, true);
  expectIdle(game);
});

test("double cancellation gives neither a 點燃熱情 bonus draw nor an early 展現實力 reward", () => {
  let game = start(["內應間諜", "北國奧援", "點燃熱情", "領導", "戰略"], { faction: "manchuria" });
  play(game);
  play(game);
  choose(game);
  cancel(game);
  game = reload(game);
  cancel(game);
  expect(game.turn_log.played_nonstarter_names).toEqual([]);
  for (const [i, name] of ["點燃熱情", "領導", "戰略"].entries()) {
    const index = names(game.players[0].hand).indexOf(name);
    expect(apply(game, "a", { action: "play_card", mode: "action", index }).success).toBe(true);
    if (i === 0) expect(game.players[0].deck.draw_pile).toHaveLength(5);
    expect(game.turn_log.played_nonstarter_names).toHaveLength(i + 1);
    expect(game.turn_log.combo_reward_triggered).toBe(i === 2);
    if (i < 2) expectIdle(game);
  }
  expect(game.pending_choice!.choice_key).toBe("show_strength_reward");
});

test.each([
  ["內應間諜", false], ["內應間諜", true],
  ["派遣間諜", false], ["派遣間諜", true],
  ["情報網", false], ["情報網", true],
] as const)("%s can be cancelled and replayed without a free draw (declined reaction: %s)", (name, reaction) => {
  let game = start([name], { faction: "federalists" });
  if (reaction) game.players[1].hand = [card(game, "爆料黑幕")];
  const before = rollbackState(game);
  for (const commit of [false, true]) {
    play(game);
    if (reaction) {
      expect(game.pending_choice).toMatchObject({ player_id: "r", choice_key: "cancel_other_player_action" });
      expectMoney(game, 1, false);
      game = reload(game);
      choose(game, 0, "r");
    }
    expectMoney(game, 1, false);
    if (name === "情報網") {
      expect(game.pending_choice!.choice_key).toBe("choose_one");
      choose(game, 1);
      expect(game.pending_choice!.choice_key).toBe("intel_network_dissolve_target");
    } else if (name === "派遣間諜") {
      expect(game.pending_choice!.step).toBe("sacrifice_town");
      if (commit || !reaction) choose(game);
    }
    game = reload(game);
    expectMoney(game, 1, false);
    expect(game.players[0].hand).toEqual([]);
    expect(game.players[0].organizations).toEqual({ 北京: 1, 上海: 1 });
    if (!commit) {
      cancel(game);
      expect(rollbackState(game)).toEqual(before);
    } else {
      const town = name === "派遣間諜" ? "杭州" : "天津";
      target(game, town);
      expect(game.players[1].organizations).not.toHaveProperty(town);
      expect(game.players[0].hand).toEqual([before.players[0].deck.draw_pile.at(-1)]);
      expect(game.players[0].deck.discard_pile).toEqual(before.players[0].hand);
      expectMoney(game, 1, true);
    }
    expectIdle(game);
  }
});

test("a stale sacrifice cannot remove an enemy organization", () => {
  let game = start(["派遣間諜"]);
  play(game);
  expect(choose(game).town).toBe("上海");
  delete game.players[0].organizations.上海;
  game = reload(game);
  const choice_id = game.pending_choice!.choice_id;
  expect(apply(game, "a", { action: "resolve_choice", index: 0, choice_id })).toEqual({
    error: "Sacrificed organization is no longer valid",
  });
  expect(game.players[1].organizations).toEqual({ 天津: 1, 杭州: 1 });
});

test("neither another player nor a stale ID can undo or resolve a replayed spy", () => {
  let game = start(["內應間諜"]);
  play(game);
  const choice_id = game.pending_choice!.choice_id;
  cancel(game);
  play(game);
  game = reload(game);
  const before = snapshot(game);
  expect(game.cancel_pending_choice("r", game.pending_choice!.choice_id)).toEqual({
    error: "Not your pending choice",
  });
  const stale = { error: "Stale pending choice" };
  expect(apply(game, "a", { action: "cancel_choice", choice_id })).toEqual(stale);
  expect(apply(game, "a", { action: "resolve_choice", index: 0, choice_id })).toEqual(stale);
  expect(snapshot(game)).toEqual(before);
});

test.each(["event_red_dissolve", "era_red_bonus_dissolve_target"])("%s remains mandatory", (key) => {
  let game = start(["追隨者"], { faction: "uyghur_istanbul", own: ["天津"], enemy: ["北京"] });
  const [actor, red] = game.players;
  actor.base = "烏魯木齊";
  red.base = "北京";
  game.current_player_index = 1;
  if (key === "event_red_dissolve") {
    game._apply_event_effect_red_dissolve({ scope: "牆內" }, actor);
  } else {
    game.era_engine.activate_era("uyghur");
    red.hand = [card(game, "武裝者")];
    const result = apply(game, "r", { action: "play_card", mode: "action", index: 0, target_player_id: "a" });
    expect(result.pending_choice).toBe(true);
    choose(game);
  }
  game = reload(game);
  const choice = game.project("r").pending_choice;
  expect(choice).toMatchObject({ choice_key: key, cancellable: false });
  const before = snapshot(game);
  expect(apply(game, "r", { action: "cancel_choice", choice_id: choice.choice_id })).toEqual({
    error: "This choice cannot be cancelled",
  });
  expect(snapshot(game)).toEqual(before);
  choose(game, 0, "r");
  expect(game.players[0].organizations).toEqual({});
});

test.each([
  ["內應間諜", "臺北", "新北", "桃園"],
  ["情報網", "亞巴坎", "伯力", "海蘭泡"],
])("two copies of %s resolve FIFO and refresh only within their scoped range", (name, origin, first, last) => {
  const scoped = name === "情報網";
  const excluded = scoped ? "黑河" : "北京";
  let game = start([name, name], { own: [origin], enemy: [first, last, excluded] });
  if (scoped) {
    game.event_modifiers = [
      { type: "scoped_card_range", card_types: ["spy"], range: 5, target_region: "outer_manchuria" },
    ];
  }
  for (const remaining of [1, 0]) {
    play(game);
    if (scoped) {
      expect(game.pending_choice!.choice_key).toBe("choose_one");
      choose(game, 1);
    }
    expect(game.project("a").pending_choice.queueable_card_names).toEqual(remaining ? [name] : []);
  }
  game = reload(game);
  expect(game.pending_choice!.rollback_card).toBe(game.players[0].deck.discard_pile[0]);
  expect(towns(game).sort()).toEqual([first, last].sort());
  expect(target(game, first).pending_choice).toBe(true);
  expect(game.pending_choice!.rollback_card).toBe(game.players[0].deck.discard_pile[1]);
  expect(towns(game)).toEqual([last]);
  target(game, last);
  expect(game.players[1].organizations).toEqual({ [excluded]: 1 });
  expectIdle(game);
});

test.each(["cancel", "confirm"])("情報網 recipients: %s resumes the original spy without a map entry", (action) => {
  let game = start(["內應間諜", "情報網"]);
  const supply = game.static_purchase_supply.內鬥;
  play(game);
  const head = game.pending_choice!.choice_id;
  play(game);
  choose(game, 0);
  expect(game.pending_choice!.choice_key).toBe("intel_network_internal_conflict_targets");
  expect(game._deferred_build_choice.choice_id).toBe(head);
  game = reload(game);
  if (action === "cancel") cancel(game);
  else {
    const choice_id = game.pending_choice!.choice_id;
    const result = apply(game, "a", { action: "resolve_choice", choice_id, target_player_ids: ["r"] });
    expect(result.pending_choice).toBe(true);
  }
  expect(game.pending_choice!.choice_id).toBe(head);
  expect(game._deferred_build_choice).toBeNull();
  expect(game._queued_card_build_choices).toEqual([]);
  expect(names(game.players[0].hand)).toEqual(action === "cancel" ? ["情報網"] : []);
  expect(names(game.players[1].deck.discard_pile)).toEqual(action === "cancel" ? [] : ["內鬥"]);
  expect(game.static_purchase_supply.內鬥).toBe(supply - Number(action === "confirm"));
  target(game, "天津");
  expectIdle(game);
});

test("a delayed choice from a previous turn cannot block the new player", () => {
  let game = start(["內應間諜", "北國奧援"]);
  play(game);
  play(game);
  expect(game._deferred_build_choice.player_id).toBe("a");
  game.pending_choice = null;
  game.current_player_index = 1;
  game = reload(game);
  expect(game._resume_card_build_queue_if_idle(game.current_player())).toBeNull();
  expectIdle(game);
});

test.each([
  ["北國奧援", "東京", 2],
  ["臺灣奧援", "東京", 2],
  ["臺灣奧援", "臺北", 3],
] as const)("%s with %s (tier %i) rolls back before a replay commits the whole effect", (name, town, tier) => {
  let game = start([name], { own: ["北京", town], enemy: ["天津"] });
  const before = rollbackState(game);
  expect(play(game).tier).toBe(tier);
  game = reload(game);
  cancel(game);
  expectIdle(game);
  expect(rollbackState(game)).toEqual(before);
  play(game);
  const result = target(game, "天津");
  expect(game.players[1].organizations).toEqual({});
  expect(game.players[0].organizations.天津 ?? 0).toBe(tier === 3 ? 1 : 0);
  if (tier === 3) expect(result.built).toBe(true);
  expectIdle(game);
});

test("queued 臺灣奧援 III replaces only the organization left by the spy", () => {
  let game = start(["內應間諜", "臺灣奧援"], { own: ["北京", "上海", "臺北"] });
  play(game);
  expect(game.project("a").pending_choice.queueable_card_names).toEqual(["臺灣奧援"]);
  expect(play(game)).toMatchObject({
    tier: 3, queued_map_choice: true, effect_type: "interactive_dissolve_and_build",
  });
  game = reload(game);
  expect(game.pending_choice!.source_name).toBe("內應間諜");
  target(game, "杭州");
  expect(towns(game)).toEqual(["天津"]);
  expect(target(game, "天津").built).toBe(true);
  expect(game.players[0].organizations).toEqual({ 北京: 1, 上海: 1, 臺北: 1, 天津: 1 });
  expect(game.players[1].organizations).toEqual({});
  expectIdle(game);
});

test("losing the last queued support target still settles both cards' deferred triggers once", () => {
  let game = start(["內應間諜", "北國奧援"], { own: ["北京", "東京"], enemy: ["天津"] });
  play(game);
  expect(play(game)).toMatchObject({ tier: 2, queued_map_choice: true });
  game = reload(game);
  const triggers = vi.spyOn(game, "_apply_card_play_faction_abilities");
  target(game, "天津");
  expect(triggers.mock.calls.map((args) => args[3]?.name)).toEqual(["內應間諜", "北國奧援"]);
  expect(game.players[1].organizations).toEqual({});
  expectIdle(game);
});

const north = { own: ["北京", "莫斯科"], enemy: ["天津", "石家莊"] };

test("北國奧援 III can cancel a partial pick, reverse the order and commit both together", () => {
  let game = start(["北國奧援"], north);
  const before = rollbackState(game);
  for (const [first, last] of [["天津", "石家莊"], ["石家莊", "天津"]]) {
    expect(play(game).tier).toBe(3);
    expect(target(game, first)).toMatchObject({ pending_choice: true, selected_count: 1, total_count: 2 });
    game = reload(game);
    expect(towns(game)).toEqual([last]);
    expect(game.players[1].organizations).toEqual(before.players[1].organizations);
    if (first === "天津") {
      cancel(game);
      expect(rollbackState(game)).toEqual(before);
    } else {
      expect(target(game, last).target_count).toBe(2);
      expect(game.players[1].organizations).toEqual({});
    }
    expectIdle(game);
  }
});

test.each(["天津", "石家莊"])("北國奧援 III: stale %s with no replacement commits only the live pick", (stale) => {
  let game = start(["北國奧援"], north);
  play(game);
  target(game, "天津");
  delete game.players[1].organizations[stale];
  game = reload(game);
  expect(choose(game)).toMatchObject({ target_count: 1, dissolved: [{ town: stale === "天津" ? "石家莊" : "天津" }] });
  expect(game.players[1].organizations).toEqual({});
  expectIdle(game);
});

test("北國奧援 III reopens only the stale slot when a replacement exists", () => {
  let game = start(["北國奧援"], north);
  game.players[1].organizations.承德 = 1;
  play(game);
  target(game, "天津");
  delete game.players[1].organizations.天津;
  expect(target(game, "石家莊")).toMatchObject({ retryable: true, selected_count: 1, remaining_count: 1 });
  game = reload(game);
  expect(game.players[1].organizations).toEqual({ 石家莊: 1, 承德: 1 });
  expect(towns(game)).toEqual(["承德"]);
  expect(target(game, "承德").target_count).toBe(2);
  expect(game.players[1].organizations).toEqual({});
  expectIdle(game);
});

test.each([1, 2])("盟旗學校: %i spare card(s) reserve exactly that many protected picks", (spare) => {
  const enemy = spare === 1 ? ["天津"] : [];
  let game = start(["北國奧援", ...Array<string>(spare).fill("追隨者")], { own: north.own, enemy, third: "mongol" });
  const mongol = game.players[2];
  mongol.base = "太原";
  mongol.organizations = orgs(spare === 1 ? ["承德", "石家莊"] : ["承德", "石家莊", "天津"]);
  play(game);
  const offered = towns(game);
  expect(offered).toHaveLength(2);
  expect(offered.filter((town) => town in mongol.organizations)).toHaveLength(spare);
  const first = offered.find((town) => town in mongol.organizations)!;
  expect(target(game, first).selected_count).toBe(1);
  game = reload(game);
  expect(towns(game)).toEqual(offered.filter((town) => town !== first));
  expect(game.players[0].hand).toHaveLength(spare);
  expect(choose(game).target_count).toBe(2);
  expect(game.players[0].hand).toEqual([]);
  expect(game.players[2].total_organizations()).toBe(1);
  expect(game.players[1].organizations).toEqual({});
  expectIdle(game);
});

test("a card cannot pay for its own 盟旗學校 target or orphan an earlier affordable spy", () => {
  let game = start(["內應間諜"], { own: ["北京", "東京"], enemy: [], third: "mongol" });
  game.players[2].base = "太原";
  game.players[2].organizations = { 天津: 1 };
  const action = { action: "play_card", mode: "action", index: 0 } as const;
  const before = snapshot(game);
  expect(apply(game, "a", action)).toEqual({ error: "No target organization within range" });
  expect(snapshot(game)).toEqual(before);
  game.players[0].hand.push(card(game, "北國奧援"));
  play(game);
  game = reload(game);
  const pending = snapshot(game);
  expect(game.project("a").pending_choice.queueable_card_names).toEqual([]);
  expect(apply(game, "a", action).error).toBeTruthy();
  expect(snapshot(game)).toEqual(pending);
  target(game, "天津");
  expect(game.players[2].organizations).toEqual({});
  expect(names(game.players[0].deck.discard_pile)).toEqual(["內應間諜", "北國奧援"]);
  expectIdle(game);
});

test.each([
  ["宣傳家", 1, ["廣州"]],
  ["思想家", 3, ["北京"]],
  ["組織經驗丙", 0, ["廣州"]],
  ["組織經驗乙", 0, ["廣州", "長沙"]],
  ["組織經驗甲", 0, ["北京"]],
  ["東洋奧援", 0, ["北京"]],
] as const)("組織經驗丙 → %s: project counts and recalculate each card's range", (name, moves, later) => {
  const own = name === "東洋奧援" ? ["香港城", "東京"] : ["香港城"];
  let game = start(["組織經驗丙", name], { own, enemy: ["赤柱"] });
  game.players[1].hand = [card(game, "組織經驗乙")];
  play(game);
  expect(game.project("a").pending_choice).toMatchObject({ remaining_builds: 1, queueable_card_names: [name] });
  expect(game.project("r").pending_choice.queueable_card_names).toEqual([]);
  expect(towns(game, "towns")).not.toContain(later[0]);
  const queued = play(game);
  if (name === "東洋奧援") expect(queued.tier).toBe(3);
  const builds = ["澳門", ...later];
  for (const [i, town] of builds.entries()) {
    game = reload(game);
    const remaining = builds.length - i;
    expect(game.project("a").pending_choice).toMatchObject({
      source_name: i === 0 ? "組織經驗丙" : name, remaining_builds: remaining, queueable_card_names: [],
    });
    const offered = towns(game, "towns");
    if (i) expect(offered).not.toContain(builds[i - 1]);
    expect(game.players[0].moves_left).toBe(0);
    const result = choose(game, offered.indexOf(town));
    expect(result.town).toBe(town);
    if (i === 0 || name !== "東洋奧援") expect(result.remaining_builds).toBe(remaining - 1);
  }
  expect(game.players[0].organizations).toEqual(orgs([...own, ...builds]));
  expect(game.players[0].moves_left).toBe(moves);
  if (name === "組織經驗乙") expect(names(game.players[0].deck.discard_pile)).toEqual(["組織經驗丙", name]);
  expectIdle(game);
});

test("with one piece left, the first build ends the queue and reports both unfulfilled builds", () => {
  let game = start(["組織經驗丙", "組織經驗乙"], { own: ["香港城"], enemy: [] });
  const actor = game.players[0];
  const limit = game._org_supply_limit(actor);
  const extra = game._card_build_town_choices(actor, { range: "ignore_distance" })
    .map(({ town }) => town)
    .filter((town) => town !== "澳門")
    .slice(0, limit - 2);
  Object.assign(actor.organizations, orgs(extra));
  play(game);
  play(game);
  game = reload(game);
  expect(game.project("a").pending_choice.remaining_builds).toBe(3);
  expect(target(game, "澳門", "towns")).toMatchObject({
    no_more_valid_towns: true, remaining_builds_unresolved: 2, remaining_builds: 0,
  });
  expect(game.players[0].total_organizations()).toBe(limit);
  expectIdle(game);
});

test("declining 組織經驗甲's repeat prompt resumes the next queued build once", () => {
  let game = start(["組織經驗甲", "組織經驗丙", "資本家"], { own: ["香港城"] });
  play(game);
  play(game);
  target(game, "澳門", "towns");
  expect(game.pending_choice!.choice_key).toBe("org_exp_repeat_prompt");
  game = reload(game);
  choose(game, 0);
  expect(game.project("a").pending_choice).toMatchObject({ source_name: "組織經驗丙", remaining_builds: 1 });
  expect(choose(game).remaining_builds).toBe(0);
  expect(names(game.players[0].hand)).toEqual(["資本家"]);
  expectIdle(game);
});

test.each(["東洋奧援", "臺灣奧援", "追隨者", "組織經驗丙"])("rejecting %s leaves the original build intact", (name) => {
  const blocked = name === "組織經驗丙";
  let game = start([blocked ? "組織經驗甲" : "組織經驗丙", name], { own: ["香港城"], enemy: blocked ? ["澳門"] : [] });
  play(game);
  game = reload(game);
  if (!blocked) expect(game.project("a").pending_choice.queueable_card_names).toEqual([]);
  const before = snapshot(game);
  const mode = name === "追隨者" ? "resource" : "action";
  const result = apply(game, "a", { action: "play_card", mode, index: 0 });
  expect(result.error).toBe(blocked ? "目前沒有城鎮可以建立組織。" : "Please resolve the pending choice first");
  expect(snapshot(game)).toEqual(before);
});

test.each([
  ["組織經驗丙", 0], ["組織經驗丙", 1],
  ["北國奧援", 0], ["北國奧援", 1],
  ["內應間諜", 1],
] as const)("爆料黑幕 against %s (reaction index %i) restores only the surviving map choices", (name, react) => {
  const queued = name !== "內應間諜";
  const hand = queued ? ["組織經驗丙", name] : [name];
  let game = start(hand, { own: ["香港城", "東京"], enemy: ["赤柱"] });
  if (queued) play(game);
  const head = game.pending_choice?.choice_id;
  game.players[1].hand = [card(game, "爆料黑幕")];
  play(game);
  game = reload(game);
  expect(game.project("r").pending_choice).toMatchObject({
    choice_key: "cancel_other_player_action", cancellable: false,
  });
  choose(game, react, "r");
  expect(names(game.players[1].deck.discard_pile)).toEqual(react ? ["爆料黑幕"] : []);
  expect(names(game.players[0].deck.discard_pile)).toEqual(hand);
  expect(game.players[0].hand).toEqual([]);
  if (queued) {
    expect(game.project("a").pending_choice).toMatchObject({
      choice_id: head, source_name: "組織經驗丙", remaining_builds: !react && name === "組織經驗丙" ? 2 : 1,
    });
    expect(game._queued_card_build_choices).toHaveLength(react ? 0 : 1);
    expect(game.pending_choice!.context).not.toHaveProperty("post_play_faction_triggers");
    game = reload(game);
    target(game, "澳門", "towns");
  }
  if (!react) {
    expect(game.pending_choice!.source_name).toBe(name);
    if (name === "北國奧援") {
      expect(game.pending_choice).toMatchObject({
        cancellable: true, context: { tier: 2, post_play_faction_triggers: { player_id: "a" } },
      });
      target(game, "赤柱");
    } else choose(game);
  }
  expect(game.players[1].organizations).toEqual(!react && name === "北國奧援" ? {} : { 赤柱: 1 });
  expectIdle(game);
});

test("queued 北國奧援 still reaches 北京 from a shared 天津 after the actor builds in Taiwan", () => {
  let game = start(["組織經驗丙", "北國奧援"], {
    faction: "taiwan_green", own: ["臺北", "東京"], enemy: ["北京"], third: "gender_revolution",
  });
  game.players[2].base = "天津";
  game.players[2].organizations = { 天津: 1 };
  play(game);
  expect(game.project("a").pending_choice.queueable_card_names).toEqual(["北國奧援"]);
  expect(play(game)).toMatchObject({ tier: 2, queued_map_choice: true });
  game = reload(game);
  target(game, "新北", "towns");
  expect(game.project("a").pending_choice.targets).toMatchObject([{ player_id: "r", town: "北京" }]);
  target(game, "北京");
  expect(game.players[1].organizations).toEqual({});
  expect(game.players[2].organizations).toEqual({ 天津: 1 });
  expectIdle(game);
});
