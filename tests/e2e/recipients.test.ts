import { execFile } from "node:child_process";
import { on } from "node:events";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { expect, onTestFinished, test } from "vitest";
import { WebSocket } from "ws";
import { LocalBackend, presentation } from "../../apps/local/backend.ts";
import { type Backend, startServer } from "../../apps/local/server.ts";
import { candidates } from "../../packages/ai/index.ts";
import { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";
import { GameRandom } from "../../packages/engine/random.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { Session } from "../../packages/room/session.ts";

type View = ReturnType<Game["project"]> & Pick<PlayerView, "revision" | "error" | "last_action_result">;
const play = { action: "play_card", mode: "action", index: 0 };
const picker = "intel_network_internal_conflict_targets";
const piles = (view: View) => view.players.map(p => p.discard_pile);
const lines = (logs: string[]) => logs.map(line => `[Turn 1] ${line}`);

function card(game: Game, name: string) {
  const def = game.structured_cards.find(c => c.name === name)!;
  return new Card(name, def.type, def.resources);
}

function deal(name = "情報網", count = 4, redFirst = false) {
  const ids = ["p1", "p2", "p3", "p4"].slice(0, count);
  const game = new Game(ids.map(id => [id, id.toUpperCase()]), "sample_53", {
    p1: redFirst ? "red_army" : "liberals", p2: redFirst ? "liberals" : "red_army",
    p3: "taiwan_green", p4: "minyun",
  }, new GameRandom(57));
  // Skip the liberals' base selection before the opening event is drawn.
  game.game_phase = "main";
  game.pending_base_choices = {};
  for (const player of game.players) player.hand = [];
  game.players[0].hand = [card(game, name)];
  return game;
}

// Exercise the shared Session over the existing Node loopback transport, without a setup route.
async function table(game: Game, http: Backend["http"] = () => undefined) {
  const room = new Session(game, presentation, () => {});
  const server = await startServer(0, {
    http,
    connect: (gid, id, token, send) => gid === game.id && token === `seat-${id}` ? room.connect(id, send) : null,
  });
  onTestFinished(async () => {
    room.dispose();
    await server[Symbol.asyncDispose]();
  });
  const { port } = server.address() as AddressInfo;
  function connect(id: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${game.id}/${id}`, `seat-${id}`);
    const frames = on(ws, "message", { close: ["close"] });
    async function read(): Promise<View> {
      const frame = await frames.next();
      if (frame.done) throw new Error(`${id} disconnected`);
      return JSON.parse(frame.value[0].toString());
    }
    return { id, ws, read };
  }
  const seats = game.players.filter(p => p.id !== game.ai_red_army_player_id).map(p => connect(p.id));
  const views = await Promise.all(seats.map(s => s.read()));
  async function act(data: object, by = 0) {
    seats[by].ws.send(JSON.stringify(data));
    return readUpdate();
  }
  async function readUpdate() {
    const revision = views[0].revision + 1;
    await Promise.all(seats.map(async (seat, i) => {
      const view = await seat.read();
      views[i] = view;
      expect(view.error).toBeUndefined();
      expect(view.revision).toBe(revision);
      const choice = view.pending_choice;
      if (!choice) return;
      expect(view.last_action_result).toBeUndefined();
      if (choice.player_id === seat.id) expect(choice.choice_id).toBeTruthy();
      else expect(choice).toMatchObject({ choice_id: null, cards: [], options: [], targets: [] });
    }));
    return views[0];
  }
  async function reject(data: object, error: string, by = 0) {
    const before = room.save();
    seats[by].ws.send(JSON.stringify(data));
    expect(await seats[by].read(), JSON.stringify(data)).toEqual({ ...views[by], error });
    expect(room.save()).toEqual(before);
  }
  const answer = (fields: object, by = 0) => act({
    action: "resolve_choice", choice_id: views[by].pending_choice.choice_id, ...fields,
  }, by);
  async function openPicker() {
    const option = (await act(play)).pending_choice;
    expect(option.choice_key).toBe("choose_one");
    const view = await answer({ index: 0 });
    const others = game.players.slice(1);
    expect(view.pending_choice).toMatchObject({
      player_id: "p1", choice_key: picker, type: "target_choice", multi_select: true, cancellable: true,
      count: others.length, min_count: 1, targets: others.map(p => ({ id: p.id, label: p.name })),
    });
    expect(view.pending_choice.choice_id).not.toBe(option.choice_id);
    expect(view.static_purchase_supply).toEqual(game.static_purchase_supply);
    expect(piles(view)).toEqual([["情報網"], ...others.map(p => p.deck.discard_pile.map(c => c.name))]);
    return view;
  }
  return { room, views, act, answer, reject, openPicker, connect, readUpdate, url: `http://127.0.0.1:${port}` };
}

test.each([
  { n: 1007, ids: ["p2", "p4"], prior: true },
  { n: 1008, ids: ["p3"] },
  { n: 1009, ids: ["p4", "p2", "p3"] },
  { n: 1010, ids: ["p2"], count: 2 },
  { n: 1013, ids: ["p4", "p2"], index: [2, 0] },
  { n: 1016, ids: ["p2", "p3"], ai: true },
  { n: 1017, ids: ["p4"], redFirst: true },
])("$n 情報網 A: only selected opponents receive 內鬥, in submission order", async ({ ids, count, prior, index, ai, redFirst }) => {
  const game = deal("情報網", count, redFirst);
  if (prior) game.players[1].deck.discard_pile.push(game._starter_card("追隨者"));
  if (ai) {
    game.players[1].name = "AI 紅軍";
    game.ai_red_army_player_id = "p2";
  }
  const { openPicker, answer, views } = await table(game);
  const before = await openPicker();
  const final = await answer(index ? { index } : { target_player_ids: ids });
  expect(final.last_action_result).toMatchObject({ success: true, target_player_ids: ids });
  for (const other of views.slice(1)) expect(other.last_action_result).toBeUndefined();
  const logs = ids.map(id => `${game.players.find(p => p.id === id)!.name} gained 1 card(s): 內鬥`);
  for (const view of views) {
    expect(view.pending_choice).toBeNull();
    expect(view.players[0].hand).toEqual([]);
    expect(piles(view)).toEqual(before.players.map(p => ids.includes(p.id) ? [...p.discard_pile, "內鬥"] : p.discard_pile));
    const supply = before.static_purchase_supply;
    expect(view.static_purchase_supply).toEqual({ ...supply, 內鬥: supply.內鬥 - ids.length });
    expect(view.action_log.slice(before.action_log.length)).toEqual(lines(logs));
    expect(view.action_log.filter(line => line.endsWith("P1 played 情報網"))).toHaveLength(1);
  }
});

test.each([
  { n: 1014, 內鬥: 1, 分神: 3, ids: ["p2", "p3", "p4"], received: [["內鬥"], ["分神", "分神"], ["分神"]],
    logs: ["P2 gained 1 card(s): 內鬥", "內鬥供應已空：以 2 張分神替代（情報網）", "P3 gained 2 card(s): 分神、分神",
      "內鬥供應已空：以 1 張分神替代（情報網）", "P4 gained 1 card(s): 分神"] },
  { n: 1015, 內鬥: 0, 分神: 0, ids: ["p2", "p4"], received: [[], [], []],
    logs: Array(2).fill("內鬥與分神供應皆空，無法放置（情報網）") },
])("$n 情報網 A: finite supply logs only actual gains", async ({ 內鬥, 分神, ids, received, logs }) => {
  const game = deal();
  Object.assign(game.static_purchase_supply, { 內鬥, 分神 });
  const { openPicker, answer } = await table(game);
  const before = await openPicker();
  const final = await answer({ target_player_ids: ids });
  expect(final.pending_choice).toBeNull();
  expect(piles(final).slice(1)).toEqual(received);
  expect(final.static_purchase_supply).toMatchObject({ 內鬥: 0, 分神: 0 });
  expect(final.action_log.slice(before.action_log.length)).toEqual(lines(logs));
});

test("1011–1012, 1024–1025: malformed, self, forged and stale answers leave the same picker usable", async () => {
  const { act, reject, answer } = await table(deal());
  const expired = (await act(play)).pending_choice.choice_id;
  const { choice_id } = (await answer({ index: 0 })).pending_choice;
  const resolve = { action: "resolve_choice", choice_id };
  for (const target_player_ids of [[], ["p2", "p2"], ["p2", "p3", "p4", "ghost"], [2], "p2"]) {
    await reject({ ...resolve, target_player_ids }, "Invalid action");
  }
  for (const fields of [{}, { index: [true] }, { index: [1, 1] }, { index: [0], target_player_ids: ["p2"] }]) {
    await reject({ ...resolve, ...fields }, "Invalid action");
  }
  for (const index of [0, []]) await reject({ ...resolve, index }, "情報網必須選擇 1 至 3 位其他玩家");
  for (const prefix of [[], ["p2"]]) {
    await reject({ ...resolve, target_player_ids: [...prefix, "p1"] }, "情報網不能選擇自己");
    await reject({ ...resolve, target_player_ids: [...prefix, "ghost"] }, "情報網只能選擇其他有效玩家");
  }
  await reject({ ...resolve, index: [0, 9] }, "Invalid choice index");
  for (const data of [{ ...resolve, target_player_ids: ["p2"] }, { action: "cancel_choice", choice_id }]) {
    await reject(data, "Not your turn", 1);
    await reject({ ...data, choice_id: expired }, "Stale pending choice");
  }
  const final = await answer({ target_player_ids: ["p2", "p4"] });
  expect(final.pending_choice).toBeNull();
  expect(piles(final)).toEqual([["情報網"], ["內鬥"], [], ["內鬥"]]);
});

test("1018, 1020: cancel A, replay the same card and dissolve only the selected organization with B", async () => {
  const game = deal("情報網", 2);
  game.players[0].organizations = { 北京: 1 };
  Object.assign(game.players[1], { faction_id: "hong_kong", base: "香港城", organizations: { 天津: 1 } });
  const { openPicker, act, answer, room } = await table(game);
  const { choice_id } = (await openPicker()).pending_choice;
  const reset = await act({ action: "cancel_choice", choice_id });
  expect(reset.last_action_result).toMatchObject({ success: true, cancelled: true, choice_key: picker });
  expect(reset.pending_choice).toBeNull();
  expect(reset.static_purchase_supply).toEqual(game.static_purchase_supply);
  expect(reset.action_log.join("\n")).not.toContain("gained");
  expect(room.game.players[0].hand).toEqual(game.players[0].hand);
  expect(piles(reset)).toEqual([[], []]);
  expect((await act(play)).pending_choice.choice_key).toBe("choose_one");
  const choice = (await answer({ index: 1 })).pending_choice;
  expect(choice).toMatchObject({ choice_key: "intel_network_dissolve_target", targets: [{ player_id: "p2", town: "天津" }] });
  expect(choice).not.toHaveProperty("multi_select");
  const final = await answer({ index: 0 });
  expect(final.players[1].orgs).toEqual({});
  expect(piles(final)).toEqual([["情報網"], []]);
});

function redPickerDeal() {
  const game = deal("情報網", 4, true);
  game.players[2].organizations = { 臺北: 1, 臺中: 1, 臺南: 1 };
  return game;
}

test("1023: Red policy submits sorted indices from its own WebSocket view", async () => {
  const { openPicker, act } = await table(redPickerDeal());
  const view = await openPicker();
  const [action] = candidates(view, "p1", presentation.factions, presentation.cardPresentation.cards);
  expect(action).toEqual({ action: "resolve_choice", choice_id: view.pending_choice.choice_id, index: [0, 1, 2] });
  expect(piles(await act(action))).toEqual([["情報網"], ["內鬥"], ["內鬥"], ["內鬥"]]);
});

test("1023: MCP lists 情報網 recipient IDs and limits, then resolves by indices", async () => {
  const game = redPickerDeal();
  const backend = new LocalBackend();
  const { openPicker, readUpdate, url } = await table(game, backend.http.bind(backend));
  const view = await openPicker();
  const { stdout } = await promisify(execFile)(
    "uv", ["run", "--frozen", "python", "-B", "tests/e2e/mcp_recipients.py", game.id],
    {
      timeout: 15_000,
      env: { ...process.env, PYTHONPATH: process.cwd(), REDLINE_BASE_URL: url, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
    },
  );
  expect(JSON.parse(stdout)).toMatchObject({
    kind: "resolve_pending_choice", choice_key: picker, choice_type: "target_choice", choice_id: view.pending_choice.choice_id,
    use_indices_param: true, count: 3, min_count: 1, index_range: [0, 2],
    targets: [{ id: "p2" }, { id: "p3" }, { id: "p4" }],
  });
  const final = await readUpdate();
  expect(final.pending_choice).toBeNull();
  expect(final.last_action_result).toMatchObject({ success: true, target_player_ids: ["p4", "p2"] });
  expect(piles(final)).toEqual([["情報網"], ["內鬥"], [], ["內鬥"]]);
}, 20_000);

test("396–397, 1022: 離間 rejects bad targets before spending the card, then uses play-time IDs", async () => {
  const { act, reject } = await table(deal("離間"));
  for (const target_player_ids of [[], [null], ["p2", "p3", "p4", "ghost"]]) {
    await reject({ ...play, target_player_ids }, "Invalid action");
  }
  for (const id of ["p1", "ghost"]) await reject({ ...play, target_player_ids: [id] }, "離間只能選擇其他有效玩家");
  const final = await act({ ...play, target_player_ids: ["p3"] });
  expect(final.pending_choice).toBeNull();
  expect(piles(final)).toEqual([["離間"], [], ["內鬥"], []]);
});

test.each([3, 2])("398–399: 離間 defaults only to a sole opponent (%i players)", async count => {
  const { act, reject } = await table(deal("離間", count));
  if (count === 3) await reject(play, "離間必須選擇 1 至 3 位其他玩家");
  else expect(piles(await act(play))).toEqual([["離間"], ["內鬥"]]);
});

test("400: borrowed 離間 takes IDs with the card index and returns to the same slot", async () => {
  const game = deal("企業人脈");
  game.purchase_area = [card(game, "領導"), card(game, "離間")];
  const { act, answer } = await table(game);
  expect((await act(play)).pending_choice.choice_key).toBe("use_purchase_area_card");
  const final = await answer({ index: 1, target_player_ids: ["p2", "p4"] });
  expect(final.purchase_area).toEqual(["領導", "離間"]);
  expect(final.players[0].hand).toEqual([]);
  expect(piles(final)).toEqual([["企業人脈"], ["內鬥"], [], ["內鬥"]]);
});

test.each([["領導", "情報網"], ["情報網", "爆料黑幕"]])("991–993, 1026: %s canceled by %s before effects; result is frame-only", async (played, reaction) => {
  const game = deal(reaction, 2, true);
  game.current_player_index = 1;
  game.players[1].hand = [card(game, played)];
  const { act, answer, reject, views, connect, room } = await table(game);
  await reject(play, "Not your turn");
  const choice = (await act(play, 1)).pending_choice;
  expect(choice).toMatchObject({ type: "reaction_choice", player_id: "p1", acting_player_id: "p2",
    played_card_name: played, cards: [{ name: reaction, card_index: 0 }] });
  expect(views[1].players[1].hand).toEqual([]);
  await reject({ action: "resolve_choice", choice_id: choice.choice_id, index: 1 }, "Not your pending choice", 1);
  const reactor = await answer({ index: 1 });
  expect(reactor.players[0].hand).toHaveLength(reaction === "情報網" ? 0 : 1);
  expect(reactor.last_action_result).toMatchObject({ success: true, canceled: true });
  const { last_action_result, ...state } = views[1];
  expect(last_action_result).toEqual({ canceled: true, canceled_card: played, reaction_card: reaction });
  expect(state).toMatchObject({ current_player_id: "p2", pending_choice: null, static_purchase_supply: game.static_purchase_supply });
  expect(state.players[1].hand).toEqual([]);
  expect(piles(views[1])).toEqual([[reaction], [played]]);
  expect(room.game).not.toHaveProperty("last_action_result");
  expect(await connect("p2").read()).toEqual(state);
});

test("1019, 1026: after a pass, only the actor confirms A and triggers 商貿組織 once", async () => {
  const game = deal();
  game.players[0].faction_id = "federalists";
  game.players[0].deck.draw_pile = [game._starter_card("追隨者")];
  game.players[1].hand = [card(game, "爆料黑幕")];
  const { act, answer, views } = await table(game);
  expect((await act(play)).pending_choice).toMatchObject({ type: "reaction_choice", player_id: "p2" });
  expect((await answer({ index: 0 }, 1)).pending_choice.choice_key).toBe("choose_one");
  const pending = await answer({ index: 0 });
  expect(pending.pending_choice).toMatchObject({ choice_key: picker, player_id: "p1" });
  expect(piles(pending)).toEqual([["情報網"], [], [], []]);
  expect(pending.players[0].hand).toEqual([]);
  const final = await answer({ target_player_ids: ["p2"] });
  expect(piles(final)).toEqual([["情報網"], ["內鬥"], [], []]);
  expect(final.players[0].hand).toEqual(["追隨者"]);
  expect(final.action_log.filter(line => line.includes("triggered 商貿組織"))).toHaveLength(1);
  expect(views[1].players[1].hand).toEqual(["爆料黑幕"]);
});

test("1367: 統戰部 draws once during the event and restores that phase", async () => {
  const game = deal("領導", 3, true);
  game.turn_phase = "event";
  game.players[0].deck.draw_pile = [game._starter_card("追隨者")];
  const { room, act, views } = await table(game);
  expect(views[0]).toMatchObject({ turn_phase: "event", red_army_action_count: 0 });
  const final = await act({ action: "faction_action", name: "統戰部" });
  expect(final.last_action_result).toEqual({ name: "統戰部", drawn: 1 });
  expect(final.players[0].hand).toEqual(["領導", "追隨者"]);
  expect(views[1].players[0].hand).toEqual(["未知手牌", "未知手牌"]);
  for (const view of views) expect(view).toMatchObject({ turn_phase: "event", red_army_action_count: 1 });
  expect(room.game.turn_phase).toBe("event");
});

test("1739: 國安部 with no targets reports the reason without spending an action", async () => {
  const game = deal("領導", 3, true);
  game.players[0].hand = [];
  for (const p of game.players.slice(1)) p.organizations = {};
  const { reject } = await table(game);
  await reject({ action: "faction_action", name: "國安部" }, expect.stringContaining("沒有可以瓦解的組織"));
});
