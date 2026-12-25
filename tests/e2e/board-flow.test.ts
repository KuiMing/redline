import { on, once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import { WebSocket } from "ws";
import { LocalBackend } from "../../apps/local/backend.ts";
import { startServer } from "../../apps/local/server.ts";
import type { RoomSave } from "../../apps/worker/storage.ts";
import type { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";
import { restore, snapshot } from "../../packages/engine/snapshot.ts";
import type { GameAction } from "../../packages/protocol/index.ts";
import type { PlayerView } from "../../packages/protocol/state.ts";

type View = ReturnType<Game["project"]> & Pick<PlayerView, "revision" | "error" | "last_action_result">;
type Deal = (game: Game) => void;
type Seat = { game_id: string; player_id: string; resume_token: string };

// Only the test process can arrange the board, before the first socket connects.
async function serve() {
  if (process.env.REDLINE_E2E === "worker") {
    const { startWorker } = await import("../worker/runtime.ts");
    const worker = await startWorker();
    return {
      url: worker.url, close: worker.close,
      async board(id: string, deal?: Deal) {
        const sql = await worker.storage(id);
        const [{ state }] = await sql.exec<{ state: string }>("SELECT state FROM room");
        const save: RoomSave = JSON.parse(state);
        const game = restore(save.session!.game);
        if (deal) {
          deal(game);
          save.session!.game = snapshot(game);
          await sql.exec("UPDATE room SET state=?", JSON.stringify(save));
          await worker.hibernate(id);
        }
        return game;
      },
    };
  }
  const backend = new LocalBackend();
  const server = await startServer(0, backend);
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      backend.dispose();
      await server[Symbol.asyncDispose]();
    },
    async board(id: string, deal?: Deal) {
      const game = backend["rooms"].get(id)!.game;
      deal?.(game);
      return game;
    },
  };
}

let server: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { server = await serve(); }, 30_000);
afterAll(async () => { await server?.close(); });

async function request<T = unknown>(path: string, body?: object) {
  const res = await fetch(server.url + path, body && { method: "POST", body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return await res.json() as T;
}

async function lobby([host, ...guests]: string[]) {
  const { game_id, host_id, resume_token } = await request<Record<string, string>>("/create", { name: host });
  const seats = [{ game_id, player_id: host_id, resume_token }];
  for (const name of guests) {
    const joined = await request<Record<string, string>>("/join", { game_id, name });
    expect(joined.error).toBeUndefined();
    seats.push({ game_id, player_id: joined.player_id, resume_token: joined.resume_token });
  }
  return seats;
}

function connect({ game_id, player_id, resume_token }: Seat) {
  const ws = new WebSocket(`${server.url.replace("http:", "ws:")}/ws/${game_id}/${player_id}`, resume_token);
  onTestFinished(() => ws.terminate());
  const frames = on(ws, "message", { close: ["close"] });
  async function read(): Promise<View> {
    const frame = await frames.next();
    if (frame.done) throw new Error(`Seat ${player_id} disconnected`);
    return JSON.parse(frame.value[0].toString());
  }
  return { ws, read };
}

async function table(roster: [string, string][], deal: Deal) {
  const seats = await lobby(roster.map(([name]) => name));
  for (const [i, seat] of seats.entries()) {
    expect(await request("/choose-faction", { ...seat, faction_id: roster[i][1] })).toMatchObject({ success: true });
    expect(await request("/ready", { ...seat, ready: true })).toMatchObject({ success: true });
  }
  expect(await request("/start", seats[0])).toMatchObject({ success: true });
  const id = seats[0].game_id;
  await server.board(id, game => {
    // Leave one base undecided in the lobby so no random opening event has run.
    expect(game.game_phase).toBe("base_selection");
    for (const player of game.players) {
      player.hand = [];
      player.deck.draw_pile = [];
      player.deck.discard_pile = [];
    }
    game.event_deck.draw_pile = [];
    game.event_deck.discard_pile = [];
    deal(game);
  });
  const sockets = seats.map(connect);
  async function receive(revision: number) {
    return Promise.all(sockets.map(async (socket, i) => {
      const view = await socket.read();
      expect(view.error, roster[i][0]).toBeUndefined();
      expect(view.revision).toBe(revision);
      const choice = view.pending_choice;
      if (choice) {
        expect(view.last_action_result).toBeUndefined();
        if (choice.player_id === seats[i].player_id) expect(choice.choice_id).toBeTruthy();
        else expect(choice).toMatchObject({ choice_id: null, cards: [], towns: [], options: [], targets: [] });
      }
      return view;
    }));
  }
  let revision = 0;
  const initial = await receive(revision);
  function act(action: GameAction, by = 0) {
    sockets[by].ws.send(JSON.stringify(action));
    return receive(++revision);
  }
  return { id, seats, initial, act };
}

test("M2: a guest and then the unready host cannot start or expose the three-seat room", async () => {
  const [host, alice, bob] = await lobby(["host", "Alice", "Bob"]);
  const path = `/lobby/${host.game_id}`;
  const before = await request(path);
  expect(before).toMatchObject({
    players: [[host.player_id, "host"], [alice.player_id, "Alice"], [bob.player_id, "Bob"]],
    host_id: host.player_id, count: 3, started: false,
    ready: { [host.player_id]: false, [alice.player_id]: false, [bob.player_id]: false },
  });
  expect(await request("/start", { game_id: host.game_id, player_id: alice.player_id }))
    .toEqual({ error: "Only host can start" });
  expect(await request(path)).toEqual(before);
  expect(await request("/start", host)).toEqual({ error: "All players must be ready before start" });
  expect(await request(path)).toEqual(before);
  const denied = connect(host);
  const closed = once(denied.ws, "close");
  expect(await denied.read()).toEqual({ error: "Resume authentication failed" });
  expect((await closed)[0]).toBe(1008);
});

const play = { action: "play_card", mode: "action", index: 0 } as const;
const red: [string, string] = ["紅軍", "red_army"];
const builder: [string, string] = ["BEN", "liberals"];

function card(game: Game, name: string) {
  const def = game.structured_cards.find(c => c.name === name)!;
  return new Card(name, def.type, def.resources);
}

// Historical board positions, not deferred base selections for the liberals.
function placeBuilder(game: Game, base: string) {
  game.game_phase = "main";
  game.pending_base_choices = {};
  game.players[0].base = base;
  game.players[0].organizations = { [base]: 1 };
}

function townAnswer(view: View, town: string): GameAction {
  const { towns, choice_id } = view.pending_choice;
  const index = towns.findIndex((entry: { town: string }) => entry.town === town);
  expect(index, town).toBeGreaterThanOrEqual(0);
  return { action: "resolve_choice", choice_id, index };
}

test("236: 一帶一路 南洋 waits for Red, then offers one free build on the handoff frame", async () => {
  const { seats, act } = await table([builder, red], game => {
    game.turn_phase = "event";
    game.event_deck.draw_pile = [game._event_by_name("belt_road_southeast")!];
    placeBuilder(game, "臺北");
    game.players[1].hand = [game._starter_card("追隨者")];
  });
  const advance = { action: "advance" } as const;
  for (const phase of ["event", "action"]) {
    for (const view of await act(advance)) {
      expect(view).toMatchObject({
        current_player_id: seats[0].player_id, turn_phase: phase, pending_choice: null, event_deck_count: 0,
        current_event: { name: "一帶一路 南洋", status: "auto_pending", progress: {
          settled: false, auto_target_player_id: seats[1].player_id,
        } },
      });
    }
  }
  const handoff = await act(advance);
  for (const view of handoff) {
    expect(view).toMatchObject({
      current_player_id: seats[1].player_id, turn_phase: "action", red_army_action_count: 0,
      current_event: { status: "auto", progress: { succeeded: true, settled: true } },
      pending_choice: { player_id: seats[1].player_id, choice_key: "event_build_organization", remaining_builds: 1 },
    });
    expect(view.players[1].orgs).toEqual({ 北京: 1 });
  }
  expect(handoff[1].pending_choice).toMatchObject({ region: "southeast_asia", free: true, ignore_distance: true });
  const final = await act(townAnswer(handoff[1], "曼谷"), 1);
  for (const view of final) {
    expect(view).toMatchObject({ current_player_id: seats[1].player_id, turn_phase: "action", pending_choice: null });
    expect(view.players[1].orgs).toEqual({ 北京: 1, 曼谷: 1 });
    expect(view.action_log.filter(s => s.includes("via event"))).toEqual(["[Turn 1] 紅軍 built organization in 曼谷 via event"]);
  }
  expect(final[1].players[1].hand).toEqual(["追隨者"]);
});

test("270: 歲月靜好 is settled alongside the scoped 香港城 build hand", async () => {
  const { id, seats, initial, act } = await table([builder, red], game => {
    placeBuilder(game, "香港城");
    game.event_deck.draw_pile = [game._event_by_name("quiet_times")!];
    game._start_event_phase();
    game.players[0].hand = [card(game, "組織經驗丙"), card(game, "組織經驗乙")];
    game.players[1].hand = [game._starter_card("樂捐者")];
  });
  const { event_notification } = await server.board(id);
  for (const [i, view] of initial.entries()) {
    expect(view).toMatchObject({
      game_phase: "main", turn_phase: "action", current_player_id: seats[0].player_id,
      pending_choice: null, event_modifiers: [], event_discard_count: 1,
      current_event: { name: "歲月靜好", status: "idle", result_text: "本次事件無效果", progress: {
        count: 0, required: 0, succeeded: true, settled: true, status: "idle",
      } },
    });
    expect(view.current_event).toEqual(event_notification);
    expect(view.pending_base_choices).toEqual({});
    expect(view.players).toMatchObject([
      { faction: "liberals", base: "香港城", orgs: { 香港城: 1 }, discard_pile: [],
        hand: i === 0 ? ["組織經驗丙", "組織經驗乙"] : ["未知手牌", "未知手牌"] },
      { faction: "red_army", base: "北京", orgs: { 北京: 1 }, hand: i === 1 ? ["樂捐者"] : ["未知手牌"] },
    ]);
  }
  const [owner, peer] = await act(play);
  expect(owner.pending_choice.queueable_card_names).toEqual(["組織經驗乙"]);
  expect(peer.pending_choice.queueable_card_names).toEqual([]);
  for (const view of [owner, peer]) expect(view.current_event).toEqual(event_notification);
});

test("278, 279: a separate second build keeps the first board, discard and seat-specific log", async () => {
  const { id, initial, act } = await table([builder, red], game => {
    const [actor] = game.players;
    placeBuilder(game, "香港城");
    actor.organizations.舊金山 = 1;
    // Draw the second card through play, not by replacing the hand between builds.
    actor.hand = [card(game, "組織經驗丙"), card(game, "領導")];
    actor.deck.draw_pile = [card(game, "組織經驗乙")];
  });
  for (const view of initial) {
    expect(view).toMatchObject({ turn_phase: "action", current_event: null, pending_choice: null, action_log: [] });
    expect(view.players[0].orgs).toEqual({ 香港城: 1, 舊金山: 1 });
  }
  const [first] = await act(play);
  expect(first.pending_choice).toMatchObject({ choice_key: "card_build_organization", source_name: "組織經驗丙", remaining_builds: 1 });
  const built = await act(townAnswer(first, "澳門"));
  const orgs = { 香港城: 1, 舊金山: 1, 澳門: 1 };
  for (const view of built) {
    expect(view.pending_choice).toBeNull();
    expect(view.players[0].orgs).toEqual(orgs);
    expect(view.players[0].discard_pile).toEqual(["組織經驗丙"]);
    expect(view.action_log).toEqual(["[Turn 1] BEN played 組織經驗丙", "[Turn 1] BEN built organization in 澳門 via 組織經驗丙"]);
  }
  const drawn = await act(play);
  for (const [i, view] of drawn.entries()) {
    expect(view.players[0].hand).toEqual([i === 0 ? "組織經驗乙" : "未知手牌"]);
    expect(view.action_log.slice(0, 2)).toEqual(built[i].action_log);
    expect(view.action_log).toContain(`[Turn 1] BEN 因領導${i === 0 ? "抽到：組織經驗乙" : "抽了 1 張牌"}`);
  }
  expect(drawn[1].action_log.join("\n")).not.toContain("組織經驗乙");
  const second = await act(play);
  expect(second[0].pending_choice).toMatchObject({ source_name: "組織經驗乙", remaining_builds: 2 });
  expect(second[0].pending_choice.choice_id).not.toBe(first.pending_choice.choice_id);
  for (const view of second) expect(view.players[0].orgs).toEqual(orgs);
  const [next] = await act(townAnswer(second[0], "廣州"));
  expect(next.pending_choice.remaining_builds).toBe(1);
  const final = await act(townAnswer(next, "長沙"));
  for (const [i, view] of final.entries()) {
    expect(view).toMatchObject({ turn: 1, turn_phase: "action", pending_choice: null, current_event: null });
    expect(view.players[0].orgs).toEqual({ ...orgs, 廣州: 1, 長沙: 1 });
    expect(view.players[1].orgs).toEqual({ 北京: 1 });
    expect(view.players[0].discard_pile).toEqual(["組織經驗丙", "領導", "組織經驗乙"]);
    expect(view.action_log).toEqual([...drawn[i].action_log, "[Turn 1] BEN played 組織經驗乙",
      "[Turn 1] BEN built organization in 廣州 via 組織經驗乙", "[Turn 1] BEN built organization in 長沙 via 組織經驗乙"]);
  }
  expect((await server.board(id)).turn_log.built_towns).toEqual(["澳門", "廣州", "長沙"]);
});

test("291: 企業人脈 returns the exact 交通經驗乙 slot result only to its owner", async () => {
  const { initial, act } = await table([["BEN", "tibet_family"], red], game => {
    expect(game.set_base_choice(game.players[0].id, "德拉敦")).toEqual({ success: true });
    game.players[0].hand = [card(game, "企業人脈")];
    game.purchase_area = [
      ...game._static_purchase_cards(), card(game, "合作談判"), card(game, "交通經驗乙"), card(game, "模仿戰術"),
    ];
  });
  expect(initial[0].players[0]).toMatchObject({ faction: "tibet_dehradun", moves_left: 0 });
  const [pending] = await act(play);
  const { choice_key, cards, choice_id } = pending.pending_choice;
  expect(choice_key).toBe("use_purchase_area_card");
  const index = cards.findIndex((entry: { name: string }) => entry.name === "交通經驗乙");
  expect(cards[index]).toEqual({ name: "交通經驗乙", zone: "purchase_area", zone_label: "購買區槽位 8" });
  const views = await act({ action: "resolve_choice", choice_id, index });
  expect(views[0].last_action_result).toEqual({
    success: true, chosen_card: "交通經驗乙", purchase_index: 7, zone_label: "購買區槽位 8",
  });
  expect(views[1].last_action_result).toBeUndefined();
  for (const view of views) {
    expect(view.pending_choice).toBeNull();
    expect(view.players[0]).toMatchObject({ moves_left: 4, hand: [], discard_pile: ["企業人脈"] });
    expect(view.purchase_area).toEqual(initial[0].purchase_area);
  }
});

test("406, 411: Red ends the round; only 哈薩克 sees the two 伊塔事件 draws", async () => {
  const { seats, initial, act } = await table([
    red, ["哈薩克", "kazakh"], ["旁觀玩家", "hong_kong"],
  ], game => {
    const [, owner, observer] = game.players;
    game.event_deck.draw_pile = [game._event_by_name("quiet_times")!];
    expect(game.set_base_choice(observer.id, "香港城")).toEqual({ success: true });
    game.current_player_index = 0;
    // 阿拉木圖 plus six more 北國 towns and three inside the wall trigger the era.
    const north = ["楚城", "塔拉茲", "奇姆肯特", "巴爾喀什", "卡拉干達", "阿克鬥卡"];
    for (const town of [...north, "阿勒泰", "塔城", "伊寧"]) owner.organizations[town] = 1;
    owner.deck.draw_pile = [game._starter_card("樂捐者"), game._starter_card("追隨者")];
  });
  for (const view of initial) {
    expect(view).toMatchObject({ current_player_id: seats[0].player_id, turn: 1, pending_choice: null, active_eras: [] });
    expect(view.players).toMatchObject([
      { faction: "red_army", base: "北京", hand: [] },
      { faction: "kazakh", base: "阿拉木圖", hand: [], deck_count: 2 },
      { faction: "hong_kong", base: "香港城", hand: [] },
    ]);
  }
  const views = await act({ action: "advance" });
  for (const [i, view] of views.entries()) {
    expect(view).toMatchObject({
      turn: 2, current_player_id: seats[1].player_id, turn_phase: "action", pending_choice: null,
      era_notification: { id: "kazakh", name: "[哈薩克]伊塔事件" },
    });
    expect(view.players[1]).toMatchObject({ deck_count: 0, hand: i === 1 ? ["追隨者", "樂捐者"] : ["未知手牌", "未知手牌"] });
    const draw = i === 1 ? "抽到：追隨者、樂捐者" : "抽了 2 張牌";
    expect(view.action_log.filter(line => line.includes("因時代關卡效果"))).toEqual([`[Turn 2] 哈薩克 因時代關卡效果${draw}`]);
    const drawn = view.era_notification.runtime_effects?.revolution_counterattack?.drawn?.[seats[1].player_id];
    expect(drawn).toEqual(view.players[1].hand);
    if (i === 1) continue;
    expect(view.players[1]).toMatchObject({ hand_variants: [null, null], hand_action_legality: [null, null] });
    const { last_action_result, ...state } = view;
    expect(await connect(seats[i]).read()).toEqual(state);
    // Scan the entire frame: the hand and log alone cannot rule out a leak in a notification.
    const leaked = Object.entries(view).filter(([, value]) => /追隨者|樂捐者/.test(JSON.stringify(value)));
    expect(leaked.map(([field]) => field)).toEqual([]);
  }
});
