import { expect, it, vi } from "vitest";
import { LocalBackend } from "./backend.ts";

it("deduplicates concurrent creates, isolates rooms and forgets the old process on restart", async () => {
  const backend = new LocalBackend();
  const post = (path: string, body: Record<string, unknown>) =>
    backend.http("POST", path, body) as Record<string, string>;
  const create = () => post("/create", { name: "Host", create_request_id: "a-replayable-request" });
  const [room, duplicate] = await Promise.all([Promise.resolve().then(create), Promise.resolve().then(create)]);
  expect(duplicate).toEqual(room);
  const other = post("/create", { name: "Other" });
  const { game_id } = room;
  expect(other.game_id).not.toBe(game_id);
  const host = { game_id, player_id: room.host_id, resume_token: room.resume_token };
  const guest = post("/join", { game_id, name: "Guest" });
  guest.game_id = game_id;
  expect(post("/choose-faction", { ...host, faction_id: "red_army", base_name: "北京" }).success).toBe(true);
  expect(post("/choose-faction", { ...guest, faction_id: "taiwan_green", base_name: "臺北" }).success).toBe(
    true,
  );
  for (const who of [host, guest]) expect(post("/ready", { ...who, ready: true }).success).toBe(true);
  expect(post("/start", host).success).toBe(true);
  const send = vi.fn();
  for (const [id, seat, token] of [
    [game_id, host.player_id, guest.resume_token],
    [game_id, "missing", host.resume_token],
    [other.game_id, host.player_id, host.resume_token],
    [game_id, other.host_id, other.resume_token],
  ]) {
    expect(backend.connect(id, seat, token, send)).toBeNull();
  }
  expect(send).not.toHaveBeenCalled();
  expect(backend.http("GET", "/lobby/" + other.game_id, {})).toMatchObject({ count: 1, started: false });
  const connection = backend.connect(game_id, host.player_id, host.resume_token, send)!;
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revision: 0, game_phase: "main" }));
  connection.close();
  backend.dispose();
  const restarted = new LocalBackend();
  expect(restarted.http("GET", "/lobby/" + game_id, {})).toEqual({ error: "Game not found" });
  expect(restarted.http("POST", "/resume", host)).toEqual({ error: "Game not found" });
  expect(restarted.connect(game_id, host.player_id, host.resume_token, send)).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  restarted.dispose();
});
