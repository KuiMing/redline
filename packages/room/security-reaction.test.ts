import { afterEach, expect, test, vi } from "vitest";
import type { Data } from "../engine/collections.ts";
import { Game } from "../engine/game.ts";
import { Card } from "../engine/models.ts";
import { GameRandom } from "../engine/random.ts";
import { Session } from "./session.ts";

const presentation = { factions: { categories: [] }, cardPresentation: { cards: {} } };
const security = { action: "faction_action", name: "國安部" };
const names = (cards: Card[]) => cards.map((card) => card.name);

function start(mixed = false) {
  const seats: [string, string][] = [["red", "Red"], ["m", "Mongol"]];
  if (mixed) seats.push(["t", "Taiwan"]);
  const game = new Game(
    seats,
    "sample_53",
    { red: "red_army", m: "mongol", t: "taiwan_green" },
    new GameRandom(57),
    { red: "北京", t: "臺北" },
  );
  const quiet = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [quiet, quiet];
  expect(game.set_base_choice("m", "烏蘭巴托")).toEqual({ success: true });
  game.current_player_index = 0;
  const [red, mongol, taiwan] = game.players;
  function card(name: string) {
    const def = game.structured_cards.find((entry) => entry.name === name)!;
    return new Card(name, def.type, { ...def.resources });
  }
  red.hand = [card("情報網")];
  mongol.hand = [card("爆料黑幕"), card("產業滲透")];
  mongol.organizations.天津 = 1;
  if (taiwan) {
    taiwan.hand = [];
    taiwan.organizations.石家莊 = 1;
  }
  return new Session(game, presentation, () => {});
}

function restore(room: Session) {
  const saved = room.save();
  const restored = Session.restore(JSON.parse(JSON.stringify(saved)), presentation, () => {});
  expect(restored.deadline).toEqual(saved.deadline);
  return restored;
}

function send(room: Session, id: string, action: Data) {
  let view!: Data;
  const client = room.connect(id, (message) => (view = message))!;
  client.message(action);
  client.close();
  return view;
}

function choose(room: Session, id: string, index: number) {
  const choice_id = room.game.project(id).pending_choice?.choice_id;
  expect(choice_id).toBeTruthy();
  const result = send(room, id, { action: "resolve_choice", choice_id, index });
  expect(result.error).toBeUndefined();
  return result;
}

function counter(room: Session) {
  expect(send(room, "red", security).error).toBeUndefined();
  expect(room.game.project("m").pending_choice).toMatchObject({
    type: "reaction_choice", played_card_name: "國安部", cards: [{ name: "爆料黑幕" }, { name: "產業滲透" }],
  });
  choose(room, "m", 1);
  expect(room.game.project("red").pending_choice).toMatchObject({
    type: "reaction_choice", played_card_name: "爆料黑幕", cards: [{ name: "情報網" }],
  });
  const resumed = restore(room);
  choose(resumed, "red", 1);
  expect(resumed.game.project("m").pending_choice).toMatchObject({
    type: "reaction_choice", played_card_name: "情報網", cards: [{ name: "產業滲透" }],
  });
  return restore(resumed);
}

afterEach(() => {
  vi.useRealTimers();
});

test.each(["pass", "timeout"])("國安部 loses its only payable target after a counter: %s", (mode) => {
  vi.useFakeTimers();
  const room = counter(start());
  const deadline = room.deadline!;
  expect(deadline).toMatchObject({ kind: "reaction", revision: 3 });
  if (mode === "timeout") {
    vi.setSystemTime(deadline.at);
    room.fire(deadline);
  } else {
    choose(room, "m", 0);
  }
  expect(room.revision).toBe(4);
  expect(room.game.pending_choice).toBeNull();
  expect(room.game.project("red").action_log.at(-1)).toContain("略過瓦解");
  expect(room.save()).toMatchObject({ deadline: null, reaction: null });
  const [red, mongol] = room.game.players;
  expect(red.hand).toEqual([]);
  expect(names(red.deck.discard_pile)).toEqual(["情報網"]);
  expect(names(mongol.hand)).toEqual(["產業滲透"]);
  expect(names(mongol.deck.discard_pile)).toEqual(["爆料黑幕"]);
  expect(mongol.organizations.天津).toBe(1);
  expect(room.game.turn_log.red_army_action_count).toBe(1);
  expect(room.game.turn_log.red_army_targeted_actions).toEqual({});
  const resumed = restore(room);
  const before = resumed.save();
  vi.setSystemTime(deadline.at + 1);
  resumed.fire(deadline);
  send(resumed, "m", { action: "resolve_choice", choice_id: deadline.key, index: 0 });
  expect(resumed.save()).toEqual(before);
  expect(send(resumed, "red", { action: "advance" }).current_player_id).toBe("m");
});

test("an old failed 國安部 timeout resumes the saved counter once, not an unrelated reaction", () => {
  vi.useFakeTimers();
  const original = start();
  send(original, "red", security);
  const unrelated = original.save();
  unrelated.deadline = null;
  expect(Session.restore(unrelated, presentation, vi.fn()).deadline).toBeNull();
  const room = counter(start());
  const saved = room.save();
  const deadline = room.deadline!;
  vi.setSystemTime(deadline.at + 10_000);
  saved.deadline = null;
  const recovered = Session.restore(saved, presentation, vi.fn());
  expect(recovered.deadline).toEqual(deadline);
  recovered.fire(deadline);
  recovered.fire(deadline);
  expect(recovered.revision).toBe(4);
  expect(recovered.deadline).toBeNull();
  expect(recovered.game.pending_choice).toBeNull();
  expect(recovered.game.turn_log.red_army_action_count).toBe(1);
  expect(recovered.game.players[1].organizations.天津).toBe(1);
  expect(restore(recovered).deadline).toBeNull();
});

test.each(["alternate", "spare"])("國安部 offers only payable targets after the counter: %s", (mode) => {
  const room = start(mode === "alternate");
  room.game.current_event = room.game._event_by_name("national_people_congress");
  room.game.event_progress = room.game._new_event_progress(room.game.current_event);
  if (mode === "spare") room.game.players[0].hand.push(room.game._starter_card("追隨者"));
  const reacted = counter(room);
  choose(reacted, "m", 0);
  const target = mode === "alternate" ? { player_id: "t", town: "石家莊" } : { player_id: "m", town: "天津" };
  expect(reacted.game.project("red").pending_choice).toMatchObject({
    choice_key: "red_army_state_security_target", targets: [target],
  });
  expect(reacted.deadline).toBeNull();
  expect(reacted.game.turn_log.red_army_action_count).toBe(0);
  expect(reacted.game.event_progress.completed_player_ids).toEqual([]);
  expect(names(reacted.game.players[0].deck.discard_pile)).toEqual(["情報網"]);
  const resumed = restore(reacted);
  choose(resumed, "red", 0);
  const [red, mongol, taiwan] = resumed.game.players;
  expect(resumed.game.pending_choice).toBeNull();
  expect(resumed.game.turn_log.red_army_action_count).toBe(1);
  expect(resumed.game.turn_log.red_army_targeted_actions).toEqual({ [`國安部:${target.player_id}`]: true });
  expect(red.hand).toEqual([]);
  expect(names(red.deck.discard_pile)).toEqual(mode === "alternate" ? ["情報網"] : ["情報網", "追隨者"]);
  expect(mongol.organizations.天津).toBe(mode === "alternate" ? 1 : undefined);
  expect(resumed.game.event_progress.completed_player_ids).toEqual(mode === "alternate" ? [] : ["m"]);
  if (taiwan) expect(taiwan.organizations).toEqual({ 臺北: 1 });
});

test("an unaffordable direct 國安部 still fails before opening any reaction", () => {
  const room = start();
  room.game.players[0].hand = [];
  const before = room.save();
  expect(send(room, "red", security).error).toContain("沒有可以瓦解");
  expect(room.save()).toEqual(before);
});

test.each([0, 1])("國安部 settles immediately and counts once when Red answers 爆料黑幕 with index %i", (index) => {
  const room = start();
  room.game.players[1].hand.pop(); // No further response to a counter.
  expect(send(room, "red", { ...security, target_player_id: "m" }).error).toBeUndefined();
  choose(room, "m", 1);
  const resumed = restore(room);
  const result = choose(resumed, "red", index).last_action_result;
  expect(result).toMatchObject(index ? { skipped: true } : { canceled: true });
  expect(resumed.game.pending_choice).toBeNull();
  expect(resumed.deadline).toBeNull();
  expect(names(resumed.game.players[0].hand)).toEqual(index ? [] : ["情報網"]);
  expect(names(resumed.game.players[0].deck.discard_pile)).toEqual(index ? ["情報網"] : []);
  expect(names(resumed.game.players[1].deck.discard_pile)).toEqual(["爆料黑幕"]);
  expect(resumed.game.players[1].organizations.天津).toBe(1);
  expect(resumed.game.turn_log.red_army_action_count).toBe(1);
  expect(resumed.game.turn_log.red_army_targeted_actions).toEqual({ "國安部:m": true });
});
