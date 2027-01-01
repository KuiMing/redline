import { expect, test, vi } from "vitest";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

const NO_TARGET = { error: "目前沒有可瓦解的對手組織。" };

function deal(count = 4) {
  const ids = ["p1", "p2", "p3", "p4"].slice(0, count);
  const game = new Game(ids.map(id => [id, id.toUpperCase()]), "sample_53",
    Object.fromEntries(ids.map(id => [id, "liberals"])), new GameRandom(57));
  game.game_phase = "main";
  game.pending_base_choices = {};
  for (const player of game.players) player.hand = [];
  game.players[0].hand = [new Card("情報網", "spy", { money: 1, propaganda: 1 })];
  return game;
}

test("29: own-turn 情報網 rejects the removed third option without placing 內鬥", () => {
  const game = deal(2);
  const [actor, opponent] = game.players;
  actor.faction_id = "red_army";
  opponent.hand = [new Card("EnemyCard", "command")];

  expect(game.play_card(0, "action", opponent.id)).toMatchObject({ success: true, pending_choice: true });
  expect(game.pending_choice).toMatchObject({ type: "option_choice", choice_key: "choose_one", player_id: actor.id });
  expect(game.pending_choice!.options).toHaveLength(2);
  const before = snapshot(game);
  expect(game.resolve_pending_choice(actor.id, 2)).toEqual({ error: "Invalid choice index" });
  expect(opponent.deck.discard_pile.map(c => c.name)).not.toContain("內鬥");
  expect(snapshot(game)).toEqual(before);
});

test("1011–1012, 1019: rejected answers preserve the picker; only confirmation settles the play", () => {
  const game = deal();
  const trigger = vi.spyOn(game, "_apply_card_play_faction_abilities");
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  expect(game.resolve_pending_choice("p1", 0)).toMatchObject({ pending_choice: true });
  const choice = game.pending_choice!;
  const id = choice.choice_id;
  const before = snapshot(game);
  const count = "情報網必須選擇 1 至 3 位其他玩家";
  const format = "情報網目標格式無效";
  const duplicate = "情報網不能重複選擇同一位玩家";
  for (const [index, ids, error] of [
    [null, ["p1"], "情報網不能選擇自己"], [null, ["p2", "p1"], "情報網不能選擇自己"],
    [null, ["p2", "p2"], duplicate], [null, ["p2", "ghost"], "情報網只能選擇其他有效玩家"],
    [null, ["p2", "p3", "p4", "ghost"], count], [null, [], count], [null, null, count], [0, null, count],
    [null, "p2", format], [null, [2], format], [[0], ["p2"], format],
    [[0, 9], null, "Invalid choice index"], [[true], null, "Invalid choice index"],
    [[1, 1], null, duplicate], [[], null, count],
  ]) {
    expect(game.resolve_pending_choice("p1", index, ids as string[] | null, id)).toEqual({ error });
    expect(snapshot(game)).toEqual(before);
  }
  expect(game.resolve_pending_choice("p2", null, ["p3"], id)).toEqual({ error: "Not your pending choice" });
  expect(game.cancel_pending_choice("p2", id)).toEqual({ error: "Not your pending choice" });
  expect(game.resolve_pending_choice("p1", null, ["p3"], "stale")).toEqual({ error: "Stale pending choice" });
  expect(snapshot(game)).toEqual(before);
  expect(game.pending_choice).toBe(choice);
  expect(trigger).not.toHaveBeenCalled();
  expect(choice.context).toHaveProperty("post_play_faction_triggers");
  expect(game.resolve_pending_choice("p1", null, ["p3"], id)).toMatchObject({ success: true });
  expect(trigger.mock.calls.map(([p, , , card]) => [p.id, card?.name])).toEqual([["p1", "情報網"]]);
  expect(choice.is_final_confirmation).toBe(true);
  expect(choice.context).not.toHaveProperty("post_play_faction_triggers");
});

test("1021: the bare 情報網 effect never infers recipients", () => {
  const game = deal();
  const supply = { ...game.static_purchase_supply };
  game.effect_engine.execute({ type: "add_internal_conflict", count: 1 }, game.players[0], game,
    { card_name: "情報網", choice_index: 0 });
  expect(game.players.map(p => p.deck.discard_pile)).toEqual([[], [], [], []]);
  expect(game.static_purchase_supply).toEqual(supply);
  expect(game.action_log).toEqual(["[Turn 1] P1 的 add_internal_conflict 沒有合法目標，未放置內鬥"]);
});

// Actor (federalists: 商貿組織 draws on the first money card) in 北京, next to 天津; Red elsewhere.
function branch(enemy: Record<string, number>, factions: Record<string, string> = {}) {
  const ids = ["a", "r", "c"];
  const game = new Game(ids.map(id => [id, id.toUpperCase()]), "sample_53",
    { a: "federalists", r: "red_army", c: "liberals", ...factions }, new GameRandom(57));
  game.game_phase = "main";
  game.turn_phase = "action";
  game.pending_base_choices = {};
  game.pending_choice = null;
  game.event_modifiers = [];
  for (const player of game.players) {
    player.hand = [];
    player.organizations = {};
    player.deck.draw_pile = Array.from({ length: 3 }, () => game._starter_card("樂捐者"));
  }
  const [actor, red, other] = game.players;
  actor.base = "北京";
  actor.organizations = { 北京: 1 };
  red.base = "西安";
  red.organizations = enemy;
  other.base = "臺北";
  actor.hand = [new Card("情報網", "spy", { money: 1, propaganda: 1 })];
  return game;
}

const answer = (game: Game, index: number, choice_id = game.pending_choice!.choice_id) =>
  apply(game, "a", { action: "resolve_choice", index, choice_id });

type Blocked = [string, () => Game, string | null];
const blocked: Blocked[] = [
  ["no opposing organization at all", () => branch({}), null],
  ["only out-of-range organizations", () => branch({ 香港城: 1 }), null],
  ["only a protected base in range", () => {
    const game = branch({});
    game.players[2].base = "天津";
    game.players[2].organizations = { 天津: 1 };
    return game;
  }, null],
  ["盟旗學校 in range but no card left to discard", () => {
    const game = branch({}, { c: "mongol" });
    game.players[2].base = "烏蘭巴托";
    game.players[2].organizations = { 天津: 1 };
    return game;
  }, null],
  ["an adjacent organization outside the event's region", () => {
    const game = branch({ 天津: 1 });
    game.event_modifiers = [
      { type: "scoped_card_range", card_types: ["spy"], range: 5, target_region: "outer_manchuria" },
    ];
    return game;
  }, null],
  // The generic dissolve effect used to ignore the event's region once a target player was named.
  ["the same with the opponent named up front", () => {
    const game = branch({ 天津: 1 });
    game.event_modifiers = [
      { type: "scoped_card_range", card_types: ["spy"], range: 5, target_region: "outer_manchuria" },
    ];
    return game;
  }, "r"],
];

test.each(blocked)("情報網 B is refused without side effects: %s", (_, setup, target) => {
  let game = setup();
  expect(game.play_card(0, "action", target)).toMatchObject({ success: true, pending_choice: true });
  const choice = game.pending_choice!;
  const id = choice.choice_id;
  const trigger = vi.spyOn(game, "_apply_card_play_faction_abilities");
  const before = snapshot(game);
  for (let retry = 0; retry < 3; retry++) {
    expect(game.resolve_pending_choice("a", 1, null, id)).toEqual(NO_TARGET);
    expect(answer(game, 1, id)).toEqual(NO_TARGET);
    expect(game.pending_choice).toBe(choice);
    expect(snapshot(game)).toEqual(before);
  }
  expect(choice).not.toHaveProperty("is_final_confirmation");
  expect(choice.context).toHaveProperty("post_play_faction_triggers");
  expect(trigger).not.toHaveBeenCalled();

  // The same ID still accepts A, also after a reload, and only then settles the play once.
  game = restore(JSON.parse(JSON.stringify(before)));
  expect(answer(game, 1, id)).toEqual(NO_TARGET);
  const settled = vi.spyOn(game, "_apply_card_play_faction_abilities");
  expect(answer(game, 0, id)).toMatchObject({ success: true, pending_choice: true });
  expect(game.pending_choice!.choice_key).toBe("intel_network_internal_conflict_targets");
  expect(settled).not.toHaveBeenCalled();
  expect(game.resolve_pending_choice("a", null, ["r"])).toMatchObject({ success: true });
  expect(settled).toHaveBeenCalledTimes(1);
  expect(game.players[1].deck.discard_pile.map(c => c.name)).toEqual(["內鬥"]);
  expect(game.players[0].hand.map(c => c.name)).toEqual(["樂捐者"]);
  expect(game.pending_choice).toBeNull();
});

test.each(["cancel", "confirm"])("a refused 情報網 B can be retried once a target is legal: %s", (action) => {
  const game = branch({});
  const [actor, red] = game.players;
  const card = actor.hand[0];
  game.play_card(0, "action");
  const id = game.pending_choice!.choice_id;
  expect(answer(game, 1)).toEqual(NO_TARGET);
  red.organizations = { 天津: 1 };
  expect(answer(game, 1, id)).toMatchObject({ success: true, choice_index: 1, pending_choice: true });
  expect(game.pending_choice).toMatchObject({
    choice_key: "intel_network_dissolve_target", cancellable: true,
    prompt: "情報網：選擇 1 個要瓦解的 1 格內敵方組織。", targets: [{ player_id: "r", town: "天津" }],
  });
  expect(game.action_log.at(-1)).toContain("resolved choose_one option 1");
  if (action === "cancel") {
    expect(game.cancel_pending_choice("a", game.pending_choice!.choice_id)).toMatchObject({ cancelled: true });
    expect(actor.hand).toEqual([card]);
    expect(actor.deck.discard_pile).toEqual([]);
    expect(red.organizations).toEqual({ 天津: 1 });
  } else {
    expect(answer(game, 0)).toMatchObject({ success: true, town: "天津" });
    expect(red.organizations).toEqual({});
    expect(actor.deck.discard_pile).toEqual([card]);
    expect(actor.hand.map(c => c.name)).toEqual(["樂捐者"]);
  }
  expect(game.pending_choice).toBeNull();
});

test("a refused 情報網 B leaves an earlier spy's paused target choice waiting", () => {
  const game = branch({ 天津: 1 });
  const [actor, red] = game.players;
  actor.hand.unshift(new Card("內應間諜", "spy", { money: 1 }));
  game.play_card(0, "action");
  const head = game.pending_choice!.choice_id;
  expect(game.play_card(0, "action")).toMatchObject({ pending_choice: true });
  red.organizations = {};
  const before = snapshot(game);
  expect(answer(game, 1)).toEqual(NO_TARGET);
  expect(snapshot(game)).toEqual(before);
  expect(game._deferred_build_choice.choice_id).toBe(head);
  expect(game._queued_card_build_choices).toEqual([]);
});
