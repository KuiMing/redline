import { on } from "node:events";
import { expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { nextAlarm, type RoomSave } from "../../apps/worker/storage.ts";
import { Card } from "../../packages/engine/models.ts";
import { restore, snapshot } from "../../packages/engine/snapshot.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { startWorker } from "./runtime.ts";

it.each([false, true])("resumes the AI turn across hibernation, payable 盟旗學校: %s", async (payable) => {
  const worker = await startWorker();
  onTestFinished(worker.close);
  async function post(path: string, body: object) {
    const response = await fetch(worker.url + path, { method: "POST", body: JSON.stringify(body) });
    expect(response.status, path).toBe(200);
    const result = (await response.json()) as Record<string, string>;
    expect(result.error, path).toBeUndefined();
    return result;
  }
  const { game_id, host_id, resume_token } = await post("/create", { name: "Host", ai_red_army: true });
  const host = { game_id, player_id: host_id, resume_token };
  await post("/choose-faction", { ...host, faction_id: "mongol" });
  await post("/ready", { ...host, ready: true });
  await post("/start", host);
  const sql = await worker.storage(game_id);
  async function read(): Promise<RoomSave> {
    const [{ state }] = await sql.exec<{ state: string }>("SELECT state FROM room");
    return JSON.parse(state);
  }

  // Seed only the board and decks via the test process. The human hands off over
  // the real socket; all AI steps, timers and commits run inside RoomDO.
  const initial = await read();
  const game = restore(initial.session!.game);
  const [human, red] = game.players;
  expect(red).toMatchObject({ id: game.ai_red_army_player_id, base: "北京", organizations: { 北京: 1 } });
  expect(Object.keys(game.pending_base_choices)).toEqual([host_id]);
  const idle = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [idle, idle];
  expect(game.set_base_choice(host_id, "烏蘭巴托")).toEqual({ success: true });
  human.organizations.天津 = 1;
  const resource = () => new Card("追隨者", "propaganda", { propaganda: 1 });
  human.hand = Array.from({ length: 5 }, resource);
  const cost = resource();
  red.hand = payable ? [cost] : [];
  red.deck.draw_pile = Array.from({ length: 6 }, resource);
  red.moves_left = 0;
  game.purchase_area = [];
  game.purchase_deck.draw_pile = [];
  initial.session!.game = snapshot(game);
  await sql.exec("UPDATE room SET state=?", JSON.stringify(initial));
  await worker.hibernate(game_id);

  const ws = new WebSocket(`${worker.url.replace("http:", "ws:")}/ws/${game_id}/${host_id}`, resume_token);
  onTestFinished(() => ws.terminate());
  const frames = on(ws, "message", { close: ["close"] });
  async function next(): Promise<PlayerView> {
    const frame = await frames.next();
    if (frame.done) throw new Error("Unexpected disconnect");
    return JSON.parse(frame.value[0].toString());
  }
  const start = await next();
  expect(start.current_player_id).toBe(host_id);
  expect(start.players[1].hand).toEqual(payable ? ["未知手牌"] : []);
  ws.send(JSON.stringify({ action: "advance" }));
  expect(await next()).toMatchObject({ revision: start.revision + 1, current_player_id: red.id });
  const first = await next();
  expect(first).toMatchObject({ revision: start.revision + 2, current_player_id: red.id });
  expect(first).not.toHaveProperty("red_army_state_security_targets");
  const declared = await read();
  expect(declared.session!.deadline).toMatchObject({ kind: "ai", key: red.id, revision: first.revision });
  if (payable) {
    expect(first.pending_choice).toMatchObject({ player_id: red.id, choice_id: null, targets: [] });
    expect(restore(declared.session!.game).pending_choice?.choice_id).toBeTruthy();
    await worker.hibernate(game_id);
    const paid = await next();
    expect(paid).toMatchObject({
      revision: first.revision + 1,
      current_player_id: red.id,
      pending_choice: null,
      last_action_result: { name: "國安部", town: "天津" },
    });
    const saved = await read();
    expect(saved.revision).toBe(declared.revision + 1);
    expect(saved.session!.deadline).toMatchObject({ kind: "ai", key: red.id, revision: paid.revision });
  } else {
    expect(first).toMatchObject({ pending_choice: null, last_action_result: { name: "政工部" } });
  }
  await worker.hibernate(game_id);
  const handoff = await next();
  expect(handoff).toMatchObject({
    revision: first.revision + (payable ? 2 : 1),
    current_player_id: host_id,
    turn: 2,
    pending_choice: null,
    ai_red_army: { status: { state: "idle" } },
  });
  const done = await read();
  expect(done.revision).toBe(declared.revision + (payable ? 2 : 1));
  expect(done.session!.revision).toBe(handoff.revision);
  expect(done.session!.deadline).toBeNull();
  expect(nextAlarm(done)).toBeNull();
  const [mongol, ai] = restore(done.session!.game).players;
  expect(mongol.organizations).toEqual(payable ? { 烏蘭巴托: 1 } : { 烏蘭巴托: 1, 天津: 1 });
  expect(ai.deck.discard_pile).toEqual(payable ? [cost] : []);
  await worker.hibernate(game_id);
  ws.send(JSON.stringify({ action: "ack_ai_red_army" }));
  expect((await next()).revision).toBe(handoff.revision);
  expect((await read()).revision).toBe(done.revision);
}, 25_000);
