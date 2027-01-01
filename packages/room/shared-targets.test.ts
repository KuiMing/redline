import { expect, test } from "vitest";
import type { Data } from "../engine/collections.ts";
import { Game } from "../engine/game.ts";
import { Card } from "../engine/models.ts";
import { GameRandom } from "../engine/random.ts";
import { Session } from "./session.ts";

const presentation = { factions: { categories: [] }, cardPresentation: { cards: {} } };

function start() {
  const game = new Game(
    [
      ["a", "Sam"],
      ["b", "Sam"],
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
  const [actor, owner, red] = game.players;
  actor.hand = [new Card("派遣間諜", "spy", { propaganda: 1 })];
  owner.hand = [];
  owner.organizations.廣州 = 1;
  red.hand = [];
  red.organizations.深圳 = 1;
  return new Session(game, presentation, () => {});
}

function connect(room: Session, id: string) {
  let view: Data;
  const client = room.connect(id, (message) => (view = message))!;
  return { send: client.message, view: () => view, choice: () => view.pending_choice };
}

function reconnect(room: Session) {
  for (const player of room.game.players) {
    for (const count of Object.values(player.organizations)) {
      expect(Number.isInteger(count) && count >= 0).toBe(true);
    }
  }
  const restored = Session.restore(JSON.parse(JSON.stringify(room.save())), presentation, () => {});
  expect(restored.save()).toEqual(room.save());
  room.dispose();
  return restored;
}

function consent() {
  let room = start();
  const actor = connect(room, "a");
  actor.send({ action: "play_card", mode: "action", index: 0 });
  const originId = actor.choice().choice_id;
  actor.send({ action: "resolve_choice", choice_id: originId, index: 0 });
  const consentId = connect(room, "b").choice().choice_id;
  expect(actor.choice()).toMatchObject({ choice_id: null, options: [] });
  room = reconnect(room);
  const owner = connect(room, "b");
  expect(owner.choice()).toMatchObject({ choice_id: consentId, options: ["不同意", "同意"] });
  owner.send({ action: "resolve_choice", choice_id: consentId, index: 1 });
  expect(owner.choice()).toMatchObject({ choice_id: null, targets: [] });
  expect(room.revision).toBe(3);
  return { room: reconnect(room), originId };
}

test("resumes an old shared move that left an empty compulsory build menu exactly once", () => {
  const room = start();
  const [actor, ally] = room.game.players;
  actor.faction_id = "taiwan_green";
  actor.base = "臺北";
  actor.organizations = Object.fromEntries(room.game._towns_for_region_alias("taiwan").map((town) => [town, 1]));
  ally.faction_id = "gender_revolution";
  ally.base = "三亞";
  ally.organizations = { 三亞: 1, 上海: 1 };
  actor.hand = [...room.game._take_static_purchase_cards("思想家")];
  actor.moves_left = 1;
  const old = connect(room, "a");
  old.send({ action: "play_card", mode: "action", index: 0 });
  expect(old.choice()).toMatchObject({ choice_key: "card_build_organization", cancellable: false });
  // Saved after the old move committed, before any refresh of the active menu.
  delete room.game.players[1].organizations.上海;
  room.game.players[0].organizations.杭州 = 1;
  room.game.players[0].moves_left = 0;
  expect(room.game.project("a").pending_choice?.towns).toEqual([]);
  const recovered = Session.restore(room.save(), presentation, () => {});
  expect(recovered.revision).toBe(2);
  expect(recovered.game.pending_choice).toBeNull();
  expect(recovered.game.players[0].moves_left).toBe(3);
  const resumed = reconnect(recovered);
  const seat = connect(resumed, "a");
  seat.send({ action: "resolve_choice", choice_id: old.choice().choice_id, index: 0 });
  expect(seat.view()).toMatchObject({ revision: 2, error: "No pending choice" });
  seat.send({ action: "advance" });
  expect(seat.view()).toMatchObject({ revision: 3, current_player_id: "b" });
});

test("reconnected seats commit only the current target choice, once", () => {
  const { room, originId } = consent();
  const actor = connect(room, "a");
  const before = room.save();
  expect(actor.choice().targets).toMatchObject([{ player_id: "r", town: "深圳" }]);
  actor.send({ action: "resolve_choice", choice_id: originId, index: 0 });
  expect(actor.view()).toMatchObject({ error: "Stale pending choice", revision: 3 });
  expect(room.save()).toEqual(before);
  const submit = { action: "resolve_choice", choice_id: actor.choice().choice_id, index: 0 };
  actor.send(submit);
  expect(actor.view()).toMatchObject({ revision: 4, pending_choice: null });
  expect(room.game.players.map((p) => p.organizations)).toEqual([{ 梅州: 1 }, { 臺北: 1 }, { 北京: 1 }]);
  const after = room.save();
  actor.send(submit);
  expect(actor.view()).toMatchObject({ error: "No pending choice", revision: 4 });
  expect(room.save()).toEqual(after);
  reconnect(room).dispose();
});

test.each([true, false])("restores a legacy self-target only as a fresh legal menu (has enemy: %s)", hasEnemy => {
  const { room } = consent();
  const choice = room.game.pending_choice!;
  choice.targets.unshift({ ...choice.targets[0], id: "b::廣州", label: "Sam｜廣州", player_id: "b", town: "廣州" });
  if (!hasEnemy) {
    delete room.game.players[2].organizations.深圳;
    choice.targets.pop();
  }
  const save = room.save();
  const current = Session.restore(save, presentation, () => {});
  const actor = connect(current, "a");
  expect(actor.choice().targets).toMatchObject(hasEnemy ? [{ town: "深圳" }] : []);
  expect(actor.choice().choice_id).not.toBe(choice.choice_id);
  expect(actor.choice().cancellable).toBe(true);
  const restored = Session.restore(save, presentation, () => {});
  expect(restored.game.pending_choice?.choice_id).toBe(actor.choice().choice_id);
  expect(restored.save()).toEqual(current.save());
  reconnect(restored);
  const before = current.save();
  const action = { action: "resolve_choice", choice_id: choice.choice_id, index: 0 };
  for (let attempt = 0; attempt < 2; attempt++) {
    actor.send(action);
    expect(actor.view().error).toBe("Stale pending choice");
    expect(current.save()).toEqual(before);
  }
  if (!hasEnemy) {
    actor.send({ action: "cancel_choice", choice_id: actor.choice().choice_id });
    expect(actor.view()).toMatchObject({ revision: 4, pending_choice: null });
    expect(current.game.players[0].hand.map(c => c.name)).toEqual(["派遣間諜"]);
    expect(current.game.players[1].organizations.廣州).toBe(1);
    return;
  }
  actor.send({ ...action, choice_id: actor.choice().choice_id });
  expect(actor.view()).toMatchObject({ revision: 4, pending_choice: null });
  expect(current.game.players.map((p) => p.organizations)).toEqual([{ 梅州: 1 }, { 臺北: 1 }, { 北京: 1 }]);
});

test.each(["origin", "owner", "base", "target", "shield"])(
  "stale %s: no partial commit and cancellation still works",
  (change) => {
    const { room } = consent();
    const [, owner, red] = room.game.players;
    if (change === "origin") delete owner.organizations.廣州;
    if (change === "owner") owner.faction_id = "liberals";
    if (change === "base") owner.base = "廣州";
    if (change === "target") delete red.organizations.深圳;
    if (change === "shield") red.faction_id = "mongol";
    const current = reconnect(room);
    const actor = connect(current, "a");
    const { choice_id, targets } = actor.choice();
    const index = targets.findIndex((target: Data) => target.town === "深圳");
    const before = current.save();
    actor.send({ action: "resolve_choice", choice_id, index });
    expect(actor.view().error).toBeTruthy();
    expect(current.save()).toEqual(before);
    actor.send({ action: "cancel_choice", choice_id });
    expect(actor.view()).toMatchObject({ revision: 4, pending_choice: null });
    expect(current.game.players[0].hand.map((card) => card.name)).toEqual(["派遣間諜"]);
  },
);
