import { once } from "node:events";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { LocalBackend, presentation } from "../../apps/local/backend.ts";
import { startServer } from "../../apps/local/server.ts";
import * as ai from "../ai/index.ts";
import type { Data } from "../engine/collections.ts";
import { Game } from "../engine/game.ts";
import { Card } from "../engine/models.ts";
import { GameRandom } from "../engine/random.ts";
import { Session } from "./session.ts";

const hold = { action: "ai_public_hold", enabled: true };
const advance = { action: "advance" };
const ack = { action: "ack_ai_red_army" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function localRoom() {
  const backend = new LocalBackend();
  const server = await startServer(0, backend);
  onTestFinished(async () => {
    await server[Symbol.asyncDispose]();
    backend.dispose();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const origin = `http://127.0.0.1:${address.port}`;
  async function post(path: string, body: Data): Promise<Data> {
    const response = await fetch(origin + path, { method: "POST", body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return response.json();
  }
  const { game_id, host_id, resume_token } = await post("/create", { name: "Host" });
  const host = { game_id, player_id: host_id, resume_token };
  const lobby = async (): Promise<Data> => (await fetch(`${origin}/lobby/${game_id}`)).json();
  return { post, lobby, host, game_id, port: address.port };
}

it("publishes only host-approved toggle changes and frees the fourth human seat when AI is disabled", async () => {
  const { post, host, game_id, lobby } = await localRoom();
  const guest = await post("/join", { game_id, name: "Guest" });
  expect(guest.resumed).toBe(false);
  const initial = await lobby();
  expect(initial.ai_red_army).toBe(false);
  expect(await post("/ai-red-army", { game_id, ...guest, enabled: true })).toEqual({
    error: "Only host can change AI Red Army setting",
  });
  expect(await lobby()).toEqual(initial);
  for (const enabled of ["yes", 1, "true", null, [], {}]) {
    expect(await post("/ai-red-army", { ...host, enabled })).toEqual({ error: "Invalid value" });
    expect(await lobby()).toEqual(initial);
  }
  expect(await post("/ai-red-army", { ...host, enabled: true })).toEqual({ success: true, ai_red_army: true });
  expect((await lobby()).ai_red_army).toBe(true);
  expect(await post("/join", { game_id, name: "Third" })).toMatchObject({ resumed: false });
  const full = await lobby();
  expect(full.count).toBe(3);
  expect(full.required_faction_by_player).toEqual({});
  expect(await post("/join", { game_id, name: "Fourth" })).toEqual({ error: "Room full" });
  expect(await lobby()).toEqual(full);
  expect(await post("/ai-red-army", { ...host, enabled: false })).toEqual({ success: true, ai_red_army: false });
  expect(await lobby()).toEqual({ ...full, ai_red_army: false });
  const fourth = await post("/join", { game_id, name: "Fourth" });
  expect(fourth.resumed).toBe(false);
  expect((await lobby()).required_faction_by_player).toEqual({ [fourth.player_id]: "red_army" });
});

// Defer Mongolia's base so the opening event can be fixed before the first draw.
function quietTable(game: Game) {
  expect(game.game_phase).toBe("base_selection");
  const quiet = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [quiet, quiet];
  game.purchase_area = [];
  game.purchase_deck.draw_pile = [];
  for (const player of game.players) {
    player.hand = [];
    player.deck.draw_pile = Array.from({ length: 6 }, () => new Card("追隨者", "propaganda", { propaganda: 1 }));
  }
}

async function startSolo() {
  const { post, lobby, host, game_id, port } = await localRoom();
  expect((await post("/ai-red-army", { ...host, enabled: true })).success).toBe(true);
  expect((await post("/choose-faction", { ...host, faction_id: "mongol" })).success).toBe(true);
  expect((await post("/ready", { ...host, ready: true })).success).toBe(true);
  const start = vi.spyOn(Session, "start");
  expect((await post("/start", host)).success).toBe(true);
  // Observe the actual Session returned to LocalBackend without replacing its timer or dispatch.
  const room: Session = start.mock.results[0].value;
  const url = `ws://127.0.0.1:${port}/ws/${game_id}/`;
  return { room, post, lobby, host, url, red: `ai-red-army-${game_id}` };
}

it("keeps the virtual player out of the human lobby and sends no game view to its WebSocket", async () => {
  const { room, post, lobby, host, url, red } = await startSolo();
  expect(room.game.players[1]).toMatchObject({ id: red, faction_id: "red_army" });
  expect(await post("/ai-red-army", { ...host, enabled: false })).toEqual({ error: "Game already started" });
  expect(await lobby()).toMatchObject({ started: true, ai_red_army: true, players: [[host.player_id, "Host"]] });
  for (const token of [undefined, host.resume_token]) {
    const ws = new WebSocket(url + red, token);
    const messages: Data[] = [];
    ws.onmessage = (event) => messages.push(JSON.parse(event.data));
    const [closed] = await once(ws, "close");
    expect(closed.code).toBe(1008);
    expect(messages).toEqual([{ error: "Resume authentication failed" }]);
  }
});

it.each(["ack", "timeout"])("releases the AI report on the turn-ending WebSocket: %s", async (release) => {
  const { room, host, url, red } = await startSolo();
  quietTable(room.game);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const ws = new WebSocket(url + host.player_id, host.resume_token);
  async function receive(): Promise<Data> {
    const [event] = await once(ws, "message");
    const view = JSON.parse(event.data);
    expect(view.error).toBeUndefined();
    return view;
  }
  expect((await receive()).game_phase).toBe("base_selection");
  ws.send(JSON.stringify({ action: "set_base", town: "烏蘭巴托" }));
  expect((await receive()).current_player_id).toBe(host.player_id);
  ws.send(JSON.stringify(hold));
  expect((await receive()).ai_red_army.public_hold).toBe(true);
  expect(room.deadline).toBeNull();
  ws.send(JSON.stringify(advance));
  expect(await receive()).toMatchObject({ current_player_id: red, ai_red_army: { awaiting_ack: null } });
  vi.advanceTimersByTime(0);
  expect(await receive()).toMatchObject({
    current_player_id: red,
    ai_red_army: { awaiting_ack: null, status: { state: "idle", steps_taken: 1 } },
    last_action_result: { name: "政工部" },
  });
  vi.advanceTimersByTime(3000);
  expect(await receive()).toMatchObject({
    current_player_id: red,
    ai_red_army: { awaiting_ack: { turn: 1, timeout_seconds: 10 } },
  });
  const waiting = Date.now();
  let handoff: Data;
  if (release === "ack") {
    ws.send(JSON.stringify(ack));
    handoff = await receive();
    expect(handoff.ai_red_army.awaiting_ack).toBeNull();
    if (handoff.current_player_id === red) {
      vi.advanceTimersByTime(0);
      handoff = await receive();
    }
  } else {
    vi.advanceTimersByTime(9999);
    expect(room.game.current_player().id).toBe(red);
    expect(room.deadline?.kind).toBe("ack");
    vi.advanceTimersByTime(1);
    handoff = await receive();
  }
  expect(handoff).toMatchObject({ turn: 2, current_player_id: host.player_id, ai_red_army: { awaiting_ack: null } });
  expect(room.deadline).toBeNull();
  expect(Date.now() - waiting).toBe(release === "ack" ? 0 : 10000);
  ws.close();
});

function redTurn() {
  vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
  const game = new Game(
    [["m", "Mongol"], ["red", "Red"]],
    "sample_53",
    { m: "mongol", red: "red_army" },
    new GameRandom(57),
    { red: "北京" },
  );
  quietTable(game);
  expect(game.set_base_choice("m", "烏蘭巴托")).toEqual({ success: true });
  game.current_player_index = 1;
  game.ai_red_army_player_id = "red";
  game.turn_log.red_army_action_count = 1;
  return game;
}

function observe(game: Game) {
  const room = new Session(game, presentation, vi.fn());
  let view: Data;
  const display = room.connect("m", (data) => { view = structuredClone(data); })!;
  function step() {
    const next = room.deadline!;
    expect(next?.kind).toBe("ai");
    vi.setSystemTime(Math.max(Date.now(), next.at));
    room.fire(next);
    return view;
  }
  return { room, display, step, last: () => view };
}

it("reports only new public lines and exact Red resource changes, restarting the sequence next round", () => {
  const game = redTurn();
  game.turn_phase = "event";
  const [human, red] = game.players;
  red.hand = [new Card("合作談判", "command"), new Card("樂捐者", "money", { money: 1 })];
  human.deck.draw_pile.push(new Card("內應間諜", "command"));
  const { room, display, step, last } = observe(game);
  display.message(hold);
  const phase = step();
  expect(phase).toMatchObject({ turn_phase: "action", ai_red_army: { public_hold: true, awaiting_ack: null } });
  expect(phase.ai_red_army).not.toHaveProperty("public_report");

  const shared = step();
  expect(shared.action_log.join("\n")).toContain("Mongol抽到：內應間諜");
  expect(shared.players[1].hand).toEqual(["未知手牌", "未知手牌"]);
  expect(room.game.players[1].hand.map((card) => card.name)).toEqual(["樂捐者", "追隨者"]);
  const first = {
    seq: 1,
    lines: ["[Turn 1] Red 與 Mongol 因合作談判各抽了 1 張牌", "[Turn 1] Red played 合作談判"],
    resources: { money: 0, propaganda: 2 },
    delta: { money: 0, propaganda: 2 },
  };
  expect(room.game.players[1].resources).toEqual(first.resources);
  expect(shared.ai_red_army.public_report).toStrictEqual({
    turn: 1, actor_name: "Red", next_seq: 2, steps: [first],
  });
  const second = {
    seq: 2, lines: ["[Turn 1] Red played 樂捐者 as resource"],
    resources: { money: 1, propaganda: 2 },
    delta: { money: 1, propaganda: 0 },
  };
  expect(step().ai_red_army.public_report).toStrictEqual({
    turn: 1, actor_name: "Red", next_seq: 3, steps: [first, second],
  });
  expect(room.game.players[1].resources).toEqual(second.resources);
  const third = {
    seq: 3, lines: ["[Turn 1] Red played 追隨者 as resource"],
    resources: { money: 1, propaganda: 3 },
    delta: { money: 0, propaganda: 1 },
  };
  expect(step().ai_red_army.public_report).toStrictEqual({
    turn: 1, actor_name: "Red", next_seq: 4, steps: [first, second, third],
  });
  expect(room.game.players[1].resources).toEqual(third.resources);
  expect(last().ai_red_army.awaiting_ack).toBeNull();
  expect(step().ai_red_army.awaiting_ack).toEqual({ turn: 1, timeout_seconds: 10 });
  display.message({ action: "ai_public_hold", enabled: false });
  expect(last().ai_red_army.awaiting_ack).toBeNull();
  expect(step()).toMatchObject({ turn: 2, current_player_id: "m" });
  display.message(advance);
  expect(step().ai_red_army.public_report).toMatchObject({
    turn: 2, actor_name: "Red", next_seq: 2, steps: [{ seq: 1, lines: [expect.stringMatching(/^\[Turn 2\]/)] }],
  });
});

it("omits even a saved report and ignores hold requests when Red is human", () => {
  const game = redTurn();
  game.ai_red_army_public_report = { turn: 1, actor_name: "Red", next_seq: 1, steps: [] };
  game.ai_red_army_player_id = null;
  const { room, display, last } = observe(game);
  display.message(hold);
  expect(last().ai_red_army).toStrictEqual({ enabled: false, player_id: null, status: { state: "idle" } });
  expect(room.deadline).toBeNull();
  expect(room.revision).toBe(0);
  room.connect("red", vi.fn())!.message(advance);
  expect(last()).toMatchObject({ turn: 2, current_player_id: "m" });
});

it("keeps the newest 40 steps and 12 lines per step, clipping each line at 200 characters", () => {
  const game = redTurn();
  game.players[1].hand = [new Card("樂捐者", "money", { money: 1 })];
  const zero = { money: 0, propaganda: 0 };
  const steps = Array.from({ length: 40 }, (_, i) => ({
    seq: i + 1, lines: [`[Turn 1] action ${i}`], resources: zero, delta: zero,
  }));
  game.ai_red_army_public_report = { turn: 1, actor_name: "Red", next_seq: 41, steps };
  const lines = Array.from({ length: 16 }, (_, i) => `[Turn 1] ${i} ${"字".repeat(201)}`);
  vi.spyOn(Game.prototype, "public_action_log_since").mockReturnValueOnce(lines);
  const { step } = observe(game);
  const report = step().ai_red_army.public_report;
  expect(report.next_seq).toBe(42);
  expect(report.steps.slice(0, -1)).toEqual(steps.slice(1));
  expect(report.steps.at(-1)).toMatchObject({ seq: 41, lines: lines.slice(-12).map((line) => line.slice(0, 200)) });
});

it("commits the AI action even if the display cannot read its public log", () => {
  const game = redTurn();
  game.players[1].hand = [new Card("樂捐者", "money", { money: 1 })];
  const { room, step } = observe(game);
  vi.spyOn(Game.prototype, "public_action_log_since").mockImplementation(() => {
    throw new Error("report failed");
  });
  const view = step();
  expect(view.ai_red_army).not.toHaveProperty("public_report");
  expect({ status: view.ai_red_army.status, log: view.action_log.at(-1), money: room.game.players[1].resources.money })
    .toMatchObject({
      status: { state: "idle", steps_taken: 1 },
      log: "[Turn 1] Red played 樂捐者 as resource",
      money: 1,
    });
  expect(step().current_player_id).toBe("m");
});

it.each([1000, 3500])("counts a human's %i ms reaction toward the AI cooldown", (elapsed) => {
  const game = redTurn();
  game.players[0].hand = [new Card("爆料黑幕", "action")];
  game.players[1].hand = [new Card("領導", "command")];
  const { room, display, step, last } = observe(game);
  const pending = step().pending_choice;
  expect(pending).toMatchObject({ player_id: "m", type: "reaction_choice", choice_id: expect.any(String) });
  const start = Date.now();
  expect(room.deadline).toMatchObject({ kind: "reaction", at: start + 10000 });
  vi.setSystemTime(start + elapsed);
  display.message({ action: "resolve_choice", choice_id: pending.choice_id, index: 0 });
  expect(last().pending_choice).toBeNull();
  expect(room.game.players[1].hand.map((card) => card.name)).toEqual(["追隨者"]);
  const next = room.deadline!;
  expect(next.kind).toBe("ai");
  if (elapsed < 3000) {
    const before = room.save();
    vi.setSystemTime(start + 2999);
    room.fire(next);
    expect(room.save()).toStrictEqual(before);
    vi.setSystemTime(start + 3000);
  }
  room.fire(next);
  expect(room.game.players[1].resources.propaganda).toBe(1);
  expect(room.deadline?.at).toBe(Date.now() + 3000);
});

it("retries rejected candidates in the same tick and stops waking the room after three rejections", () => {
  const game = redTurn();
  game.players[1].hand = Array.from({ length: 4 }, () => new Card("追隨者", "propaganda", { propaganda: 1 }));
  const { room, step } = observe(game);
  const play = vi.spyOn(Game.prototype, "play_card").mockReturnValueOnce({ error: "rejected" });
  expect(step().ai_red_army.status).toMatchObject({ state: "idle", steps_taken: 1 });
  expect(play).toHaveBeenCalledTimes(2);
  expect(room.game.players[1].resources.propaganda).toBe(1);
  expect(room.deadline?.at).toBe(Date.now() + 3000);
  const cooldown = room.save().nextDecision;
  play.mockClear().mockReturnValue({ error: "rejected" });
  const blocked = step();
  expect(play).toHaveBeenCalledTimes(3);
  expect(blocked.ai_red_army.status).toMatchObject({ state: "stalled", last_run_status: "blocked_retry_exhausted" });
  expect(room.game.players[1].hand).toHaveLength(3);
  expect(room.save().nextDecision).toBe(cooldown);
  expect(room.deadline).toBeNull();
});

it("isolates a policy exception and lets the next state change wake Red again", () => {
  const game = redTurn();
  game.players[1].hand = [new Card("樂捐者", "money", { money: 1 })];
  const { room, display, step, last } = observe(game);
  vi.spyOn(ai, "candidates").mockImplementationOnce(() => {
    throw new Error("policy failed");
  });
  expect.soft(step).not.toThrow();
  expect.soft(last().ai_red_army.status.state).toBe("error");
  expect.soft(room.deadline).toBeNull();
  display.message(hold);
  expect(step().ai_red_army.status).toMatchObject({ state: "idle", steps_taken: 1 });
  expect(room.game.players[1].resources.money).toBe(1);
});

it("waits three seconds after a slow broadcast before the next AI action", () => {
  const game = redTurn();
  game.players[1].hand = [new Card("追隨者", "propaganda", { propaganda: 1 })];
  const { room, step } = observe(game);
  room.connect("m", (view) => {
    if (view.revision === 1) vi.setSystemTime(Date.now() + 4000);
  });
  step();
  const sent = Date.now();
  vi.setSystemTime(sent + 2999);
  room.fire(room.deadline!);
  expect(room.game.current_player().id).toBe("red");
  vi.setSystemTime(sent + 3000);
  room.fire(room.deadline!);
  expect(room.game.current_player().id).toBe("m");
});

it.each(["broadcast", "cooldown"])("rejects reentrant and disposed AI wakes during %s", (when) => {
  const game = redTurn();
  game.players[1].hand = [new Card("樂捐者", "money", { money: 1 })];
  const { room, step } = observe(game);
  const original = room.deadline!;
  room.connect("m", (view) => {
    if (view.revision !== 1) return;
    room.fire(original);
    if (when === "broadcast") room.dispose();
  });
  step();
  if (when === "cooldown") {
    const queued = room.deadline!;
    expect(queued.kind).toBe("ai");
    room.dispose();
    vi.setSystemTime(queued.at);
    room.fire(queued);
  }
  expect(room.deadline).toBeNull();
  expect(room.revision).toBe(1);
  expect(room.game.players[1].resources.money).toBe(1);
});

it("publishes the final AI action and never restarts a finished game", () => {
  const game = redTurn();
  game.turn = 20;
  const { room, step } = observe(game);
  const final = room.deadline!;
  expect(step()).toMatchObject({
    game_phase: "finished", winner: "red_army",
    ai_red_army: { status: { state: "finished", steps_taken: 1 }, public_report: { turn: 20 } },
  });
  const restored = Session.restore(room.save(), presentation, vi.fn());
  restored.fire(final);
  expect(restored.deadline).toBeNull();
  expect(restored.revision).toBe(1);
});
