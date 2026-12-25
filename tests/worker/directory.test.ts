import { on } from "node:events";
import { WebSocket } from "ws";
import { expect, it, onTestFinished } from "vitest";
import { leaseMs, liveListing } from "../../apps/worker/listing.ts";
import { startWorker } from "./runtime.ts";

async function fixture() {
  const worker = await startWorker();
  onTestFinished(worker.close);
  async function api(path: string, body?: object, status = 200) {
    const res = await fetch(worker.url + path, body && { method: "POST", body: JSON.stringify(body) });
    expect(res.status, path).toBe(status);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    return (await res.json()) as Record<string, unknown> & {
      game_id: string; host_id: string; player_id: string; resume_token: string; listing_id: string;
      rooms: { listing_id: string }[];
    };
  }
  async function create(settings = {}) {
    const { game_id, host_id, resume_token } = await api("/create", { name: "Host", ...settings });
    const host = { game_id, player_id: host_id, resume_token };
    const publish = () => api("/listing", { ...host, action: "publish" });
    return { host, game_id, publish };
  }
  async function subscribe(expected: number) {
    const ws = new WebSocket(worker.url.replace("http:", "ws:") + "/rooms/ws", { origin: worker.url });
    onTestFinished(() => ws.terminate());
    const frames = on(ws, "message", { close: ["close"] });
    async function next(version: number) {
      const frame = await frames.next();
      expect(frame.done).toBeFalsy();
      expect(JSON.parse(frame.value![0].toString())).toEqual({ version });
    }
    await next(expected);
    return next;
  }
  return { worker, api, create, subscribe };
}

function join(listing_id: string) {
  return { listing_id, name: "Guest", device_id: crypto.randomUUID(), join_request_id: crypto.randomUUID() };
}

it("expires precisely 90 seconds after the last authenticated heartbeat", () => {
  const listing = { id: "id", published: 100, until: 100 + leaseMs };
  const save = { listing, session: null };
  expect(liveListing(save, 89_100)).toBe(listing);
  expect(liveListing(save, 90_100)).toBeUndefined();
});

it("publishes only approved fields and pushes versions to both viewers through hibernation", async () => {
  const { api, create, worker, subscribe } = await fixture();
  const first = await subscribe(0);
  const second = await subscribe(0);
  const both = (v: number) => Promise.all([first(v), second(v)]);
  const { host, game_id, publish } = await create();
  const guest = await api("/join", { name: "secret", game_id });
  const visitor = { ...guest, game_id };
  expect(await api("/listing", { ...visitor, action: "publish" })).toHaveProperty("error");
  expect(await api("/listing", { ...host, action: "publish", resume_token: "wrong" })).toHaveProperty("error");
  expect(await (await create({ control_mode: "joycon", joycon_count: 2 })).publish()).toHaveProperty("error");
  expect(await api("/rooms")).toEqual({ rooms: [], next_cursor: null, version: 0 });
  const { listing_id } = await publish();
  expect(listing_id).not.toEqual(game_id);
  await both(1);
  expect(await api("/rooms")).toEqual({ version: 1, next_cursor: null, rooms: [{
    listing_id, label: listing_id.slice(0, 6).toUpperCase(), human_count: 2, human_capacity: 4,
    ai_red_army: false, market_mode: "sample_53", requires_red_army: false,
  }] });
  await worker.hibernateDirectory();
  expect((await publish()).listing_id).toEqual(listing_id);
  const renew = { ...host, action: "renew", listing_id };
  expect((await api("/listing", renew)).success).toBe(true);
  expect((await api("/rooms")).version).toBe(1);
  await api("/market-mode", { ...host, market_mode: "all_cards" });
  await both(2);
  await api("/join", { name: "third", game_id });
  await both(3);
  expect((await api("/rooms")).rooms[0]).toMatchObject({ requires_red_army: true, market_mode: "all_cards" });
  await api("/choose-faction", { ...host, faction_id: "red_army" });
  await both(4);
  await api("/listing", { ...renew, action: "unpublish" });
  await both(5);
  expect(await api("/listing", renew)).toHaveProperty("error");
  expect((await publish()).listing_id).not.toBe(listing_id);
  await both(6);
  expect(await api("/join", join(listing_id))).toHaveProperty("error");
  expect((await api(`/lobby/${game_id}`)).count).toBe(3);
  expect(await api("/start", host)).toEqual({ error: "All players must be ready before start" });
}, 20_000);

it("releases only the requested guest, including in a full lobby, without replaying old joins", async () => {
  const { worker, api, create } = await fixture();
  const { host, game_id, publish } = await create({ ai_red_army: true });
  const { listing_id } = await publish();
  const request = join(listing_id);
  const guest = await api("/join", request);
  const other = await api("/join", join(listing_id));
  const kick = { ...host, target_player_id: guest.player_id };
  expect((await api("/choose-faction", { ...guest, faction_id: "hong_kong", base_name: "香港城" })).success).toBe(true);
  expect((await api("/ready", { ...guest, ready: true })).success).toBe(true);
  const lobby = () => api("/lobby/" + game_id);
  const full = await lobby();
  expect(full.count).toBe(3);
  expect((await api("/rooms")).rooms).toEqual([]);
  for (const body of [host, { ...guest, resume_token: "wrong" }]) {
    expect(await api("/leave", body)).toHaveProperty("error");
  }
  for (const body of [host, { ...kick, resume_token: "wrong" }, { ...other, target_player_id: guest.player_id },
    { ...host, target_player_id: host.player_id }]) {
    expect(await api("/kick", body)).toHaveProperty("error");
  }
  expect(await lobby()).toEqual(full);

  await worker.hibernate(game_id);
  expect(await api("/kick", kick)).toEqual({ success: true });
  const remaining = await lobby();
  expect(remaining.players).toEqual([[host.player_id, "Host"], [other.player_id, "Guest"]]);
  expect(remaining.factions).toEqual({});
  expect(remaining.bases).toEqual({});
  expect(remaining.ready).toEqual({ [host.player_id]: false, [other.player_id]: false });
  expect((await api("/rooms")).rooms).toMatchObject([{ listing_id, human_count: 2 }]);
  await worker.hibernate(game_id);
  expect(await api("/resume", guest)).toHaveProperty("error");
  expect(await api("/join", request)).toHaveProperty("error");
  expect(await api("/join", { ...guest, name: "Guest" })).toHaveProperty("error");
  expect(await api("/kick", kick)).toHaveProperty("error");
  expect((await api("/resume", other)).success).toBe(true);
  expect(await api("/leave", other)).toEqual({ success: true });
  expect((await api("/resume", other)).error).toBe("Player not found in lobby");
  expect((await api("/rooms")).rooms).toMatchObject([{ listing_id, human_count: 1 }]);

  const replacement = await api("/join", join(listing_id));
  expect(replacement.player_id).not.toBe(guest.player_id);
  expect(await api("/kick", kick)).toHaveProperty("error");
  expect((await api("/choose-faction", { ...replacement, faction_id: "hong_kong", base_name: "香港城" })).success).toBe(true);
  expect((await lobby()).count).toBe(2);
}, 20_000);

it("keeps Joy-Con and started rosters fixed", async () => {
  const { api, create } = await fixture();
  for (const joycon of [true, false]) {
    const { host, game_id } = await create(joycon ? { control_mode: "joycon", joycon_count: 2 } : {});
    const guest = { ...await api("/join", { game_id, name: "Guest" }), game_id };
    if (!joycon) {
      for (const [seat, faction_id] of [[host, "red_army"], [guest, "hong_kong"]] as const) {
        await api("/choose-faction", { ...seat, faction_id });
        await api("/ready", { ...seat, ready: true });
      }
      expect((await api("/start", host)).success).toBe(true);
    }
    expect(await api("/leave", guest)).toHaveProperty("error");
    expect(await api("/kick", { ...host, target_player_id: guest.player_id })).toHaveProperty("error");
    expect((await api("/lobby/" + game_id)).count).toBe(2);
    expect((await api("/resume", guest)).success).toBe(true);
  }
}, 15_000);

it("serializes a last-seat race and recovers the lost response after restart and start", async () => {
  const { worker, api, create, subscribe } = await fixture();
  const { host, game_id, publish } = await create({ ai_red_army: true });
  const { listing_id } = await publish();
  const guest = await api("/join", join(listing_id));
  const next = await subscribe(2);
  const requests = [join(listing_id), join(listing_id)];
  const results = await Promise.all(requests.map(body => api("/join", body)));
  const index = results.findIndex(r => !r.error);
  expect(results[1 - index].error).toBe("Room full");
  await next(3);
  expect((await api("/rooms")).rooms).toEqual([]);
  const body = requests[index];
  const original = results[index];
  expect(original.game_id).toEqual(game_id);
  await worker.restart();
  expect(await api("/join", body)).toEqual({ ...original, resumed: true });
  for (const changed of [{ name: "Other" }, { device_id: "other" }, { join_request_id: crypto.randomUUID() }]) {
    expect(await api("/join", { ...body, ...changed })).toHaveProperty("error");
  }
  for (const [seat, faction_id] of [[host, "taiwan_green"], [guest, "uyghur_family"], [original, "manchuria"]] as const) {
    expect((await api("/choose-faction", { ...seat, faction_id })).success).toBe(true);
    expect((await api("/ready", { ...seat, ready: true })).success).toBe(true);
  }
  expect((await api("/start", host)).success).toBe(true);
  expect(await api("/join", body)).toEqual({ ...original, resumed: true });
  expect(await api("/join", join(listing_id))).toHaveProperty("error");
  expect((await api(`/lobby/${game_id}`)).count).toBe(3);
}, 20_000);

it("removes a started room, filters stale data, and wakes subscribers on expiry", async () => {
  const { worker, api, create, subscribe } = await fixture();
  const { host, publish } = await create({ ai_red_army: true });
  await publish();
  const a = await subscribe(1);
  const b = await subscribe(1);
  await api("/choose-faction", { ...host, faction_id: "taiwan_green", base_name: "臺北" });
  await api("/ready", { ...host, ready: true });
  expect((await api("/start", host)).success).toBe(true);
  await Promise.all([a(2), b(2)]);
  const room = await create();
  const { listing_id } = await room.publish();
  await Promise.all([a(3), b(3)]);
  const db = await worker.directoryStorage();
  await db.exec("UPDATE listings SET expires=1 WHERE id=?", listing_id);
  await (await worker.storage(room.game_id)).exec("UPDATE room SET state=json_set(state,'$.listing.until',1)");
  expect((await api("/rooms")).rooms).toEqual([]);
  expect(await api("/join", join(listing_id))).toHaveProperty("error");
  expect(await api("/listing", { ...room.host, action: "renew", listing_id })).toHaveProperty("error");
  // Publishing another room reschedules the alarm against the injected deadline.
  const another = await create();
  await another.publish();
  await Promise.all([a(4), b(4), a(5), b(5)]);
  expect((await api("/rooms")).rooms).toHaveLength(1);
  expect((await api("/join", { game_id: room.game_id, name: "Code" })).resumed).toBe(false);
}, 20_000);

it("keeps committed joins and starts independent of directory write failures", async () => {
  const { worker, api, create } = await fixture();
  const { host, publish, game_id } = await create();
  await api("/rooms");
  const db = await worker.directoryStorage();
  await db.exec("CREATE TRIGGER fail BEFORE INSERT ON listings BEGIN SELECT RAISE(ABORT,'unavailable'); END");
  const failed = await publish();
  expect(failed.synced).toBe(false);
  await db.exec("DROP TRIGGER fail");
  expect((await publish()).listing_id).toBe(failed.listing_id);
  await db.exec("CREATE TRIGGER fail BEFORE INSERT ON listings BEGIN SELECT RAISE(ABORT,'unavailable'); END");
  const guest = await api("/join", join(failed.listing_id));
  expect(guest.game_id).toBe(game_id);
  for (const [seat, faction_id] of [[host, "red_army"], [guest, "taiwan_green"]] as const) {
    await api("/choose-faction", { ...seat, faction_id });
    await api("/ready", { ...seat, ready: true });
  }
  expect((await api("/start", host)).success).toBe(true);
  expect((await api("/rooms")).rooms).toHaveLength(1);
  expect(await api("/join", join(failed.listing_id))).toHaveProperty("error");
  expect((await api("/resume", host)).started).toBe(true);
});

it("pages without duplicates, ignores lagging projections and enforces Worker request boundaries", async () => {
  const { api, create, worker } = await fixture();
  const { host, publish } = await create();
  const { listing_id } = await publish();
  const db = await worker.directoryStorage();
  await db.exec("UPDATE listings SET revision=10,summary=NULL WHERE id=?", listing_id);
  await api("/listing", { ...host, listing_id, action: "renew" });
  expect((await api("/rooms")).rooms).toEqual([]);
  // Seed summaries directly, avoiding the production per-IP creation cap.
  for (let i = 0; i < 21; i++) {
    await db.exec("INSERT INTO listings VALUES(?, ?, 1, 1, ?, ?, '{}')", crypto.randomUUID(), `room${i}`, Date.now()+90000, Date.now()+210000);
  }
  const first = await api("/rooms");
  const second = await api(`/rooms?cursor=${first.next_cursor}`);
  expect(first.rooms).toHaveLength(20);
  expect(second.next_cursor).toBeNull();
  expect(new Set([...first.rooms, ...second.rooms].map(r => r.listing_id)).size).toBe(21);
  await api("/rooms?cursor=bad", undefined, 400);
  await api("/join", { ...join(listing_id), game_id: host.game_id }, 400);
  await api("/listing", { body: "x".repeat(65536) }, 413);
  for (const route of ["/rooms", "/rooms/ws"]) {
    expect((await worker.dispatch(`https://play.example${route}`, "https://other.example")).status).toBe(403);
    expect((await worker.dispatch(`http://play.example${route}`, "http://play.example")).status).toBe(403);
  }
  let status = 200;
  for (let i = 0; i < 245 && status === 200; i++) status = (await fetch(worker.url + "/rooms")).status;
  expect(status).toBe(429);
}, 20_000);
