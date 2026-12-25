import assert from "node:assert/strict";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { WebSocket } from "ws";
import { LocalBackend } from "../../../apps/local/backend.ts";
import { startServer } from "../../../apps/local/server.ts";
import { startWorker } from "../../worker/runtime.ts";

type Seat = { game_id: string; player_id: string; resume_token: string };
type Observation = { action: string; value: unknown; note?: string };

async function initialView(url: string, seat: Seat) {
  const socket = new WebSocket(url.replace("http:", "ws:") + `/ws/${seat.game_id}/${seat.player_id}`,
    seat.resume_token, { handshakeTimeout: 5000 });
  try {
    const [raw] = await once(socket, "message", { signal: AbortSignal.timeout(10000) });
    return JSON.parse(raw.toString());
  } finally {
    socket.close();
  }
}

async function observe(url: string) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const results: Record<string, Observation> = {};
  async function request(path: string, payload?: object) {
    const res = await fetch(url + path, {
      method: payload ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.status, 200, path);
    return res.json() as Promise<Record<string, any>>;
  }

  for (const path of ["factions", "card-presentation", "map-data", "town-coordinates", "map-geo-coordinates"]) {
    results[path] = { action: "GET /" + path, value: await request("/" + path) };
  }
  const name = "Player";
  const created = await request("/create", { name });
  const game_id = created.game_id;
  assert.ok(game_id && created.host_id && created.resume_token);
  const host = { game_id, player_id: created.host_id, resume_token: created.resume_token };
  const joined = await request("/join", { name, game_id });
  assert.ok(joined.player_id && joined.resume_token);
  const guest = { game_id, player_id: joined.player_id, resume_token: joined.resume_token };
  const lobby = await request("/lobby/" + game_id);
  results.seats = { action: "create → join → lobby", value: [lobby.count, lobby.started,
    lobby.players.map((p: string[]) => p[1]), lobby.host_id === host.player_id, lobby.market_mode] };
  results.unready = { action: "start before ready", value: (await request("/start", host)).error };
  const settings = await request("/market-mode", { ...host, market_mode: "all_cards" });
  results.market = { action: "host → all_cards", value: [settings.success, settings.market_mode] };
  const choose = (seat: Seat, faction_id: string, base_name: string) =>
    request("/choose-faction", { ...seat, faction_id, base_name });
  const reserved = await choose(host, "liberals", "北京");
  results.reserved = { action: "liberals → 北京", value: reserved.error ?? reserved.success,
    note: "2ce7958: reserve the only Red base" };
  assert.ok((await choose(host, "liberals", "三亞")).success);
  assert.ok((await choose(guest, "red_army", "北京")).success);
  for (const seat of [host, guest]) assert.ok((await request("/ready", { ...seat, ready: true })).success);
  assert.ok((await request("/start", host)).success);
  results.start = { action: "choose → ready → start twice", value: await request("/start", host) };

  for (const [i, seat] of [host, guest, host].entries()) {
    const state = await initialView(url, seat);
    const mine = state.players.find((p: { id: string }) => p.id === seat.player_id);
    const other = state.players.find((p: { id: string }) => p.id !== seat.player_id);
    assert.ok(mine?.hand.length && other?.hand.length);
    assert.ok(other.hand.every((card: string) => card === "未知手牌"));
    assert.ok(!mine.hand.includes("未知手牌"));
    results["view" + i] = { action: ["host view", "guest view", "host reconnect"][i],
      value: [state.turn, state.current_player, mine.faction, other.faction, "peer masked"] };
    results["active" + i] = { action: "same name: current_player_id on view " + i,
      value: state.current_player_id === undefined ? "absent" : state.current_player_id === host.player_id ? "host" : "other",
      note: "2ce7958: identify active seat by ID" };
  }
  const resumed = await request("/resume", guest);
  results.resume = { action: "resume after start", value: [resumed.success, resumed.started,
    resumed.player_id === guest.player_id, resumed.faction_id, resumed.base] };
  const late = await request("/join", { game_id, name: "Late" });
  results.late = { action: "new seat after start", value: late.error ?? Boolean(late.player_id),
    note: "LOCAL_VALIDATION.md §差異與回復 2: seats locked" };
  return results;
}

const reference = await observe(process.argv[2]);
const rows = [];
for (const target of ["node", "worker"]) {
  const backend = new LocalBackend();
  const server = target === "node" ? await startServer(0, backend) : await startWorker();
  try {
    const address = "address" in server ? server.address() : null;
    const current = await observe("url" in server ? server.url :
      "http://127.0.0.1:" + (typeof address === "object" && address?.port));
    for (const [key, ref] of Object.entries(reference)) {
      const actual = current[key].value;
      const same = isDeepStrictEqual(ref.value, actual);
      const planned = (key.startsWith("active") && actual === "host") ||
        (key === "reserved" && typeof actual === "string" && actual.includes("紅軍")) ||
        (key === "late" && actual === "Game already started");
      const show = (v: unknown) => ref.action.startsWith("GET") && same ? "identical JSON" : JSON.stringify(v).slice(0, 150);
      rows.push({ id: target + "." + key, condition: target, action: ref.action,
        source: "server/main.py + lobby_routes.py + map_data_routes.py",
        entry: target === "node" ? "apps/local/backend.ts" : "apps/worker/index.ts",
        expected: show(ref.value), actual: show(actual),
        status: same ? "match" : planned ? "intentional" : "different",
        evidence: "transport/compare.ts:" + key + (ref.note ? " / " + ref.note : "") });
    }
  } finally {
    backend.dispose();
    await server.close();
  }
}
console.log(JSON.stringify(rows));
