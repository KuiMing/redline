import { on, once } from "node:events";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { LocalBackend } from "../../apps/local/backend.ts";
import { startServer } from "../../apps/local/server.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { startWorker } from "./runtime.ts";

type Seat = { game_id: string; player_id: string; resume_token: string };
type Created = { game_id: string; host_id: string; resume_token: string };
type Joined = { player_id: string; resume_token: string; resumed: boolean };
let worker: Awaited<ReturnType<typeof startWorker>>;

beforeAll(async () => {
  worker = await startWorker();
  return () => worker.close();
}, 60_000);

async function api<T = unknown>(path: string, body?: object, origin?: string) {
  const response = await fetch(worker.url + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(origin && { Origin: origin }) },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  expect(response.status, path).toBe(200);
  expect(response.headers.get("cache-control"), path).toContain("no-store");
  return (await response.json()) as T;
}

it("serves the Node UI, Leaflet, versioned and Unicode assets, presentations and map data", async () => {
  const server = await startServer(0, new LocalBackend());
  onTestFinished(() => server[Symbol.asyncDispose]());
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const node = `http://127.0.0.1:${address.port}`;
  for (const path of [
    "/factions",
    "/card-presentation",
    "/map-data",
    "/map-geo-coordinates",
    "/town-coordinates",
  ]) {
    const actual = await fetch(worker.url + path, { redirect: "manual" });
    expect(actual.status, path).toBe(200);
    expect(await actual.json(), path).toEqual(await (await fetch(node + path)).json());
  }
  for (const [path, type] of [
    ["/", "text/html"],
    ["/static/index.html", "text/html"],
    ["/map-test", "text/html"],
    ["/static/leaflet_game_map.html", "text/html"],
    ["/leaflet/leaflet.js", "javascript"],
    ["/leaflet/leaflet.css", "text/css"],
    ["/static/app.js?v=1", "javascript"],
    ["/static/card-art/actions/宣傳家.png", "image/png"],
  ]) {
    const actual = await fetch(worker.url + path, { redirect: "manual" });
    expect(actual.status, path).toBe(200);
    expect(actual.headers.get("content-type"), path).toContain(type);
    if (path === "/") expect(actual.headers.get("cache-control")).toContain("no-store");
    const expected = await fetch(node + path);
    if (path === "/" || path === "/static/index.html") {
      const local = await expected.text();
      expect(local).toContain('id="lanInfoField"');
      const html = await actual.text();
      expect(html).not.toMatch(/lanInfoField|lanUrl|copyLanUrl|區網|Wi-Fi/);
      expect(html).toEqual(local.replace("<html>", '<html data-runtime="worker">')
        .replace(/<!-- local-lan:start -->[\s\S]*?<!-- local-lan:end -->/, ""));
    } else {
      expect(Buffer.from(await actual.arrayBuffer()).equals(await expected.bytes()), path).toBe(true);
    }
    if (path === "/static/app.js?v=1") {
      const tag = actual.headers.get("etag");
      expect(tag).toBeTruthy();
      const cached = await fetch(worker.url + path, { headers: { "If-None-Match": tag! } });
      expect(cached.status).toBe(304);
    }
  }
  const redirect = await fetch(worker.url + "/new-game", { redirect: "manual" });
  expect(redirect.status).toBe(303);
  expect(redirect.headers.get("cache-control")).toContain("no-store");
  expect(new URL(redirect.headers.get("location")!, worker.url).href).toBe(worker.url + "/?new_game=1");

  const audio = "/static/audio/redline-theme.m4a";
  const headers = { Range: "bytes=4-11" };
  const expected = await fetch(node + audio, { headers });
  const range = await fetch(worker.url + audio, { headers });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-type")).toContain("audio/mp4");
  expect(range.headers.get("content-range")).toBe(expected.headers.get("content-range"));
  expect(await range.bytes()).toEqual(await expected.bytes());
  const invalid = await fetch(worker.url + audio, { headers: { Range: "bytes=999999999-" } });
  expect(invalid.status).toBe(416);
}, 30_000);

it("accepts same-origin HTTPS but requires TLS outside loopback", async () => {
  const origin = "https://play.example";
  const info = await worker.dispatch(origin + "/server-info", origin);
  expect(info.status).toBe(200);
  expect(await info.json()).toEqual({ base_url: origin, lan_ip: "play.example", port: 443 });
  expect((await worker.dispatch(origin + "/lobby/unknown", "https://other.example")).status).toBe(403);
  expect((await worker.dispatch("http://play.example/server-info", "http://play.example")).status).toBe(403);
});

it("does not expose test routes or the project root", async () => {
  for (const path of ["/test/setup-victory-proof", "/test/set-hand"]) {
    for (const method of ["GET", "POST"]) {
      const response = await fetch(worker.url + path, { method, redirect: "manual" });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  }
  expect((await fetch(worker.url + "/package.json")).status).toBe(404);
});

it("recovers a concurrent create and a lost hotseat join across a cold restart", async () => {
  const device_id = crypto.randomUUID();
  const request = { name: "Host", device_id, create_request_id: crypto.randomUUID() };
  const [room, retry] = await Promise.all([
    api<Created>("/create", request, worker.url),
    api("/create", { ...request, name: " Host ", market_mode: "sample_53" }),
  ]);
  expect(room).toEqual({
    game_id: expect.stringMatching(/^[\w-]{1,64}$/),
    host_id: expect.any(String),
    resume_token: expect.any(String),
  });
  expect(retry).toEqual(room);
  const { game_id } = room;
  expect(game_id).not.toBe(request.create_request_id);
  const fresh = await api<Created>("/create", { ...request, create_request_id: game_id });
  expect(fresh.game_id).not.toBe(game_id);
  expect(fresh.resume_token === room.resume_token).toBe(false);
  const lost = await api<Joined>("/join", { game_id, name: "Guest", device_id });
  expect(lost).toEqual({ player_id: expect.any(String), resume_token: expect.any(String), resumed: false });

  await worker.restart();
  for (const change of [{ name: "Other" }, { device_id: "different" }, { market_mode: "all_cards" }]) {
    expect(await api("/create", { ...request, ...change })).toEqual({
      error: "Create request payload conflict",
    });
  }
  expect(await api("/create", request)).toEqual(room);
  const lobby = await api<{ players: [string, string][] }>(`/lobby/${game_id}`);
  expect(lobby.players).toEqual([
    [room.host_id, "Host"],
    [expect.any(String), "Guest"],
  ]);
  for (const secret of [device_id, request.create_request_id, room.resume_token, lost.resume_token]) {
    expect(JSON.stringify(lobby).includes(secret)).toBe(false);
  }
  const seat = { game_id, name: "Guest", player_id: lobby.players[1][0] };
  expect(await api("/join", seat)).toEqual({ error: "Resume authentication failed" });
  expect(await api("/join", { ...seat, device_id })).toEqual({ ...lost, resumed: true });
  expect(await api(`/lobby/${game_id}`)).toMatchObject({ count: 2, players: lobby.players });
}, 60_000);

async function startGame() {
  const { game_id, host_id, resume_token } = await api<Created>("/create", { name: "Host" });
  const host = { game_id, player_id: host_id, resume_token };
  const joined = await api<Joined>("/join", { game_id, name: "Guest" });
  const guest = { game_id, player_id: joined.player_id, resume_token: joined.resume_token };
  // Leave the host's base open: two legal towns compete for a single, non-random decision.
  for (const choice of [
    { ...host, faction_id: "uyghur_family" },
    { ...guest, faction_id: "red_army", base_name: "北京" },
  ]) {
    expect(await api("/choose-faction", choice)).toMatchObject({ success: true });
  }
  for (const seat of [host, guest]) {
    expect(await api("/ready", { ...seat, ready: true })).toMatchObject({ success: true });
  }
  expect(await api("/start", host)).toMatchObject({ success: true });
  return { host, guest };
}

function socket(seat: Seat, protocols: string[], origin?: string) {
  const url = worker.url.replace(/^http/, "ws") + `/ws/${seat.game_id}/${seat.player_id}`;
  const ws = new WebSocket(url, protocols, { origin });
  onTestFinished(() => ws.terminate());
  return ws;
}

async function connect(seat: Seat, origin?: string) {
  const ws = socket(seat, origin ? [seat.resume_token, "unused"] : [seat.resume_token], origin);
  // Queue every frame from the upgrade onward, including a rejection following a broadcast in the same read.
  const frames = on(ws, "message", { close: ["close"] });
  async function next() {
    const frame = await frames.next();
    if (frame.done) throw new Error("Connection closed before the next view");
    const text = frame.value[0].toString();
    expect(text).not.toMatch(/"(?:draw_pile|cardInstanceId|resume_token|device_id)":/);
    const view: PlayerView = JSON.parse(text);
    const mine = view.players.find((p) => p.id === seat.player_id)!;
    const peer = view.players.find((p) => p.id !== seat.player_id)!;
    expect(mine.hand.length).toBeGreaterThan(0);
    expect(mine.hand).not.toContain("未知手牌");
    expect(peer.hand.length).toBeGreaterThan(0);
    expect(peer.hand).toEqual(Array(peer.hand.length).fill("未知手牌"));
    expect(peer.hand_variants).toEqual(Array(peer.hand.length).fill(null));
    expect(peer.hand_action_legality).toEqual(Array(peer.hand.length).fill(null));
    if (view.pending_choice && view.pending_choice.player_id !== seat.player_id) {
      expect(view.pending_choice).toMatchObject({
        choice_id: null,
        cards: [],
        options: [],
        towns: [],
        targets: [],
      });
    }
    return view;
  }
  const initial = await next();
  expect(ws.protocol).toBe(seat.resume_token);
  return { ws, initial, next };
}

it("separates unkeyed games and rejects foreign origins and wrong first protocols without a view", async () => {
  const [{ host, guest }, other] = await Promise.all([startGame(), startGame()]);
  expect(host.game_id).not.toBe(other.host.game_id);
  expect(await api("/resume", { ...host, resume_token: other.host.resume_token })).toEqual({
    error: "Resume authentication failed",
  });
  const origin = "https://foreign.invalid";
  const response = await fetch(worker.url + "/resume", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(host),
  });
  expect(response.status).toBe(403);
  await expect(once(socket(host, [host.resume_token], origin), "open")).rejects.toThrow(
    "Unexpected server response: 403",
  );
  for (const protocols of [[], [guest.resume_token, host.resume_token], [other.host.resume_token]]) {
    const ws = socket(host, protocols);
    const received: string[] = [];
    ws.on("message", (data) => received.push(data.toString()));
    const [code] = await once(ws, "close");
    expect(code).toBe(1008);
    expect(received.map((data) => JSON.parse(data))).toEqual([{ error: "Resume authentication failed" }]);
  }
  const a = await connect(host);
  const b = await connect(other.host);
  a.ws.send(JSON.stringify({ action: "set_base", town: "慕尼黑" }));
  expect(await a.next()).toMatchObject({ game_phase: "main", revision: a.initial.revision + 1 });
  b.ws.send("{}");
  expect(await b.next()).toEqual({ ...b.initial, error: "Invalid action" });
}, 30_000);

it("keeps replacement sockets, commits one competing base and reconnects both seats at that revision", async () => {
  const { host, guest } = await startGame();
  const old = await connect(host, worker.url);
  const map = await connect(host, worker.url);
  const page = await connect(host, worker.url);
  const peer = await connect(guest);
  expect(page.initial).toEqual(map.initial);
  expect(page.initial).toMatchObject({
    game_phase: "base_selection",
    pending_base_choices: { [host.player_id]: { labels: expect.arrayContaining(["伊斯坦堡", "慕尼黑"]) } },
  });
  old.ws.close();
  await once(old.ws, "close");
  page.ws.send(JSON.stringify({ action: "set_base", town: "伊斯坦堡" }));
  map.ws.send(JSON.stringify({ action: "set_base", town: "慕尼黑" }));
  const update = await page.next();
  expect(await map.next()).toEqual(update);
  const { last_action_result, ...committed } = update;
  expect(last_action_result).toEqual({ success: true });
  expect(committed).toMatchObject({ revision: page.initial.revision + 1, game_phase: "main" });
  const observer = await peer.next();
  expect(observer.revision).toBe(committed.revision);
  expect(observer.last_action_result).toBeUndefined();
  const faction = committed.players[0].faction;
  expect(["uyghur_istanbul", "uyghur_munich"]).toContain(faction);
  const [winner, loser] = faction === "uyghur_istanbul" ? [page, map] : [map, page];
  expect(await loser.next()).toEqual({ ...committed, error: "Not in BASE_SELECTION phase" });
  // A direct reply is a barrier: neither socket may have a queued error or a second broadcast.
  for (const [client, view] of [
    [winner, committed],
    [peer, observer],
  ] as const) {
    client.ws.send("{}");
    expect(await client.next()).toEqual({ ...view, error: "Invalid action" });
  }

  await worker.restart();
  for (const seat of [host, guest]) {
    expect(await api("/resume", seat)).toMatchObject({ ...seat, success: true, started: true });
  }
  expect(await api("/start", host)).toEqual({ success: true, reused: true });
  expect((await connect(host, worker.url)).initial).toEqual(committed);
  expect((await connect(guest)).initial).toEqual(observer);
}, 60_000);
