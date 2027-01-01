import { on, once } from "node:events";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { expect, it, onTestFinished } from "vitest";
import { restore, snapshot } from "../../packages/engine/snapshot.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";
import type { RoomSave } from "../../apps/worker/storage.ts";
import { startWorker } from "./runtime.ts";

async function fixture(ai = false, interrupted = false) {
  const worker = await startWorker({ reaction: !ai, interrupted });
  onTestFinished(worker.close);
  const post = async (path: string, body: object) => {
    const response = await fetch(worker.url + path, { method: "POST", body: JSON.stringify(body) });
    expect(response.status, path).toBe(200);
    const result = (await response.json()) as Record<string, string>;
    expect(result.error, path).toBeUndefined();
    return result;
  };
  const { game_id, host_id, resume_token } = await post("/create", { name: "Host", ai_red_army: ai });
  const host = { game_id, player_id: host_id, resume_token };
  const guest = ai ? host : await post("/join", { name: "Guest", game_id });
  const human = { game_id, player_id: guest.player_id, resume_token: guest.resume_token };
  if (!ai) {
    await post("/choose-faction", { ...host, faction_id: "red_army", base_name: "北京" });
    await post("/ready", { ...host, ready: true });
  }
  await post("/choose-faction", { ...human, faction_id: "taiwan_green", base_name: "臺北" });
  await post("/ready", { ...human, ready: true });
  await post("/start", host);

  async function connect(player = human, chat = false) {
    const ws = new WebSocket(
      `${worker.url.replace("http:", "ws:")}/ws/${game_id}/${player.player_id}`,
      chat ? [player.resume_token, "redline.chat.v1"] : player.resume_token,
    );
    onTestFinished(() => ws.terminate());
    const frames = on(ws, "message", { close: ["close"] });
    async function next(): Promise<PlayerView> {
      const frame = await frames.next();
      if (frame.done) throw new Error("Unexpected disconnect");
      return JSON.parse(frame.value[0].toString());
    }
    const initial = await next();
    return { ws, initial, next, send: (input: object) => ws.send(JSON.stringify(input)) };
  }
  const db = () => worker.storage(game_id);
  const read = async (): Promise<RoomSave> => {
    const [{ state }] = await (await db()).exec<{ state: string }>("SELECT state FROM room");
    return JSON.parse(state);
  };
  return { host, game_id, worker, read, db, connect, post };
}

const play = { action: "play_card", mode: "action", index: 0 };

it("rejects malformed frames and bounds incoming messages across connections for the same seat", async () => {
  const { connect, read } = await fixture();
  const before = await read();
  for (const [data, code] of [
    [Buffer.from("binary"), 1003],
    ["[]", 1007],
    ["字".repeat(22_000), 1009],
  ] as const) {
    const { ws } = await connect();
    const closed = once(ws, "close");
    ws.send(data);
    expect((await closed)[0]).toBe(code);
  }
  const a = await connect();
  const b = await connect();
  for (let i = 0; i < 100; i++) {
    const client = i % 2 ? a : b;
    client.send({});
    expect((await client.next()).error).toBe("Invalid action");
  }
  const closed = once(b.ws, "close");
  b.send(play);
  expect((await closed)[0]).toBe(1008);
  expect((await read()).revision).toBe(before.revision);
}, 15_000);

it("relays chat after hibernation without saving it or interrupting a reaction", async () => {
  const { connect, worker, host, game_id, read } = await fixture();
  const actor = await connect(undefined, true);
  const sender = await connect(host, true);
  const secondTab = await connect(host, true);
  const legacy = await connect(host);
  actor.send(play);
  const [view, pending] = await Promise.all([actor.next(), sender.next(), secondTab.next(), legacy.next()]);
  const choice_id = pending.pending_choice!.choice_id;
  const before = await read();
  await worker.hibernate(game_id);
  sender.send({ action: "chat", text: " " });
  sender.send({ action: "chat", text: "  <你好>  ", name: "Guest", resume_token: host.resume_token });
  for (const peer of [actor, sender, secondTab]) {
    expect(await peer.next()).toEqual({ type: "chat", player_id: host.player_id, name: "Host", text: "<你好>" });
  }
  expect(await read()).toEqual(before);
  expect((await connect()).initial).toEqual(view);
  sender.send({ action: "resolve_choice", choice_id, index: 1 });
  expect((await actor.next()).revision).toBe(view.revision + 1);
  // The non-participating socket's next frame after hibernation is the resolved game, not chat.
  expect((await legacy.next()).revision).toBe(view.revision + 1);
}, 15_000);

it("limits request bodies, creation and traffic before disclosing any supplied values", async () => {
  const w = await startWorker();
  onTestFinished(w.close);
  const secret = randomUUID();
  for (const [body, status] of [
    [`["${secret}"]`, 400],
    ["字".repeat(22_000), 413],
  ] as const) {
    const response = await fetch(w.url + "/resume", { method: "POST", body });
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain(secret);
  }
  const body = JSON.stringify({ create_request_id: secret });
  for (let i = 0; i < 21; i++) {
    const response = await fetch(w.url + "/create", { method: "POST", body });
    expect(response.status).toBe(i < 20 ? 200 : 429);
    expect(await response.text()).not.toContain(secret);
  }
  for (let i = 0; i < 241; i++) {
    const response = await fetch(w.url + "/lobby/unknown");
    if (response.status === 429) {
      expect(i).toBeGreaterThan(200);
      expect(await response.json()).toEqual({ error: "Too many requests" });
      return;
    }
    expect(response.status).toBe(200);
    await response.text();
  }
  throw new Error("Missing dynamic request limit");
}, 15_000);

it("wakes both sockets without re-sending setup and fires the persisted reaction alarm once", async () => {
  const { connect, worker, host, game_id, read } = await fixture();
  const actor = await connect();
  const reactor = await connect(host);
  await worker.hibernate(game_id);
  actor.send(play);
  const redacted = await actor.next();
  const own = await reactor.next();
  expect(redacted.pending_choice?.choice_id).toBeNull();
  expect(own.pending_choice?.choice_id).toBeTruthy();
  const pending = await read();
  expect(pending.session?.deadline).toMatchObject({ kind: "reaction", key: own.pending_choice!.choice_id });
  console.info("Pending reaction save bytes:", Buffer.byteLength(JSON.stringify(pending)));
  await worker.hibernate(game_id);
  const resolved = await reactor.next();
  expect(resolved.revision).toBe(own.revision + 1);
  expect(resolved.pending_choice?.choice_id).not.toBe(own.pending_choice!.choice_id);
  expect((await actor.next()).revision).toBe(resolved.revision);
  const done = await read();
  expect(done.revision).toBe(pending.revision + 1);
  expect(done.session?.deadline).toBeNull();
  reactor.send({ action: "resolve_choice", index: 1, choice_id: own.pending_choice!.choice_id });
  expect(await reactor.next()).toMatchObject({ error: expect.any(String), revision: resolved.revision });
  expect((await read()).revision).toBe(done.revision);
}, 30_000);

it("rolls a pending choice forward and back across bundles, then accepts one cancel", async () => {
  const { connect, worker, host, read } = await fixture();
  const actor = await connect();
  actor.send(play);
  const projected = await actor.next();
  const pending = await read();
  actor.ws.terminate();
  await worker.restart(false);
  const first = await connect(host);
  const key = first.initial.pending_choice!.choice_id;
  expect(key).toBe(pending.session!.deadline!.key);
  first.ws.close();
  await once(first.ws, "close");
  await worker.restart(true);
  const second = await connect(host);
  const rejoined = await connect();
  expect(rejoined.initial).toEqual(projected);
  expect(second.initial).toEqual(first.initial);
  expect((await read()).session?.deadline).toEqual(pending.session!.deadline);
  const cancel = { action: "resolve_choice", index: 1, choice_id: key };
  second.send(cancel);
  expect((await second.next()).revision).toBe(projected.revision + 1);
  expect((await rejoined.next()).last_action_result).toMatchObject({ canceled: true });
  second.send(cancel);
  expect(await second.next()).toMatchObject({ error: expect.any(String), revision: projected.revision + 1 });
  expect((await read()).session!.deadline).toBeNull();
}, 30_000);

it("does not publish a rejected SQLite transaction, then recovers the committed hand and RNG", async () => {
  const { db, connect, read } = await fixture();
  const { ws, send, initial } = await connect();
  const before = await read();
  const sql = await db();
  await sql.exec(
    "CREATE TRIGGER fail_write AFTER UPDATE ON room BEGIN SELECT RAISE(ABORT, 'write failed'); END",
  );
  let messages = 0;
  ws.on("message", () => messages++);
  const closed = once(ws, "close");
  send(play);
  await closed;
  expect(messages).toBe(0);
  await sql.exec("DROP TRIGGER fail_write");
  expect(JSON.stringify(await read()) === JSON.stringify(before)).toBe(true);
  const recovered = await connect();
  expect(recovered.initial).toEqual(initial);
  recovered.send(play);
  expect((await recovered.next()).revision).toBe(initial.revision + 1);
}, 30_000);

it("rolls back an interrupted Alarm change but keeps committed moves when publication fails", async () => {
  const { connect, read, host } = await fixture(false, true);
  for (const step of ["after-alarm", "after-commit"]) {
    const actor = await connect();
    const before = await read();
    expect(before.session?.deadline).toBeNull();
    const closed = once(actor.ws, "close");
    const frames: unknown[] = [];
    actor.ws.on("message", (frame) => frames.push(frame));
    actor.ws.send(step);
    await closed;
    expect(frames).toHaveLength(0);
    const recovered = await read();
    if (step === "after-alarm") {
      expect(JSON.stringify(recovered) === JSON.stringify(before)).toBe(true);
    } else {
      expect(recovered.revision).toBe(before.revision + 1);
      expect(recovered.session?.deadline?.kind).toBe("reaction");
      const { initial } = await connect(host);
      expect(initial.pending_choice?.choice_id).toBe(recovered.session?.deadline?.key);
      expect(initial.revision).toBe(actor.initial.revision + 1);
    }
  }
}, 15_000);

it("refuses incompatible state without rewriting it and resumes after a compatible repair", async () => {
  const { worker, host, game_id, db, read, post } = await fixture();
  const sql = await db();
  await sql.exec("UPDATE room SET state=json_set(state, '$.schemaVersion', 99)");
  const [before] = await sql.exec("SELECT state FROM room");
  await worker.hibernate(game_id);
  const result = await fetch(worker.url + "/resume", { method: "POST", body: JSON.stringify(host) });
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({ error: "Room unavailable" });
  expect((await sql.exec("SELECT state FROM room"))[0].state === before.state).toBe(true);
  await sql.exec("UPDATE room SET state=json_set(state, '$.schemaVersion', 1)");
  const good = await read();
  await sql.exec("UPDATE room SET state=json_set(state, '$.session.game.rulesVersion', 999)");
  expect((await fetch(worker.url + "/lobby/" + game_id)).status).toBe(503);
  expect((await read()).session?.game.rulesVersion).toBe(999);
  await sql.exec("UPDATE room SET state=?", JSON.stringify(good));
  expect((await post("/resume", host)).player_id).toBe(host.player_id);
  expect((await read()).revision).toBe(good.revision);
}, 15_000);

it("keeps each display's hold across hibernation and releases it on the last disconnect", async () => {
  const { connect, worker, game_id, read } = await fixture(true);
  const a = await connect();
  const b = await connect();
  const hold = { action: "ai_public_hold", enabled: true };
  a.send(hold);
  await Promise.all([a.next(), b.next()]);
  b.send(hold);
  await b.next();
  expect((await read()).session!.holds).toHaveLength(2);
  await worker.hibernate(game_id);
  a.ws.close();
  await once(a.ws, "close");
  await expect.poll(async () => (await read()).session!.holds.length).toBe(1);
  b.ws.close();
  await once(b.ws, "close");
  await expect.poll(async () => (await read()).session!.holds.length).toBe(0);
}, 15_000);

it("repairs a missing Alarm, clears only the expired receipt and keeps an idle game resumable", async () => {
  const { worker, game_id, db, read, host, post } = await fixture();
  const sql = await db();
  const before = await read();
  expect(before.expiresAt).toBeNull();
  const deadline = Date.now() + 400;
  await sql.exec("UPDATE room SET state=json_set(state, '$.retryUntil', ?)", deadline);
  await worker.hibernate(game_id);
  const lobby = await fetch(worker.url + "/lobby/" + game_id);
  expect(lobby.status).toBe(200);
  await expect.poll(async () => (await read()).retryUntil, { timeout: 5000 }).toBeNull();
  const after = await read();
  expect(after.revision).toBe(before.revision + 1);
  expect(after.session?.revision).toBe(before.session?.revision);
  expect((await post("/resume", host)).player_id).toBe(host.player_id);
}, 10_000);

it("repairs missed expiry alarms for an idle lobby and a finished game without further traffic", async () => {
  const { worker, game_id, read, db, post } = await fixture();
  const idle = await post("/create", { name: "Idle" });
  const other = await post("/create", { name: "Keep" });
  const finished = await read();
  const game = restore(finished.session!.game);
  game.game_phase = "finished";
  finished.session!.game = snapshot(game);
  finished.expiresAt = Date.now() + 1500;
  const gameDb = await db();
  const idleDb = await worker.storage(idle.game_id);
  await gameDb.exec("UPDATE room SET state=?", JSON.stringify(finished));
  await idleDb.exec("UPDATE room SET state=json_set(state, '$.expiresAt', 1)");
  const lobby = (id: string) => fetch(`${worker.url}/lobby/${id}`).then(r => r.json());
  expect(await lobby(game_id)).toMatchObject({ started: true });
  expect(await lobby(idle.game_id)).toEqual({ error: "Game not found" });
  const schema = "SELECT 1 FROM sqlite_master WHERE name='room'";
  for (const sql of [idleDb, gameDb]) {
    await expect.poll(() => sql.exec(schema), { timeout: 5000 }).toEqual([]);
  }
  expect(await lobby(game_id)).toEqual({ error: "Game not found" });
  expect(await lobby(other.game_id)).toMatchObject({ count: 1 });
}, 15_000);

it("removes only explicitly expired fixtures and never reopens an unknown or cleared room", async () => {
  const { worker, db, connect, game_id, post } = await fixture();
  const other = await post("/create", { name: "Other", create_request_id: randomUUID() });
  const client = await connect();
  const sql = await db();
  const closed = once(client.ws, "close");
  await sql.exec("UPDATE room SET state=json_set(state, '$.expiresAt', 1)");
  client.send({ action: "advance" });
  await closed;
  const unused = await worker.unusedId();
  for (const id of [game_id, unused, "a".repeat(64), "unknown"]) {
    const res = await fetch(`${worker.url}/lobby/${id}`);
    expect(await res.json()).toEqual({ error: "Game not found" });
  }
  const schema = "SELECT 1 FROM sqlite_master WHERE name='room'";
  expect(await sql.exec(schema)).toEqual([]);
  expect(await (await worker.storage(unused)).exec(schema)).toEqual([]);
  expect(await (await fetch(`${worker.url}/lobby/${other.game_id}`)).json()).toMatchObject({ count: 1 });
}, 15_000);
