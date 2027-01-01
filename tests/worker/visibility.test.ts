import { on, once } from "node:events";
import { expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { nextAlarm, type RoomSave } from "../../apps/worker/storage.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { startWorker } from "./runtime.ts";

it("settles with every seat offline and restores private logs without accepting the previous reaction ID", async () => {
  const worker = await startWorker({ reaction: true });
  onTestFinished(worker.close);
  async function post(path: string, body: object) {
    const res = await fetch(worker.url + path, { method: "POST", body: JSON.stringify(body) });
    expect(res.status, path).toBe(200);
    const data = await res.json();
    expect(data, path).not.toHaveProperty("error");
    return data as Record<string, string>;
  }
  const { game_id, host_id, resume_token } = await post("/create", { name: "Red" });
  const red = { game_id, player_id: host_id, resume_token };
  const joined = await post("/join", { game_id, name: "Actor" });
  const actor = { game_id, player_id: joined.player_id, resume_token: joined.resume_token };
  await post("/choose-faction", { ...red, faction_id: "red_army", base_name: "北京" });
  await post("/choose-faction", { ...actor, faction_id: "taiwan_green", base_name: "臺北" });
  for (const seat of [red, actor]) await post("/ready", { ...seat, ready: true });
  await post("/start", red);

  async function connect(seat: typeof red) {
    const ws = new WebSocket(`${worker.url.replace("http:", "ws:")}/ws/${game_id}/${seat.player_id}`, seat.resume_token);
    onTestFinished(() => ws.terminate());
    const frames = on(ws, "message", { close: ["close"] });
    async function next(): Promise<PlayerView> {
      const frame = await frames.next();
      if (frame.done) throw new Error("Unexpected disconnect");
      return JSON.parse(frame.value[0].toString());
    }
    return { ws, next, initial: await next(), send: (input: object) => ws.send(JSON.stringify(input)) };
  }
  async function read(): Promise<RoomSave> {
    const sql = await worker.storage(game_id);
    const [{ state }] = await sql.exec<{ state: string }>("SELECT state FROM room");
    return JSON.parse(state);
  }

  const a = await connect(actor);
  const r = await connect(red);
  a.send({ action: "play_card", mode: "action", index: 0 });
  const first = await r.next();
  const expired = first.pending_choice!.choice_id;
  expect(expired).toBeTruthy();
  expect((await a.next()).pending_choice?.choice_id).toBeNull();
  const pending = await read();
  expect(pending.session!.deadline).toMatchObject({ kind: "reaction", key: expired, revision: first.revision });
  await Promise.all([a.ws, r.ws].map(async (socket) => {
    const closed = once(socket, "close");
    socket.close();
    await closed;
  }));
  await worker.hibernate(game_id);
  // Neither SQL nor a socket should wake the object before its persisted alarm.
  const untilDeadline = pending.session!.deadline!.at - Date.now();
  expect(untilDeadline).toBeGreaterThan(0);
  await new Promise(resolve => setTimeout(resolve, untilDeadline + 250));
  await expect.poll(async () => (await read()).revision, { timeout: 18_000, interval: 250 })
    .toBe(pending.revision + 1);
  const settled = await read();
  expect(settled.session).toMatchObject({ revision: first.revision + 1, reaction: null, deadline: null });
  expect(nextAlarm(settled)).toBeNull();

  await worker.restart();
  const drawer = await connect(actor);
  const reactor = await connect(red);
  for (const { initial } of [drawer, reactor]) {
    expect(initial).toMatchObject({ revision: first.revision + 1, pending_choice: null });
    expect(initial.last_action_result).toBeUndefined();
    expect(initial.action_log.filter((s) => s.includes("timed out"))).toHaveLength(1);
  }
  const hand = drawer.initial.players[1].hand;
  expect(hand).toEqual([...a.initial.players[1].hand.slice(1), "戰略"]);
  expect(drawer.initial.action_log).toContain("[Turn 1] Actor 因領導抽到：戰略");
  expect(reactor.initial.players[1].hand).toEqual(hand.map(() => "未知手牌"));
  expect(reactor.initial.players[0].hand).toEqual(r.initial.players[0].hand);
  expect(reactor.initial.action_log).toContain("[Turn 1] Actor 因領導抽了 1 張牌");
  expect(reactor.initial.action_log.join("\n")).not.toContain("戰略");

  drawer.send({ action: "play_card", mode: "action", index: hand.length - 1 });
  const active = await reactor.next();
  const current = active.pending_choice!.choice_id;
  expect(current).toBeTruthy();
  expect(current).not.toBe(expired);
  expect((await drawer.next()).pending_choice?.choice_id).toBeNull();
  const saved = await read();
  expect(saved.session!.deadline).toMatchObject({ key: current, revision: active.revision });
  await worker.hibernate(game_id);
  const cancel = { action: "resolve_choice", index: 1 };
  reactor.send(cancel);
  expect(await reactor.next()).toEqual({ ...active, error: "Invalid action" });
  reactor.send({ ...cancel, choice_id: expired });
  expect(await reactor.next()).toEqual({ ...active, error: "Stale pending choice" });
  expect(JSON.stringify(await read()) === JSON.stringify(saved)).toBe(true);
  reactor.send({ ...cancel, choice_id: current });
  expect(await drawer.next()).toMatchObject({
    revision: active.revision + 1, pending_choice: null,
    last_action_result: { canceled: true, canceled_card: "戰略", reaction_card: "爆料黑幕" },
  });
  const done = await read();
  expect(done.revision).toBe(saved.revision + 1);
  expect(nextAlarm(done)).toBeNull();
}, 40_000);
