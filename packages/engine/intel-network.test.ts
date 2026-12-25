import { expect, test, vi } from "vitest";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { snapshot } from "./snapshot.ts";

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
