import { expect, test } from "vitest";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function fixture(origin = "廣州", enemies = ["深圳", "長沙"], card = "派遣間諜") {
  const game = new Game(
    [
      ["a", "Actor"],
      ["b", "Ally"],
      ["r", "Red"],
    ],
    "sample_53",
    { a: "hakka", b: "taiwan_green", r: "red_army" },
    new GameRandom(42),
    { a: "梅州", b: "臺北", r: "北京" },
  );
  game.current_event = { name: "Idle", type: "idle" };
  game.event_progress = null;
  game.event_modifiers = [];
  game.pending_choice = null;
  game.turn_phase = "action";
  const [actor, ally, red] = game.players;
  actor.hand = [
    card === "北國奧援" ? game._make_support_card(card, 0) : new Card(card, "spy", { propaganda: 1 }),
  ];
  actor.deck.draw_pile = [game._starter_card("追隨者")];
  actor.deck.discard_pile = [];
  ally.hand = [];
  red.hand = [];
  ally.organizations[origin] = 1;
  for (const town of enemies) red.organizations[town] = 1;
  return game;
}

function play(game: Game) {
  return apply(game, "a", { action: "play_card", mode: "action", index: 0 });
}

function choose(game: Game, id: string, index: number, choice_id = game.pending_choice!.choice_id) {
  return apply(game, id, { action: "resolve_choice", index, choice_id });
}

function request(game: Game, town: string, targetCount = 2) {
  expect(play(game)).toMatchObject({ pending_choice: true });
  const index = game.pending_choice!.towns.findIndex((entry: { town: string }) => entry.town === town);
  expect(game.pending_choice!.towns[index]).toMatchObject({ town, target_count: targetCount });
  expect(choose(game, "a", index)).toMatchObject({ awaiting_consent: true });
  expect(game.pending_choice).toMatchObject({ player_id: "b", choice_key: "shared_spy_origin_consent" });
}

function board(game: Game) {
  return game.players.map((player) => {
    for (const [town, count] of Object.entries(player.organizations)) {
      expect(Number.isInteger(count) && count >= 0, `${player.id} ${town}=${count}`).toBe(true);
    }
    return { ...player.organizations };
  });
}

function reload(game: Game) {
  const before = board(game);
  const restored = restore(JSON.parse(JSON.stringify(snapshot(game))));
  expect(board(restored)).toEqual(before);
  expect(restored.pending_choice?.choice_id).toBe(game.pending_choice?.choice_id);
  return restored;
}

test.each([
  ["effects.action.235", "派遣間諜", "No target organization within range"],
  ["effects.support.135", "北國奧援", "No legal target for interactive support card"],
])("%s: %s cannot target its only shared origin", (_, card, error) => {
  const game = fixture("廣州", [], card);
  const before = snapshot(game);
  expect(play(game)).toEqual({ error });
  expect(game.pending_choice).toBeNull();
  expect(snapshot(game)).toEqual(before);
});

test("board.spy-shared: consent keeps 天津 intact and offers only 北京 and 濟南", () => {
  let game = fixture("天津", ["濟南"]);
  const before = board(game);
  expect(play(game)).toMatchObject({ pending_choice: true });
  expect(game.project("a").pending_choice.towns).toMatchObject([{ town: "天津", target_count: 2 }]);
  game = reload(game);
  expect(choose(game, "a", 0)).toMatchObject({ awaiting_consent: true });
  game = reload(game);
  expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  expect(game.project("a").pending_choice.targets).toMatchObject([
    { player_id: "r", town: "北京" },
    { player_id: "r", town: "濟南" },
  ]);
  expect(board(game)).toEqual(before);
  game = reload(game);
  expect(choose(game, "a", 1)).toMatchObject({ success: true, town: "濟南", target_player_id: "r" });
  expect(board(game)).toEqual([{ 梅州: 1 }, { 臺北: 1 }, { 北京: 1 }]);
  expect(game.pending_choice).toBeNull();
});

test("effects.action.236: refusing the only origin ends the play without dissolving anything", () => {
  const game = fixture();
  const before = board(game);
  request(game, "廣州");
  expect(choose(game, "b", 0)).toMatchObject({ declined: true, pending_choice: false });
  expect(game.pending_choice).toBeNull();
  expect(board(game)).toEqual(before);
});

test("effects.action.237: only 深圳 and 長沙 are targets; cancelling after consent restores the play", () => {
  let game = fixture();
  const before = structuredClone({ players: game.players, turn: game.turn_log });
  request(game, "廣州");
  expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  game = reload(game);
  const choice = game.project("a").pending_choice;
  expect(choice.targets).toMatchObject([{ town: "深圳" }, { town: "長沙" }]);
  expect(apply(game, "a", { action: "cancel_choice", choice_id: choice.choice_id })).toMatchObject({
    cancelled: true,
  });
  expect(game.pending_choice).toBeNull();
  expect(game.players).toEqual(before.players);
  expect(game.turn_log).toEqual(before.turn);
});

test("refusal leaves a different origin available and invalidates the old town index", () => {
  const game = fixture();
  game.players[0].organizations.天津 = 1;
  expect(play(game)).toMatchObject({ pending_choice: true });
  const { choice_id, towns } = game.pending_choice!;
  const shared = towns.findIndex((entry: { town: string }) => entry.town === "廣州");
  expect(choose(game, "a", shared)).toMatchObject({ awaiting_consent: true });
  expect(choose(game, "b", 0)).toMatchObject({ declined: true, pending_choice: true });
  expect(game.pending_choice!.towns).toMatchObject([{ town: "天津" }]);
  expect(choose(game, "a", 0, choice_id)).toEqual({ error: "Stale pending choice" });

  // Refresh after a board change must not re-offer the declined 廣州 origin.
  delete game.players[0].organizations.天津;
  game.players[0].organizations.上海 = 1;
  game.players[2].organizations.杭州 = 1;
  expect(choose(game, "a", 0).error).toBeTruthy();
  expect(game.pending_choice!.towns).toMatchObject([{ town: "上海" }]);
  expect(choose(game, "a", 0)).toMatchObject({ town: "上海", pending_choice: true });
});

test.each(["派遣間諜", "北國奧援"])("%s can dissolve a different town of the same physical owner", (card) => {
  const game = fixture("廣州", [], card);
  game.players[1].organizations.深圳 = 1;
  expect(play(game)).toMatchObject({ pending_choice: true });
  const index = game.pending_choice!.towns.findIndex((entry: { town: string }) => entry.town === "廣州");
  expect(choose(game, "a", index)).toMatchObject({ pending_choice: true });
  if (card === "派遣間諜") expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  expect(game.pending_choice!.targets).toMatchObject([{ player_id: "b", town: "深圳" }]);
  expect(choose(game, "a", 0)).toMatchObject({ success: true, target_player_id: "b", town: "深圳" });
  expect(board(game)).toEqual([{ 梅州: 1 }, { 臺北: 1 }, { 北京: 1 }]);
});

test("consent rechecks that another organization is still in range", () => {
  const game = fixture();
  request(game, "廣州");
  game.players[2].organizations = { 北京: 1 };
  const before = board(game);
  expect(choose(game, "b", 1)).toMatchObject({ declined: true, pending_choice: false });
  expect(game.pending_choice).toBeNull();
  expect(board(game)).toEqual(before);
});

test("a lone 北國奧援 cannot pay the shield with the card being played", () => {
  const game = fixture("廣州", ["深圳"], "北國奧援");
  game.players[2].faction_id = "mongol";
  const before = snapshot(game);
  expect(game.project("a").players[0].hand_action_legality).toMatchObject([{ playable: false }]);
  expect(play(game)).toEqual({ error: "No legal target for interactive support card" });
  expect(snapshot(game)).toEqual(before);
});

test("the spy itself cannot pay for a shield; one spare card pays exactly once", () => {
  const game = fixture("廣州", ["深圳"]);
  const [actor, , enemy] = game.players;
  enemy.faction_id = "mongol";
  const before = snapshot(game);
  expect(play(game)).toEqual({ error: "No target organization within range" });
  expect(snapshot(game)).toEqual(before);
  actor.hand.push(game._starter_card("樂捐者"));
  request(game, "廣州", 1);
  expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  expect(choose(game, "a", 0)).toMatchObject({ success: true, town: "深圳" });
  expect(actor.deck.discard_pile.map((card) => card.name)).toEqual(["派遣間諜", "樂捐者"]);
  expect(board(game)).toEqual([{ 梅州: 1 }, { 臺北: 1 }, { 北京: 1 }]);
});

test("a restored pre-fix menu cannot sacrifice and dissolve the same piece", () => {
  let game = fixture();
  request(game, "廣州");
  expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  const choice = game.pending_choice!;
  const origin = {
    id: "b::廣州",
    label: "Ally｜廣州",
    player_id: "b",
    town: "廣州",
    sacrifice_town: "廣州",
  };
  choice.targets = [origin, ...choice.targets.filter((target: { id: string }) => target.id !== origin.id)];
  game = reload(game);
  const before = board(game);
  const log = [...game.action_log];
  const result = choose(game, "a", 0);
  expect(board(game)).toEqual(before);
  expect(game.action_log).toEqual(log);
  expect(result.error).toBeTruthy();
  expect(game.pending_choice!.targets).toMatchObject([{ town: "深圳" }, { town: "長沙" }]);
  expect(choose(game, "a", 0, choice.choice_id)).toEqual({ error: "Stale pending choice" });
});

test("a refreshed menu cannot redirect a stale index to a different target", () => {
  const game = fixture();
  request(game, "廣州");
  expect(choose(game, "b", 1)).toMatchObject({ pending_choice: true });
  const { choice_id, targets } = game.pending_choice!;
  const index = targets.findIndex((target: { town: string }) => target.town === "深圳");
  delete game.players[2].organizations.深圳;
  const before = board(game);
  expect(choose(game, "a", index).error).toBeTruthy();
  expect(choose(game, "a", index, choice_id)).toEqual({ error: "Stale pending choice" });
  expect(board(game)).toEqual(before);
  expect(game.pending_choice!.targets).toMatchObject([{ town: "長沙" }]);
  expect(choose(game, "a", 0)).toMatchObject({ success: true, town: "長沙" });
});
