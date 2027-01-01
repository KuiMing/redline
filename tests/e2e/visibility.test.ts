import type { Page } from "playwright";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { checkHands, dismissAnnouncements, dispatch, startGame, view } from "./game.ts";
import { launchBrowser, recordScenario, startServer } from "./local.ts";

// Browser globals from app.js and leaflet_game_map_logic.js.
declare const ws: WebSocket;
declare const mapWs: WebSocket;
declare function selectTownForCurrentMapAction(town: string): void;

beforeEach(recordScenario);

// The iframe also updates window.lastGameState via postMessage. Observe each native
// socket separately so one healthy connection cannot mask a missing or wrong frame.
async function watch(page: Page, id: string, connect: () => Promise<unknown>) {
  const opened = page.waitForEvent("websocket", (socket) =>
    new URL(socket.url()).pathname.endsWith(`/${id}`),
  ).then((socket) => {
    const received: PlayerView[] = [];
    const sent: unknown[] = [];
    socket.on("framereceived", ({ payload }) => received.push(JSON.parse(payload.toString())));
    socket.on("framesent", ({ payload }) => sent.push(JSON.parse(payload.toString())));
    async function next() {
      if (!received.length) await socket.waitForEvent("framereceived", { timeout: 15_000 });
      const state = received.shift()!;
      checkHands(state, id);
      if (state.current_player_id !== id) expect(state.map.legal_organization_moves).toEqual({});
      expect(JSON.stringify(state)).not.toMatch(
        /"(?:resume_token|device_id|draw_pile|cardInstanceId|private_messages|resolution_stack|remaining_candidates)":/,
      );
      return state;
    }
    return { next, sent, socket };
  });
  const [wire] = await Promise.all([opened, connect()]);
  return wire;
}

async function table(count: number, names: string[] = []) {
  const server = await startServer({ reaction: true });
  onTestFinished(server.stop);
  const browser = await launchBrowser();
  onTestFinished(() => browser.close());
  const { pages, players } = await startGame(browser, server.url, count, "sample_53", false, names);
  const ids = [...players.keys()];
  const wires = await Promise.all(pages.map(async (page, i) => {
    const initial = await view(page);
    const wire = await watch(page, ids[i], () => page.evaluate(() => ws.close()));
    expect(await wire.next()).toEqual(initial);
    return wire;
  }));
  const broadcast = () => Promise.all(wires.map((wire) => wire.next()));
  return { pages, ids, wires, broadcast, url: server.url };
}

function privateChoice(states: PlayerView[], owner: number, id: string, revision: number) {
  const choice = states[owner].pending_choice!;
  expect(choice.choice_id).toMatch(/\S/);
  for (const [i, state] of states.entries()) {
    expect(state.revision).toBe(revision);
    expect(state.error).toBeUndefined();
    expect(state.last_action_result).toBeUndefined();
    expect(state.pending_choice?.player_id).toBe(id);
    if (i === owner) continue;
    expect(state.pending_choice).toMatchObject({
      choice_id: null, cards: [], targets: [], towns: [], options: [], queueable_card_names: [],
    });
    if (choice.type === "town_choice") {
      expect(state.pending_choice).toMatchObject({ prompt: "等待其他玩家完成選擇。" });
    }
    expect(JSON.stringify(state)).not.toContain(choice.choice_id);
  }
  return choice;
}

test("a disconnected responder times out, the next gets a fresh window and only the actor sees the draw", async () => {
  const { pages, ids, wires, broadcast, url } = await table(3);
  const [red, actor, other] = pages;
  const { gameId, resumeToken } = await red.evaluate(() => window.RedlineSession.current());
  const before = await Promise.all(pages.map(view));
  const hands = before.map((state, i) => state.players.find((p) => p.id === ids[i])!.hand);
  const start = Date.now();
  await dispatch(actor, "play_card", { mode: "action", index: 0 });
  const first = await broadcast();
  const original = privateChoice(first, 0, ids[0], before[0].revision + 1);
  expect(original).toMatchObject({
    type: "reaction_choice", played_card_name: "領導", cards: [{ name: "爆料黑幕", card_index: 0 }],
  });
  for (const peer of first.slice(1)) {
    expect(peer.pending_choice).toMatchObject({ source_name: "等待反應" });
    expect(JSON.stringify(peer.pending_choice)).not.toContain("爆料黑幕");
  }
  await dispatch(actor, "resolve_choice", { choice_id: original.choice_id, index: 1 });
  expect(await wires[1].next()).toEqual({ ...first[1], error: "Not your pending choice" });
  await Promise.all([wires[0].socket.waitForEvent("close"), red.evaluate(() => ws.close())]);
  await red.goto("about:blank");

  const second = await Promise.all([wires[1].next(), wires[2].next()]);
  expect(Date.now() - start).toBeGreaterThanOrEqual(10_000);
  const pending = privateChoice(second, 1, ids[2], first[0].revision + 1);
  expect(pending.cards).toEqual([{ name: "情報網", card_index: 0 }]);
  expect(pending.choice_id).not.toBe(original.choice_id);
  expect(JSON.stringify(second[0].pending_choice)).not.toContain("情報網");
  await dispatch(other, "resolve_choice", { choice_id: original.choice_id, index: 1 });
  expect(await wires[2].next()).toEqual({ ...second[1], error: "Stale pending choice" });

  const resumed = red.waitForResponse(`${url}/resume`);
  wires[0] = await watch(red, ids[0], () => red.goto(url));
  const response = await resumed;
  expect(response.status()).toBe(200);
  const { resume_token, ...identity } = await response.json();
  expect(resume_token === resumeToken).toBe(true);
  expect(identity).toEqual({
    success: true, started: true, game_id: gameId, player_id: ids[0], name: "P1",
    faction_id: "red_army", base: "北京",
  });
  const returned = await wires[0].next();
  privateChoice([returned, ...second], 2, ids[2], second[0].revision);
  expect(returned.players.find((p) => p.id === ids[0])!.hand).toEqual(hands[0]);

  const final = await broadcast();
  expect(Date.now() - start).toBeGreaterThanOrEqual(20_000);
  for (const [i, state] of final.entries()) {
    expect(state.revision).toBe(second[0].revision + 1);
    expect(state.pending_choice).toBeNull();
    expect(state.action_log.filter((line) => line.includes("timed out"))).toEqual(
      Array(2).fill("[Turn 1] 領導 cancel reaction timed out after 10 seconds; treated as no cancel"),
    );
    const draw = i === 1 ? "抽到：戰略" : "抽了 1 張牌";
    expect(state.action_log.filter((line) => line.includes("因領導"))).toEqual([`[Turn 1] P2 因領導${draw}`]);
    if (i !== 1) expect(state.action_log.join("\n")).not.toContain("戰略");
    expect(state.players.find((p) => p.id === ids[i])!.hand).toEqual(
      i === 1 ? [...hands[i].slice(1), "戰略"] : hands[i],
    );
    expect(state.players.find((p) => p.id === ids[1])).toMatchObject({ discard_pile: ["領導"] });
  }
  expect(final[2].last_action_result).toEqual({ success: true, skipped_reaction: true });
  expect(final[1].last_action_result).toBeUndefined();
  await dispatch(actor, "advance");
  for (const state of await broadcast()) {
    expect(state).toMatchObject({ revision: final[0].revision + 1, current_player_id: ids[2] });
  }
}, 80_000);

test("same-name draws stay private on a full table; the map reconnects and commits only current build IDs", async () => {
  const { pages, ids, wires, broadcast } = await table(4, ["Sam", "Sam"]);
  const actor = pages[1];
  const id = ids[1];
  await dispatch(actor, "play_card", { mode: "action", index: 0, target_player_id: ids[0] });
  const shared = await broadcast();
  const common = "[Turn 1] Sam 與 Sam 因合作談判各抽了 1 張牌";
  const details = ["：Sam抽了 1 張牌；Sam抽到：點燃熱情", "：Sam抽到：交通經驗乙；Sam抽了 1 張牌"];
  for (const [i, state] of shared.entries()) {
    expect(state.action_log.filter((line) => line.includes("合作談判各抽"))).toEqual([common + (details[i] ?? "")]);
    if (i !== 1) expect(state.last_action_result).toBeUndefined();
    for (const [owner, name] of ["點燃熱情", "交通經驗乙"].entries()) {
      const player = state.players.find((p) => p.id === ids[owner])!;
      expect(player.hand.at(-1)).toBe(i === owner ? name : "未知手牌");
      expect(state.action_log.join("\n").includes(name)).toBe(i === owner);
    }
  }
  await dismissAnnouncements(actor);
  const map = await watch(actor, id, () => actor.click('[data-view="map"]'));
  const { last_action_result, ...current } = shared[1];
  expect(last_action_result).toEqual({ success: true });
  expect(await map.next()).toEqual(current);
  const frame = actor.frames().find((f) => f.url().includes("/static/leaflet_game_map.html"))!;
  const button = frame.locator("#directBuildBtn");
  await dispatch(actor, "play_card", { mode: "action", index: 0 });
  const first = await broadcast();
  expect(await map.next()).toEqual(first[1]);
  const original = privateChoice(first, 1, id, current.revision + 1);
  expect(original).toMatchObject({ choice_key: "card_build_organization", remaining_builds: 2 });
  const select = async (town: string, state: PlayerView) => {
    const choice = state.pending_choice!;
    const index = choice.towns.findIndex((entry) => (entry as { town: string }).town === town);
    expect(index).toBeGreaterThanOrEqual(0);
    await frame.waitForFunction((key) => window.lastGameState?.pending_choice?.choice_id === key, choice.choice_id);
    await frame.evaluate((name) => selectTownForCurrentMapAction(name), town);
    await frame.locator("#directBuildBtn:enabled").waitFor();
    return { action: "resolve_choice", choice_id: choice.choice_id, index };
  };
  const request = await select("基隆", first[1]);
  // Click in the same task as close(), before the reconnect can clear the warning.
  const replacement = await watch(actor, id, async () => {
    const warning = await frame.evaluate(() => {
      mapWs.close();
      document.getElementById("directBuildBtn")!.click();
      return document.getElementById("interactionHint")!.textContent;
    });
    expect(warning).toContain("與伺服器的連線已中斷，正在自動重新連線；連上後請再按一次。");
  });
  expect(map.sent).toEqual([]);
  expect(await replacement.next()).toEqual(first[1]);
  await select("基隆", first[1]);
  await button.click();
  const second = await broadcast();
  expect(await replacement.next()).toEqual(second[1]);
  expect(replacement.sent).toEqual([request]);
  const pending = privateChoice(second, 1, id, first[1].revision + 1);
  expect(pending).toMatchObject({ choice_key: "card_build_organization", remaining_builds: 1 });
  expect(pending.choice_id).not.toBe(original.choice_id);
  expect(pending.towns).not.toContainEqual(expect.objectContaining({ town: "基隆" }));

  const reconnected = await watch(actor, id, () => frame.evaluate(() => mapWs.close()));
  expect(await reconnected.next()).toEqual(second[1]);
  for (const [action, payload] of [
    ["resolve_choice", { index: request.index, choice_id: original.choice_id }],
    ["cancel_choice", { choice_id: original.choice_id }],
  ] as const) {
    await dispatch(actor, action, payload);
    expect(await wires[1].next()).toEqual({ ...second[1], error: "Stale pending choice" });
    await actor.click("#closeUnavailableActionModalIcon");
  }
  const next = await select("新北", second[1]);
  await button.click();
  const committed = await reconnected.next();
  expect(reconnected.sent).toEqual([next]);
  expect(committed.error).toBeUndefined();
  const final = await broadcast();
  expect(committed).toEqual(final[1]);
  for (const [i, state] of final.entries()) {
    expect(state.revision).toBe(second[1].revision + 1);
    expect(state.pending_choice).toBeNull();
    const builder = state.players.find((p) => p.id === id)!;
    expect(builder).toHaveProperty("orgs", { 臺北: 1, 基隆: 1, 新北: 1 });
    expect(builder).toHaveProperty("discard_pile", ["合作談判", "組織經驗乙"]);
    if (i !== 1) expect(state.last_action_result).toBeUndefined();
  }
  const { last_action_result: result, ...built } = final[1];
  expect(result).toMatchObject({ town: "新北", remaining_builds: 0 });

  // Disconnect the main page instead. The existing map must still receive the
  // owner's legal moves; the other three seats get none, even the other Sam.
  wires[1] = await watch(actor, id, () => actor.evaluate(() => ws.close()));
  const restored = await wires[1].next();
  expect(restored).toEqual(built);
  const index = restored.players.find((p) => p.id === id)!.hand.indexOf("交通經驗乙");
  expect(index).toBeGreaterThanOrEqual(0);
  await dispatch(actor, "play_card", { mode: "action", index });
  const moving = await broadcast();
  expect(await reconnected.next()).toEqual(moving[1]);
  // The anchor in 臺北 must stay at the base.
  expect(Object.keys(moving[1].map.legal_organization_moves).sort()).toEqual(["基隆", "新北"]);
  for (const state of moving) {
    expect(state).toMatchObject({ current_player_id: id, revision: restored.revision + 1 });
  }
}, 75_000);
