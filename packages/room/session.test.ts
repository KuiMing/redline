import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { presentation as livePresentation } from "../../apps/local/backend.ts";
import { candidates } from "../ai/index.ts";
import { Game } from "../engine/game.ts";
import { Card } from "../engine/models.ts";
import { GameRandom } from "../engine/random.ts";
import { snapshot } from "../engine/snapshot.ts";
import type { Data } from "../engine/collections.ts";
import { Session, type Deadline, type Reschedule } from "./session.ts";

const presentation = { factions: { categories: [] }, cardPresentation: { cards: {} } };

function fixture(ai = false) {
  const game = new Game(
    [
      ["a", "Actor"],
      ["b", "Betty"],
      ["c", "Chris"],
    ],
    "sample_53",
    { a: "red_army", b: "taiwan_green", c: "mongol" },
    new GameRandom(57),
    { a: "北京", b: "臺北", c: "烏蘭巴托" },
  );
  game.current_player_index = 0;
  game.round_start_player_index = 1;
  game.pending_choice = null;
  game.current_event = { name: "Idle", type: "idle" };
  game.event_progress = null;
  game.event_modifiers = [];
  game.ai_red_army_player_id = ai ? "a" : null;
  function card(name: string) {
    const def = game.structured_cards.find((c: Data) => c.name === name);
    if (!def) throw new Error(name);
    return new Card(name, def.type, def.resources);
  }
  for (const p of game.players) {
    p.hand = ai ? [] : [card(p.id === "a" ? "領導" : "爆料黑幕")];
    p.resources = { money: 0, propaganda: 0 };
  }
  if (ai) {
    game.players[0].hand = [new Card("追隨者", "propaganda", { propaganda: 1 })];
    game.players[0].moves_left = 0;
    game.purchase_area = [];
  }
  return sessionFixture(game);
}

function sessionFixture(game: Game) {
  let deadline: Deadline | null = null;
  const room = new Session(game, presentation, (next) => {
    deadline = next;
  });
  function connect(id: string, chat = false) {
    const messages: Data[] = [];
    const client = room.connect(id, (view) => messages.push(structuredClone(view)), undefined, false, chat)!;
    return { ...client, messages, last: () => messages.at(-1)! };
  }
  function fire() {
    if (!deadline) throw new Error("No pending deadline");
    vi.setSystemTime(Math.max(Date.now(), deadline.at));
    room.fire(deadline);
  }
  return { room, connect, fire, next: (): Deadline | null => deadline };
}

function restart(room: Session, reschedule: Reschedule = vi.fn()) {
  return Session.restore(JSON.parse(JSON.stringify(room.save())), presentation, reschedule);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
});
afterEach(() => {
  vi.useRealTimers();
});
const play = { action: "play_card", index: 0, mode: "action" };
const advance = { action: "advance" };
const hold = { action: "ai_public_hold", enabled: true };
const ack = { action: "ack_ai_red_army" };

it("tracks same-name seats by ID on connect, rejection, handoff and reconnect", () => {
  const game = new Game(
    [
      ["host", "Sam"],
      ["guest", "Sam"],
    ],
    "sample_53",
    { host: "red_army", guest: "taiwan_green" },
    new GameRandom(42),
    { host: "北京", guest: "臺北" },
  );
  const { room, connect } = sessionFixture(game);
  const host = connect("host");
  const guest = connect("guest");
  const first = { revision: 0, current_player: "Sam", current_player_id: "guest", pending_choice: null };
  expect(host.last()).toMatchObject({ ...first, game_phase: "main", turn_phase: "action" });
  expect(guest.last()).toMatchObject(first);
  expect(host.last().players[1]).toMatchObject({
    id: "guest",
    hand: game.players[1].hand.map(() => "未知手牌"),
  });
  expect(guest.last().players[1].hand).not.toContain("未知手牌");

  host.message(advance);
  expect(host.last()).toMatchObject({ ...first, error: "Not your turn" });
  expect(room.revision).toBe(0);
  expect(guest.messages).toHaveLength(1);

  guest.message(advance);
  const second = { ...first, revision: 1, current_player_id: "host" };
  expect(host.last()).toMatchObject(second);
  expect(guest.last()).toMatchObject(second);
  guest.close();
  const reconnected = connect("guest");
  expect(reconnected.last()).toMatchObject(second);
  reconnected.message(advance);
  expect(reconnected.last()).toMatchObject({ ...second, error: "Not your turn" });
  expect(room.revision).toBe(1);
  host.message(advance);
  expect(host.last().error).toBeUndefined();
  expect(room.revision).toBe(2);
});

it("commits once across same-seat connections, rolls back invalid moves and rejects stale commands", () => {
  const { room, connect, next } = fixture();
  const tab = connect("a"),
    map = connect("a"),
    guest = connect("b");
  const before = snapshot(room.game);
  guest.message(advance);
  tab.message({ action: "buy_cards", indices: [0, 1] });
  tab.message({ action: "play_card", mode: "resource", index: -1 });
  expect(tab.last().error).toBeTruthy();
  expect(guest.last().error).toBe("Not your turn");
  expect(snapshot(room.game)).toStrictEqual(before);
  expect(room.revision).toBe(0);
  expect(room.connect("unknown", vi.fn())).toBeNull();
  tab.message(advance);
  map.message(advance);
  expect(map.last().error).toBe("Not your turn");
  expect(tab.last().revision).toBe(1);
  expect(guest.last().revision).toBe(1);
  tab.close();
  tab.message(advance);
  guest.message(advance);
  expect(map.last().revision).toBe(2);
  expect(tab.last().revision).toBe(1);
  expect(connect("a").last()).toEqual({ ...map.last(), last_action_result: undefined });
  expect(next()).toBeNull();
});

it("relays only seat-authored chat to live sockets in this room without touching a pending choice", () => {
  const { room, connect, next } = fixture();
  const actor = connect("a", true);
  actor.message(play);
  const responder = connect("b", true);
  const sender = connect("c", true);
  const secondTab = connect("c", true);
  const legacy = connect("c");
  const closed = connect("c", true);
  const otherRoom = fixture().connect("c", true);
  closed.close();
  const before = room.save();
  expect(next()?.kind).toBe("reaction");

  legacy.message({ action: "chat", text: "not opted in" });
  closed.message({ action: "chat", text: "stale" });
  sender.message({ action: "chat" });
  for (const text of [null, 1, false, {}, ["x"], "", " \t　", "\ud800", "🙂".repeat(241)]) {
    sender.message({ action: "chat", text });
  }
  const text = "🙂".repeat(240);
  sender.message({ action: "chat", text: `  ${text}\n`, player_id: "a", name: "Actor", hand: ["secret"] });
  const frame = { type: "chat", player_id: "c", name: "Chris", text };
  expect(actor.messages.slice(2)).toEqual([frame]);
  for (const peer of [responder, sender, secondTab]) expect(peer.messages.slice(1)).toEqual([frame]);
  for (const peer of [closed, legacy, otherRoom, connect("c", true)]) expect(peer.messages).toHaveLength(1);
  expect(room.save()).toStrictEqual(before);
  expect(next()).toBe(before.deadline);
});

it("keeps choices private and gives each responder a fresh 10 seconds; no stale or double settlement", () => {
  const { room, connect, next, fire } = fixture();
  const actor = connect("a"),
    first = connect("b"),
    second = connect("c");
  actor.message(play);
  const one = next()!;
  expect(one.at).toBe(11000);
  expect(actor.last().pending_choice).toMatchObject({
    cards: [],
    choice_id: null,
    options: [],
    targets: [],
    towns: [],
  });
  expect(first.last()).toMatchObject({ current_player_id: "a", pending_choice: { player_id: "b" } });
  expect(first.last().pending_choice.cards).toHaveLength(1);
  expect(second.last().pending_choice.cards).toEqual([]);
  first.close();
  vi.setSystemTime(5000);
  expect(connect("b").last().pending_choice.choice_id).toBe(first.last().pending_choice.choice_id);
  expect(next()).toBe(one);
  fire();
  const two = next()!;
  expect(two.at).toBe(21000);
  expect(second.last().pending_choice.player_id).toBe("c");
  room.fire(one);
  expect(room.revision).toBe(2);
  fire();
  room.fire(two);
  expect(next()).toBeNull();
  expect(room.game.pending_choice).toBeNull();
  expect(room.revision).toBe(3);
  expect(room.game.action_log.filter((line) => line.includes("timed out"))).toHaveLength(2);
  expect(room.game.players[0].hand).toHaveLength(1);
});

it("rejects unsupported saves before scheduling a timer", () => {
  const { room } = fixture(true);
  const save = JSON.parse(JSON.stringify(room.save()));
  save.version++;
  const schedule = vi.fn();
  expect(() => Session.restore(save, presentation, schedule)).toThrow("Unsupported session save");
  expect(schedule).not.toHaveBeenCalled();
});

it("restores an absolute reaction deadline and settles each late delivery only once", () => {
  const { room, connect } = fixture();
  const responder = connect("b");
  connect("a").message(play);
  const first = room.deadline!;
  expect(first).toStrictEqual({
    kind: "reaction",
    revision: 1,
    key: responder.last().pending_choice.choice_id,
    at: 11000,
  });

  vi.setSystemTime(7000);
  const schedule = vi.fn();
  const resumed = restart(room, schedule);
  expect(schedule).toHaveBeenCalledExactlyOnceWith(first);
  const actor = vi.fn();
  const second = vi.fn();
  resumed.connect("a", actor, "main", true);
  resumed.connect("c", second, "other", true);
  resumed.fire(first);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(resumed.deadline).toEqual(first);

  vi.setSystemTime(24000);
  resumed.fire({ ...first, revision: 0 });
  resumed.fire({ ...first, kind: "ai" });
  resumed.fire({ ...first, key: "old" });
  resumed.fire({ ...first, at: first.at - 1 });
  expect(resumed.revision).toBe(1);
  expect(actor).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();

  resumed.fire(first);
  const next = resumed.deadline!;
  expect(next).toMatchObject({ kind: "reaction", revision: 2, at: 34000 });
  expect(next.key).not.toBe(first.key);
  expect(actor).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pending_choice: expect.objectContaining({ choice_id: null }) }),
  );
  expect(second).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pending_choice: expect.objectContaining({ choice_id: next.key }) }),
  );

  vi.setSystemTime(40000);
  const late = restart(resumed);
  late.fire(first);
  expect(late.deadline).toEqual(next);
  late.fire(next);
  const settled = restart(late);
  settled.fire(next);
  expect(settled.revision).toBe(3);
  expect(settled.deadline).toBeNull();
  expect(settled.game.action_log.filter((line) => line.includes("timed out"))).toHaveLength(2);
});

it("isolates rejected moves and uncommitted candidates from the saved game, RNG and clock", () => {
  const { room, connect } = fixture();
  room.game.players[2].hand = [];
  connect("a").message(play);
  const committed = room.save();
  const candidate = Session.restore(committed, presentation, vi.fn());
  const send = vi.fn();
  const responder = candidate.connect("b", send, "display", true)!;
  const cancel = { action: "resolve_choice", index: 1, choice_id: committed.deadline!.key };
  responder.message({ ...cancel, choice_id: "old" });
  responder.message({ ...cancel, index: 99 });
  expect(send.mock.calls.map(([view]) => view.error)).toEqual([
    "Stale pending choice",
    "Invalid choice index",
  ]);
  expect(candidate.save()).toStrictEqual(committed);

  responder.message(cancel);
  expect(candidate.deadline).toBeNull();
  expect(candidate.revision).toBe(2);
  // Discard the candidate as on a failed storage transaction.
  const retry = Session.restore(committed, presentation, vi.fn());
  expect(retry.save()).toStrictEqual(room.save());
  retry.connect("b", vi.fn())!.message(cancel);
  vi.setSystemTime(12000);
  const accepted = restart(retry);
  accepted.fire(committed.deadline!);
  expect(accepted.revision).toBe(2);
  expect(accepted.game.pending_choice).toBeNull();
  expect(accepted.game.action_log.some((line) => line.includes("timed out"))).toBe(false);
});

it("accepts a real cancel before the deadline and ignores the queued timeout", () => {
  const { room, connect, next } = fixture();
  room.game.players[2].hand = [];
  const actor = connect("a"),
    first = connect("b");
  actor.message(play);
  const queued = next()!;
  const choice_id = first.last().pending_choice.choice_id;
  first.message({ action: "resolve_choice", index: 1, choice_id });
  expect(first.last().error).toBeUndefined();
  expect(actor.last().last_action_result).toMatchObject({
    canceled: true,
    canceled_card: "領導",
    reaction_card: "爆料黑幕",
  });
  first.message({ action: "resolve_choice", index: 1, choice_id });
  expect(first.last().error).toBeTruthy();
  vi.setSystemTime(queued.at);
  room.fire(queued);
  expect(room.game.pending_choice).toBeNull();
  expect(room.game.players[0].hand).toHaveLength(0);
  expect(room.revision).toBe(2);
  expect(next()).toBeNull();
});

it("shares the reveal, outcome and resource reward without showing the card put on the bottom", () => {
  const { room, connect } = fixture();
  const player = room.game.players[1];
  room.game.current_player_index = 1;
  player.faction_id = "aomen";
  player.hand = [new Card("Private card", "command")];
  player.deck.draw_pile = [new Card("追隨者", "propaganda", { propaganda: 1 })];
  const actor = connect("b"),
    peer = connect("a");
  const guess = room.game._top_card_cost_total(player.deck.draw_pile[0]) % 2 ? "odd" : "even";
  actor.message({ action: "faction_action", name: "賭徒耳語", guess });
  expect(actor.last().last_action_result).toMatchObject({
    name: "賭徒耳語",
    hit: true,
    revealed_card: "追隨者",
    reward: { money: 3, propaganda: 3 },
  });
  expect(peer.last().last_action_result).toEqual(actor.last().last_action_result);
  expect(JSON.stringify(peer.last())).not.toContain("Private card");
  expect(JSON.stringify(peer.last())).not.toContain("cardInstanceId");
});

it("reports the borrowed 企業人脈 slot and movement to its owner, not the private choice to peers", () => {
  const { room, connect } = fixture();
  const game = room.game;
  game.players[0].hand = [new Card("企業人脈", "command")];
  game.players[1].hand = [];
  game.players[2].hand = [];
  game.purchase_area = [
    ...game._static_purchase_cards(),
    new Card("合作談判", "command", { propaganda: 1 }),
    new Card("交通經驗乙", "transport", { money: 2 }),
    new Card("模仿戰術", "command", { propaganda: 2 }),
  ];
  const actor = connect("a"),
    peer = connect("b");
  actor.message(play);
  const choice = actor.last().pending_choice;
  expect(choice.choice_key).toBe("use_purchase_area_card");
  expect(peer.last().pending_choice.cards).toEqual([]);
  expect(peer.last().last_action_result).toBeUndefined();
  const index = choice.cards.findIndex((entry: Data) => entry.name === "交通經驗乙");
  actor.message({ action: "resolve_choice", index, choice_id: choice.choice_id });
  expect(actor.last().pending_choice).toBeNull();
  expect(actor.last().players[0].moves_left).toBe(4);
  expect(actor.last().last_action_result).toEqual({
    success: true,
    chosen_card: "交通經驗乙",
    purchase_index: 7,
    zone_label: "購買區槽位 8",
  });
  expect(peer.last().last_action_result).toBeUndefined();
});

it.each([
  ["武裝者", "armed_target_discard", 1],
  ["武裝小隊", "armed_target_discard", 2],
  ["武裝集團", "armed_target_discard", 2],
  ["誘導虛耗", "bait_exhaustion_target_discard", 1],
  ["天方奧援", "tianfang_support_target_discard", 1],
  ["內應間諜", "era_bonus_discard_on_red_card", 1],
] as const)("never sends the %s (%s ×%i) discard candidates to the actor or a third seat", (name, key, count) => {
  const { room, connect } = fixture();
  const game = room.game;
  const [red, target, third] = game.players;
  const hand = ["PRIVATE-DISCARD-1", "PRIVATE-KEPT", "PRIVATE-DISCARD-2"];
  const def = game.structured_cards.find((c: Data) => c.name === name);
  red.hand = [def ? new Card(name, def.type, def.resources) : game._make_support_card(name)];
  target.faction_id = "hong_kong";
  target.organizations = { 天津: 1 };
  target.hand = hand.map((card) => new Card(card, "command"));
  third.hand = [];
  if (key.startsWith("era_")) game.era_engine.activate_era("hong_kong");
  const actor = connect("a"),
    owner = connect("b"),
    peer = connect("c");
  actor.message({ ...play, target_player_id: "b" });
  // Optional costs and target menus come first.
  for (let step = 0; step < 3 && actor.last().pending_choice?.player_id === "a"; step++) {
    const { choice_id, targets } = actor.last().pending_choice;
    const index = Math.max(0, targets.findIndex((t: Data) => (t.player_id ?? t.id) === "b"));
    actor.message({ action: "resolve_choice", choice_id, index });
  }
  const { choice_id, ...choice } = owner.last().pending_choice;
  expect(choice).toMatchObject({ choice_key: key, player_id: "b", cards: hand });
  // Rejections and reconnects resend the whole view.
  actor.message({ action: "resolve_choice", choice_id: "guess", index: 0 });
  peer.message(advance);
  expect([actor.last().error, peer.last().error]).toEqual([expect.any(String), expect.any(String)]);
  const seats = [actor, peer, connect("a"), connect("c")];
  for (const seat of seats) {
    expect(seat.last().pending_choice).toMatchObject({ choice_key: key, player_id: "b", choice_id: null, cards: [] });
    expect(JSON.stringify(seat.messages)).not.toContain("PRIVATE-");
  }

  owner.message({ action: "resolve_choice", choice_id, index: count > 1 ? [0, 2] : 0 });
  expect(owner.last().error).toBeUndefined();
  for (const seat of seats) {
    expect(seat.last().players[1].discard_pile).toEqual([hand[0], hand[2]].slice(0, count));
    expect(JSON.stringify(seat.messages)).not.toContain("PRIVATE-KEPT");
  }
});

function securityGame(mixed = false) {
  const seats: [string, string][] = [
    ["red", "Red"],
    ["m", "Mongol"],
  ];
  if (mixed) seats.push(["b", "Betty"]);
  const game = new Game(
    seats,
    "sample_53",
    { red: "red_army", m: "mongol", b: "taiwan_green" },
    new GameRandom(57),
    { red: "北京", b: "臺北" },
  );
  const idle = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [idle, idle];
  expect(game.set_base_choice("m", "烏蘭巴托")).toEqual({ success: true });
  game.current_player_index = 0;
  game.purchase_area = [];
  game.purchase_deck.draw_pile = [];
  for (const player of game.players) {
    player.hand = [];
    player.moves_left = 0;
    player.resources = { money: 0, propaganda: 0 };
  }
  game.players[1].organizations.天津 = 1;
  if (mixed) Object.assign(game.players[2].organizations, { 石家莊: 1, 濟南: 1 });
  return game;
}

function securityAI(game: Game) {
  game.ai_red_army_player_id = "red";
  let room = new Session(game, livePresentation, vi.fn());
  // Restore before every delivery, including between declaration and payment.
  return function step() {
    const deadline = room.deadline!;
    expect(deadline).toEqual({
      kind: "ai",
      key: "red",
      revision: room.revision,
      at: 1000 + 3000 * room.revision,
    });
    room = Session.restore(JSON.parse(JSON.stringify(room.save())), livePresentation, vi.fn());
    vi.setSystemTime(deadline.at);
    room.fire(deadline);
    room.fire(deadline);
    expect(room.revision).toBe(deadline.revision + 1);
    expect(room.game.ai_red_army_status.state).toBe("idle");
    return room;
  };
}

function expectHandoff(room: Session) {
  expect(room.game.current_player().id).toBe("m");
  expect(room.game.turn).toBe(2);
  expect(room.game.pending_choice).toBeNull();
  expect(room.deadline).toBeNull();
}

it("rejects an unaffordable 國安部 before prompting a human opponent for a reaction", () => {
  const game = securityGame();
  game.players[1].hand = [new Card("爆料黑幕", "action")];
  const { room, connect } = sessionFixture(game);
  const red = connect("red");
  const rival = connect("m");
  const before = room.save();
  red.message({ action: "faction_action", name: "國安部", target_player_id: "m" });
  expect(red.last()).toMatchObject({
    error: expect.stringContaining("沒有可以瓦解"),
    red_army_state_security_targets: [],
  });
  expect(rival.messages).toHaveLength(1);
  expect(rival.last()).not.toHaveProperty("red_army_state_security_targets");
  expect(room.save()).toStrictEqual(before);
});

it("takes 政工部 instead of an unpayable 天津 choice and hands off on the next tick", () => {
  const game = securityGame();
  const step = securityAI(game);
  const first = step();
  expect(first.game.pending_choice).toBeNull();
  expect(first.game.turn_log.red_army_targeted_actions).toEqual({ "政工部:m": true });
  expect(first.game.players[1].deck.draw_pile.at(-1)?.name).toBe("內鬥");
  const done = step();
  expect(done.game.players[1].organizations.天津).toBe(1);
  expectHandoff(done);
});

it("legally cancels a restored, now unpayable 國安部 offer before choosing another action", () => {
  const game = securityGame();
  const red = game.players[0];
  // Reproduce the pending offer written by the old engine, before the AI answered.
  red.hand = [new Card("追隨者", "propaganda")];
  expect(game._activated_faction_action(red, "國安部")).toEqual({ pending_choice: true });
  red.hand = [];
  const step = securityAI(game);
  const cancelled = step();
  expect(cancelled.game.pending_choice).toBeNull();
  expect(cancelled.game.turn_log.red_army_action_count).toBe(0);
  expect(cancelled.game.action_log.at(-1)).toContain("取消了 國安部");
  expect(step().game.turn_log.red_army_targeted_actions).toEqual({ "政工部:m": true });
  const done = step();
  expect(done.game.players[1].organizations.天津).toBe(1);
  expect(done.game.players[0].deck.discard_pile).toEqual([]);
  expectHandoff(done);
});

it("resumes only a known stalled legacy 國安部 offer and cancels via ordinary dispatch", () => {
  const game = securityGame();
  const red = game.players[0];
  game.ai_red_army_player_id = red.id;
  game.ai_red_army_status = { state: "stalled", last_run_status: "blocked_retry_exhausted", steps_taken: 0 };
  const save = () => new Session(game, livePresentation, vi.fn()).save();
  const unrelated = save();
  expect(Session.restore(unrelated, livePresentation, vi.fn()).deadline).toBeNull();
  red.hand = [new Card("追隨者", "propaganda")];
  expect(game._activated_faction_action(red, "國安部")).toEqual({ pending_choice: true });
  expect(Session.restore(save(), livePresentation, vi.fn()).deadline).toBeNull();
  red.hand = [];
  const blocked = save();
  expect(blocked.deadline).toBeNull();
  const room = Session.restore(blocked, livePresentation, vi.fn());
  const deadline = room.deadline!;
  expect(deadline).toEqual({ kind: "ai", key: red.id, revision: 0, at: Date.now() });
  expect(room.game.pending_choice?.choice_id).toBe(game.pending_choice?.choice_id);
  room.fire(deadline);
  room.fire(deadline);
  expect(room.revision).toBe(1);
  expect(room.game.action_log.at(-1)).toContain("取消了 國安部");
  expect(room.game.players[1].organizations.天津).toBe(1);
  expect(room.game.turn_log.red_army_action_count).toBe(0);
  expect(room.deadline?.revision).toBe(1);
});

it("resumes an exhausted legacy 國安部 decision with a remaining legal target", () => {
  const game = securityGame(true);
  const red = game.players[0];
  game.ai_red_army_player_id = red.id;
  red.hand = [new Card("追隨者", "propaganda")];
  expect(game._activated_faction_action(red, "國安部")).toEqual({ pending_choice: true });
  expect(game.pending_choice?.targets.map((t: { town: string }) => t.town)).toEqual(["天津", "石家莊"]);
  red.hand = [];
  game.ai_red_army_status = { state: "stalled", last_run_status: "blocked_retry_exhausted", steps_taken: 0 };
  const save = new Session(game, livePresentation, vi.fn()).save();
  expect(save.deadline).toBeNull();
  const room = Session.restore(save, livePresentation, vi.fn());
  const wake = room.deadline!;
  expect(wake).toMatchObject({ kind: "ai", revision: 0 });
  room.fire(wake);
  room.fire(wake);
  expect(room.revision).toBe(1);
  expect(room.game.pending_choice).toBeNull();
  expect(room.game.turn_log.red_army_targeted_actions).toEqual({ "國安部:b": true });
  expect(room.game.players[1].organizations.天津).toBe(1);
  expect(room.game.players[2].organizations.石家莊).toBeUndefined();
  expect(room.deadline?.revision).toBe(1);
});

it("announces and dissolves only the payable, in-range target in a mixed 國安部 menu", () => {
  const game = securityGame(true);
  const view = game.project("red");
  expect(view.red_army_state_security_targets).toEqual([{ player_id: "b", town: "石家莊" }]);
  const { factions, cardPresentation } = livePresentation;
  expect(candidates(view, "red", factions, cardPresentation.cards)[0]).toEqual({
    action: "faction_action",
    name: "國安部",
    target_player_id: "b",
  });
  const step = securityAI(game);
  const first = step();
  expect(first.game.project("red").pending_choice?.targets).toMatchObject([{ player_id: "b", town: "石家莊" }]);
  expect(first.game.project("m").pending_choice).toMatchObject({ choice_id: null, targets: [] });
  const paid = step();
  expect(paid.game.turn_log.red_army_targeted_actions).toEqual({ "國安部:b": true });
  expect(paid.game.players[0].deck.discard_pile).toEqual([]);
  expect(paid.game.players[1].organizations.天津).toBe(1);
  expect(paid.game.players[2].organizations).toEqual({ 臺北: 1, 濟南: 1 });
  expect(step().game.turn_log.red_army_action_count).toBe(2);
  expectHandoff(step());
});

it("charges exactly one card for 盟旗學校 and credits only Mongolia on actual dissolution", () => {
  const game = securityGame();
  game.current_event = game._event_by_name("national_people_congress");
  game.event_progress = game._new_event_progress(game.current_event);
  const cost = new Card("追隨者", "propaganda", { propaganda: 1 });
  game.players[0].hand = [cost];
  const step = securityAI(game);
  const opened = step();
  const choice = opened.game.project("red").pending_choice!;
  expect(choice).toMatchObject({
    player_id: "red",
    choice_key: "red_army_state_security_target",
    choice_id: expect.any(String),
    targets: [{ player_id: "m", town: "天津" }],
  });
  expect(opened.game.players[0].hand).toEqual([cost]);
  expect(opened.game.event_progress.completed_player_ids).toEqual([]);
  const paid = step();
  expect(paid.game.players[0].hand).toEqual([]);
  expect(paid.game.players[0].deck.discard_pile).toEqual([cost]);
  expect(paid.game.players[1].organizations).toEqual({ 烏蘭巴托: 1 });
  expect(paid.game.turn_log.red_army_action_count).toBe(1);
  expect(paid.game.event_progress).toMatchObject({
    completed_player_ids: ["m"],
    player_progress: { m: { count: 1, met: true, result: null } },
    settled: false,
  });
  expect(paid.game.pending_choice).toBeNull();
  expectHandoff(step());
});

it("rechecks 盟旗學校 at submission and commits neither stale nor unpaid choices", () => {
  const game = securityGame();
  game.players[0].hand = [new Card("追隨者", "propaganda")];
  const { room, connect } = sessionFixture(game);
  const red = connect("red");
  red.message({ action: "faction_action", name: "國安部" });
  const answer = { action: "resolve_choice", index: 0 };
  const choice_id = red.last().pending_choice.choice_id;
  expect(choice_id).toBeTruthy();
  red.message(answer);
  expect(red.last().error).toBe("Invalid action");
  red.message({ ...answer, choice_id: "stale" });
  expect(red.last().error).toBe("Stale pending choice");
  expect(room.revision).toBe(1);
  // Simulate an old offer made before the payment check.
  room.game.players[0].hand = [];
  const before = room.save();
  red.message({ ...answer, choice_id });
  expect(red.last().error).toContain("盟旗學校");
  expect(room.save()).toStrictEqual(before);
  red.message({ action: "cancel_choice", choice_id });
  expect(room.game.pending_choice).toBeNull();
  expect(room.game.players[1].organizations.天津).toBe(1);
  expect(room.game.turn_log.red_army_action_count).toBe(0);
});

it("restores an AI reaction ID only for its owner and never submits without it", () => {
  const { room, connect } = fixture(true);
  room.game.current_player_index = 1;
  room.game.players[1].hand = [new Card("領導", "command")];
  room.game.players[0].hand = [new Card("爆料黑幕", "action")];
  const actor = connect("b");
  actor.message(play);
  const id = room.game.project("a").pending_choice!.choice_id;
  expect(id).toBeTruthy();
  expect(actor.last().pending_choice.choice_id).toBeNull();
  const valid = restart(room);
  expect(valid.game.project("a").pending_choice!.choice_id).toBe(id);
  valid.fire(valid.deadline!);
  expect(valid.revision).toBe(2);
  expect(valid.game.pending_choice).toBeNull();
  expect(valid.game.current_player().id).toBe("b");
  expect(valid.deadline).toBeNull();

  // Only a malformed save, not the engine's setter, can omit the owner's ID.
  room.game.pending_choice!.choice_id = null;
  const malformed = restart(room);
  const before = snapshot(malformed.game);
  malformed.fire(malformed.deadline!);
  expect(malformed.revision).toBe(1);
  expect(snapshot(malformed.game)).toStrictEqual(before);
  expect(malformed.deadline).toBeNull();
});

it("dispatches the concrete 北京 option in a synthetic restored AI base selection", () => {
  const { room } = fixture(true);
  const game = room.game;
  game.game_phase = "base_selection";
  game.players[0].base = null;
  game.players[0].organizations = {};
  game.pending_base_choices = { a: { labels: ["北京"], resolved: { 北京: ["北京"] } } };
  expect(game.set_base_choice("a", "北京", "wrong")).toEqual({ error: "Invalid base option" });
  expect(game.set_base_choice("a", "天津", "北京")).toEqual({ error: "Invalid base choice" });
  const restored = restart(room);
  restored.fire(restored.deadline!);
  expect(restored.revision).toBe(1);
  expect(restored.game.players[0]).toMatchObject({ base: "北京", organizations: { 北京: 1 } });
  expect(restored.game.game_phase).toBe("main");
  expect(restored.game.pending_base_choices).toEqual({});
  expect(restored.game.current_player().id).toBe("b");
  expect(restored.deadline).toBeNull();
});

it("resolves a mandatory two-card event discard and schedules the next AI decision", () => {
  const { room, fire, next } = fixture(true);
  const red = room.game.players[0];
  red.hand.push(
    new Card("樂捐者", "money", { money: 1 }),
    new Card("追隨者", "propaganda", { propaganda: 1 }),
  );
  const keep = red.hand[2].cardInstanceId;
  room.game._apply_event_effect_discard_self(red, 2, "failure");
  expect(room.game.project(red.id).pending_choice).toMatchObject({ count: 2, min_count: null });

  fire();
  expect(room.game.pending_choice).toBeNull();
  expect(room.game.players[0].hand.map((card) => card.cardInstanceId)).toEqual([keep]);
  expect(next()?.at).toBe(Date.now() + 3000);
});

it("disposing a room cancels the pending deadline and invalidates all clients", () => {
  const { room, connect, next } = fixture();
  const actor = connect("a");
  actor.message(play);
  const stale = next()!;
  room.dispose();
  vi.setSystemTime(stale.at);
  room.fire(stale);
  actor.message(advance);
  expect(room.revision).toBe(1);
  expect(next()).toBeNull();
  expect(room.connect("a", vi.fn())).toBeNull();
});

it("keeps the reaction clock through hold changes and ignores an older revision of the same event", () => {
  const { room, connect } = fixture();
  room.game.ai_red_army_player_id = "c";
  connect("a").message(play);
  const queued = room.deadline!;
  vi.setSystemTime(6000);
  const resumed = restart(room);
  resumed.connect("b", vi.fn(), "map")!.message(hold);
  expect(resumed.deadline).toEqual({ ...queued, revision: 2 });
  vi.setSystemTime(12000);
  resumed.fire(queued);
  expect(resumed.revision).toBe(2);
  resumed.fire(resumed.deadline!);
  expect(resumed.deadline).toMatchObject({ kind: "ai", key: "c", revision: 3 });
  const delayed = restart(resumed);
  vi.setSystemTime(25000);
  delayed.fire(resumed.deadline!);
  expect(delayed.revision).toBe(4);
  expect(delayed.game.pending_choice).toBeNull();
  expect(delayed.game.action_log.filter((line) => line.includes("timed out"))).toHaveLength(1);
});

it("settles a tied AI reaction timeout before any AI decision and schedules the next responder", () => {
  const { room } = fixture();
  room.game.ai_red_army_player_id = "b";
  const saved = room.save();
  saved.nextDecision = Date.now() + 10000;
  const candidate = Session.restore(saved, presentation, vi.fn());
  candidate.connect("a", vi.fn())!.message(play);
  const tied = candidate.deadline!;
  expect(tied).toMatchObject({ kind: "reaction", at: saved.nextDecision });
  vi.setSystemTime(tied.at);
  const resumed = restart(candidate);
  resumed.fire(tied);
  resumed.fire({ ...tied, kind: "ai", key: "b" });
  expect(resumed.revision).toBe(2);
  expect(resumed.game.pending_choice?.player_id).toBe("c");
  expect(resumed.deadline).toMatchObject({ kind: "reaction", at: 21000 });
});

it.each(["confirm", "timeout", "reconcile"])(
  "restores AI pacing, same-seat display holds and the absolute ACK clock: %s",
  (release) => {
    const { room, fire } = fixture(true);
    room.connect("b", vi.fn(), "main")!.message(hold);
    room.connect("b", vi.fn(), "map")!.message(hold);
    fire();
    const step = room.deadline!;
    expect(step).toEqual({ kind: "ai", key: "a", revision: 2, at: 4000 });

    vi.setSystemTime(3000);
    const paced = restart(room);
    const send = vi.fn();
    paced.connect("b", send, "map", true);
    paced.reconcile(new Set(["map"]));
    expect(paced.save().holds).toEqual(["map"]);
    paced.fire(step);
    expect(send).not.toHaveBeenCalled();
    expect(paced.deadline).toEqual(step);
    vi.setSystemTime(4000);
    paced.fire(step);
    expect(send).toHaveBeenCalledTimes(1);
    const waiting = paced.deadline!;
    expect(waiting).toEqual({ kind: "ack", key: "a", revision: 3, at: 14000 });

    vi.setSystemTime(6500);
    const resumed = restart(paced);
    const newTab = vi.fn();
    resumed.connect("b", newTab, "new");
    expect(newTab.mock.calls[0][0].ai_red_army).toMatchObject({
      public_hold: true,
      public_report: room.game.ai_red_army_public_report,
      awaiting_ack: { turn: 1, timeout_seconds: 10 },
    });
    if (release === "reconcile") {
      resumed.reconcile(new Set(["new"]));
      expect(resumed.save().holds).toEqual([]);
      expect(resumed.game.ai_red_army_ack).toBeNull();
      expect(newTab.mock.calls.at(-1)![0].ai_red_army.public_hold).toBe(false);
    } else {
      const old = resumed.connect("b", vi.fn(), "map", true)!;
      const display = resumed.connect("b", vi.fn(), "map", true)!;
      old.close();
      old.message(ack);
      resumed.reconcile(new Set(["map", "new"]));
      expect(resumed.deadline).toEqual(waiting);
      if (release === "confirm") display.message(ack);
    }

    const ready = restart(resumed);
    if (release !== "timeout") {
      expect(ready.deadline!.kind).toBe("ai");
      expect(ready.deadline!.at).toBeLessThanOrEqual(Date.now());
      ready.fire(ready.deadline!);
    }
    vi.setSystemTime(20000);
    ready.fire(waiting);
    const finished = restart(ready);
    finished.fire(waiting);
    expect(finished.game.current_player().id).toBe("b");
    expect(finished.game.turn).toBe(2);
    expect(finished.revision).toBe(release === "timeout" ? 4 : 5);
    expect(finished.deadline).toBeNull();
  },
);

it.each(["confirm", "timeout", "disconnect"])(
  "paces AI actions and releases the public display only once: %s",
  (release) => {
    const { room, connect, next, fire } = fixture(true);
    const display = connect("b"),
      other = connect("c");
    expect(room.connect("a", vi.fn())).toBeNull();
    display.message(hold);
    other.message(hold);
    display.message(ack);
    const initial = next()!;
    fire();
    expect(room.game.players[0].hand).toHaveLength(0);
    expect(next()!.at - Date.now()).toBe(3000);
    expect(display.last().ai_red_army.public_report.steps).toHaveLength(1);
    expect(JSON.stringify(display.last().ai_red_army.public_report)).not.toContain("cardInstanceId");
    room.fire(initial);
    fire();
    expect(display.last().ai_red_army.awaiting_ack).toEqual({ turn: 1, timeout_seconds: 10 });
    expect(room.game.current_player().id).toBe("a");
    const waiting = next()!;
    expect(waiting.at - Date.now()).toBe(10000);
    other.close();
    vi.setSystemTime(Date.now() + 1500);
    const reconnected = connect("c");
    expect(reconnected.last().ai_red_army.awaiting_ack).toEqual({ turn: 1, timeout_seconds: 10 });
    reconnected.message(hold);
    expect(next()!.at).toBe(waiting.at);
    reconnected.close();
    expect(next()!.at).toBe(waiting.at);
    if (release === "confirm") {
      display.message(ack);
      display.message(ack);
    } else if (release === "disconnect") display.close();
    if (release !== "timeout") expect(next()!.at).toBeLessThanOrEqual(Date.now());
    const final = next()!;
    fire();
    expect(room.game.current_player().id).toBe("b");
    const revision = room.revision;
    room.fire(final);
    room.fire(waiting);
    expect(room.revision).toBe(revision);
    expect(room.game.turn).toBe(2);
    room.dispose();
    expect(next()).toBeNull();
  },
);
