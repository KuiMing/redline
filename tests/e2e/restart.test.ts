import { on } from "node:events";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { WebSocket } from "ws";
import type { PlayerView } from "../../packages/protocol/state.ts";
import { pads } from "./bridge.ts";
import { checkHands, dismissAnnouncements, ready, seat, view } from "./game.ts";
import { launchBrowser, recordScenario, screenshot, startServer } from "./local.ts";
import { claimed, focus, navigate, padIdle, padPage, received, type Table } from "./pad-browser.ts";

let browser: Browser;
let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
  browser = await launchBrowser();
}, 30_000);
beforeEach(recordScenario);
afterEach(async () => {
  for (const context of browser.contexts()) await context.close();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

// Deliberately pair in the opposite order to the Bridge roster.
const [p2, p1] = pads;
const controllers = [p1, p2];
const flow = (page: Page) => page.evaluate(() => window.RedlineStartFlow.getState());
const hotseat = (page: Page) => page.evaluate(() => window.RedlineHotSeat.getState());
const gameId = (page: Page) => page.evaluate(() => window.RedlineSession.current().gameId);
const padFocus = (page: Page) => page.evaluate("[RedlineController.getState().focusSig, document.activeElement.id]");

async function pair({ page, bridge }: Table) {
  await page.waitForFunction(() => window.RedlineStartFlow.getState().listeners.filter(l => l.owned).length === 2);
  for (const pad of controllers) {
    bridge.press(pad, "SL+SR");
    await page.waitForFunction(id => window.RedlineStartFlow.getState().paired.includes(id), pad);
  }
  await claimed(page, p1);
  expect((await flow(page)).paired).toEqual(controllers);
}

async function newLobby({ page, bridge }: Table) {
  bridge.press(p1, "A");
  await page.locator("#factionPicker").waitFor();
  const id = await gameId(page);
  const { seats } = await hotseat(page);
  expect(seats.map(s => s.controller)).toEqual(controllers);
  const lobby = await (await page.request.get(`${server.url}/lobby/${id}`)).json();
  expect(lobby).toMatchObject({
    players: seats.map((s, i) => [s.player_id, `P${i + 1}`]), control_mode: "joycon", joycon_count: 2,
  });
  expect(await seat(page)).toBe(seats[0].player_id);
  await claimed(page, p1);
  expect(await page.evaluate(() => sessionStorage.getItem("redline.startflow.carryover.v1"))).toBeNull();
  return seats;
}

type Seats = Awaited<ReturnType<typeof newLobby>>;

async function start(page: Page, seats: Seats, red: number | null) {
  for (const [i, s] of seats.entries()) {
    await page.waitForFunction(id => window.RedlineSession?.current().playerId === id &&
      window.RedlineHotSeat?.getState().controllerOwner.seat === id, s.player_id);
    await ready(page, red === null ? i + 1 : i === red ? 0 : 1);
  }
  await page.waitForFunction(id => window.RedlineSession?.current().playerId === id, seats[0].player_id);
  await page.click("#startGameBtn:enabled");
  await page.waitForFunction(() => window.lastGameState?.game_phase === "main");
}

// Like the map, connect another authenticated client per seat. Pass while the browser
// stays masked. The final event may still require a seat to discard or pick a
// town before the engine evaluates victory, even after the 40th advance.
async function playToVictory(table: Table, seats: Seats, ending: "P2 held" | "P2 confirm" | "P1 held") {
  const [first, last] = ending === "P1 held" ? [seats[1], seats[0]] : seats;
  const { page, bridge } = table;
  const id = await gameId(page);
  const players: { player_id: string; resume_token: string }[] = await page.evaluate(gid =>
    JSON.parse(localStorage.getItem("redline.hotseat.v1")!).games[gid].seats, id);
  expect(players.map(s => s.player_id)).toEqual(seats.map(s => s.player_id));
  const peers = players.map(s => {
    const socket = new WebSocket(`${server.url.replace("http:", "ws:")}/ws/${id}/${s.player_id}`, s.resume_token);
    return { socket, frames: on(socket, "message", { close: ["close"] }) };
  });
  const resumed: string[] = [];
  page.on("response", r => {
    if (r.url() === `${server.url}/resume` && r.ok()) resumed.push(r.request().postDataJSON().player_id);
  });
  try {
    let passes = 0;
    for (let revision = 0; revision < 200; revision++) {
      const deadline = setTimeout(() => peers.forEach(p => p.socket.terminate()), 20_000);
      const states = await Promise.all(peers.map(async ({ frames }) => {
        const next = await frames.next();
        if (next.done) throw new Error(`Seat disconnected at revision ${revision}`);
        const state = JSON.parse(next.value[0].toString()) as PlayerView;
        expect(state.error).toBeUndefined();
        expect(state.revision).toBe(revision);
        return state;
      })).finally(() => clearTimeout(deadline));
      const state = states[0];
      if (state.winner) {
        expect(passes).toBe(40);
        expect(states.map(s => s.winner)).toEqual(["red_army", "red_army"]);
        const expected = [first.player_id, last.player_id];
        if (last.controller === p2) expected.push(first.player_id);
        await expect.poll(() => resumed, { timeout: 15_000 }).toEqual(expected);
        return;
      }
      const actor = state.pending_choice?.player_id ?? state.current_player_id;
      const i = players.findIndex(s => s.player_id === actor);
      const choice = states[i].pending_choice;
      if (choice) {
        expect(choice.choice_id).toBeTruthy();
        if (passes === 40 && ending !== "P2 confirm") {
          // An extra discard/build may hand control to the other pad. Wait for
          // its held baseline before the authenticated peer resolves the choice.
          await claimed(page, seats[i].controller);
          await page.waitForFunction("RedlineController.getState().held.A");
        }
        const index = choice.type === "multi_card_choice" ? Array.from({ length: choice.count! }, (_, j) => j) : 0;
        peers[i].socket.send(JSON.stringify({ action: "resolve_choice", choice_id: choice.choice_id, index }));
      } else if (passes === 0 || passes === 39) {
        const player = passes === 0 ? first : last;
        expect(state).toMatchObject({ turn: passes === 0 ? 1 : 20, current_player_id: player.player_id, turn_phase: "action" });
        await page.waitForFunction(r => window.lastGameState.revision === r, revision);
        await handoff(table, player);
        await firstHelp(table, player.controller);
        if (passes === 0) {
          await advance(table, player.controller);
        } else if (ending === "P2 confirm") {
          bridge.hold(p2, "STICK");
          await focus(page, "#gameMenuResumeBtn");
          bridge.hold(p2);
          await confirmRestart(table);
          expect((await view(page)).revision).toBe(revision);
          peers[i].socket.send(JSON.stringify({ action: "advance" }));
        } else {
          // P2's document is replaced on finish. Read its gate before P1's new
          // document creates an independent controller and hot-seat state.
          if (ending === "P2 held") await page.evaluate(() => {
            window.addEventListener("pagehide", () => {
              sessionStorage.setItem("finish-at-handoff", JSON.stringify(window.RedlineHotSeat.getState()));
            }, { once: true });
          });
          // Keep A down on both physical pads through any end-of-round choice.
          // Only the current pad sends an edge; the other is not claimed yet.
          bridge.unclaimed(first.controller, "A");
          await advance(table, player.controller, true);
        }
        passes++;
      } else {
        expect(passes).toBeLessThan(39);
        peers[i].socket.send(JSON.stringify({ action: "advance" }));
        passes++;
      }
    }
    throw new Error("Did not reach the last turn");
  } finally {
    for (const { socket } of peers) socket.close();
  }
}

async function handoff({ page, bridge }: Table, actor: Seats[number]) {
  const { player_id: id, controller: pad } = actor;
  await page.waitForFunction(pid => {
    const s = window.RedlineHotSeat?.getState();
    return s?.view === "handoff" && s.handoffSeat === pid && s.controllerOwner.seat === pid;
  }, id);
  await page.locator("#hotseatMask").waitFor();
  const stage = page.locator("#stageViewport");
  const hand = page.locator("#hand .hand-card");
  await hand.first().waitFor({ state: "attached" });
  expect(await hand.first().isVisible()).toBe(false);
  expect(await stage.evaluate(el => el.hasAttribute("inert"))).toBe(true);
  await received(page, bridge.foreign(pad, pad === p1 ? p2 : p1, "A", "right", "B"));
  await received(page, bridge.press(pad, "B"));
  expect((await hotseat(page)).view).toBe("handoff");
  const resume = page.waitForResponse(`${server.url}/resume`);
  bridge.press(pad, "A");
  expect((await resume).request().postDataJSON().player_id).toBe(id);
  await page.waitForFunction(pid => window.RedlineHotSeat?.getState().view === "open" &&
    window.RedlineSession.current().playerId === pid, id);
  await claimed(page, pad);
  await page.locator("#hotseatMask").waitFor({ state: "hidden" });
  expect(await stage.evaluate(el => el.hasAttribute("inert"))).toBe(false);
  const state = await view(page);
  checkHands(state, id);
  // A new event can require the incoming player to build immediately. In that
  // case the strategic map, not the command tab, must be visible after unlock.
  if (state.pending_choice?.choice_key === "event_build_organization") {
    expect(state.pending_choice.player_id).toBe(id);
    expect(state.pending_choice.choice_id).toBeTruthy();
    await page.locator('.game-tab.active[data-view="map"]').waitFor();
    await page.locator("#strategicMapFrame").waitFor();
    await hand.first().waitFor({ state: "attached" });
  } else {
    await hand.first().waitFor();
  }
  expect(await hand.evaluateAll(cards => cards.map(c => c.getAttribute("data-card-name"))))
    .toEqual(state.players.find(p => p.id === id)!.hand);
  return state;
}

async function firstHelp(table: Table, pad: string) {
  const { page } = table;
  await dismissAnnouncements(page);
  await page.locator("#joyconHelpModal").waitFor();
  table.bridge.press(pad, "down");
  await focus(page, "#joyconHelpCloseBtn");
  table.bridge.press(pad, "B");
  await page.locator("#joyconHelpModal").waitFor({ state: "hidden" });
  await padIdle(page);
}

async function advance({ page, bridge }: Table, pad: string, hold = false) {
  bridge.press(pad, "CAPTURE");
  await focus(page, "#lrConfirmCancelBtn");
  bridge.press(pad, "right");
  await focus(page, "#lrConfirmOkBtn");
  await padIdle(page);
  if (hold) bridge.hold(pad, "A");
  else bridge.press(pad, "A");
}

async function confirmRestart({ page, bridge }: Table) {
  for (let i = 0; i < 3; i++) bridge.press(p2, "down");
  await focus(page, "#gameMenuRestartBtn");
  await received(page, bridge.press(p2, "A"));
  await focus(page, "#gameMenuConfirmOkBtn");
  expect(await page.evaluate("RedlineController.getState().gameMenu")).toMatchObject({ level: "confirm", gate: [] });
}

async function finished({ page }: Table, seats: Seats, winner: "P1" | "P2") {
  const id = seats[0].player_id;
  await page.waitForFunction(pid => window.lastGameState?.winner &&
    window.RedlineHotSeat?.getState().view === "open" && window.RedlineSession.current().playerId === pid, id);
  await claimed(page, p1);
  expect(await hotseat(page)).toMatchObject({
    actor: { kind: "finished" }, handoffSeat: id, displayedSeat: id, controllerOwner: { seat: id, controller: p1 },
  });
  const state = await view(page);
  expect(state).toMatchObject({ game_phase: "finished", winner: "red_army", turn: 21, pending_choice: null });
  checkHands(state, id);
  await page.locator("#victoryModal").waitFor();
  expect(await page.innerText("#victoryTitle")).toContain(`${winner} 獲勝`);
  expect(await page.isVisible("#eventRevealModal")).toBe(false);
  expect(await page.isVisible("#joyconHelpModal")).toBe(false);
  expect(await page.isVisible("#gameMenuConfirmModal")).toBe(false);
  expect(await page.evaluate("RedlineController.getState().gameMenu.level")).toBeNull();
  return state;
}

async function victory({ page, bridge }: Table, state: PlayerView) {
  const buttons = page.locator("#victoryModal .era-achievement-actions");
  expect(await buttons.locator(".modal-choice-btn").allTextContents()).toEqual(["檢視最終盤面", "重新開始"]);
  expect(await buttons.evaluate(el => getComputedStyle(el).display)).toBe("flex");
  const restart = buttons.locator("a#victoryRestartBtn");
  expect(await restart.getAttribute("href")).toBe("/new-game");
  expect(await restart.evaluate(el => getComputedStyle(el).textDecorationLine)).toBe("none");
  await page.locator("#victoryEndingArt").evaluate(el => (el as HTMLImageElement).decode());
  const before = await padFocus(page);
  await received(page, bridge.foreign(p1, p2, "A", "B", "right", "Y", "STICK"));
  expect(await padFocus(page)).toEqual(before);
  expect(await page.isVisible("#victoryModal")).toBe(true);
  expect(await page.isVisible("#victoryArtViewer")).toBe(false);
  bridge.press(p1, "Y");
  await page.locator("#victoryArtViewer").waitFor();
  await page.locator("#victoryArtViewerImage").evaluate(el => (el as HTMLImageElement).decode());
  await received(page, bridge.foreign(p1, p2, "B"));
  expect(await page.isVisible("#victoryArtViewer")).toBe(true);
  bridge.press(p1, "B");
  await page.locator("#victoryArtViewer").waitFor({ state: "hidden" });
  bridge.press(p1, "down");
  await focus(page, "#victoryMinimizeBtn");
  await screenshot(page, "victory-p1-controls");
  // Also cover a returning P1 who never visited the command tab before the end.
  await page.evaluate(`{
    const key = joyconFirstCommandHelpStorageKey();
    localStorage.removeItem(key);
    joyconFirstCommandHelpShown.delete(key);
  }`);
  bridge.press(p1, "A");
  await page.locator("#victoryBadge").waitFor();
  expect(await page.isVisible("#victoryModal")).toBe(false);
  expect(await page.isVisible("#advanceStepBtn")).toBe(false);
  expect((await view(page)).map).toEqual(state.map);
  bridge.press(p1, "Y");
  await page.locator("#victoryArtViewer").waitFor();
  bridge.press(p1, "B");
  await page.locator("#victoryArtViewer").waitFor({ state: "hidden" });
  await padIdle(page);
  bridge.hold(p1, "STICK");
  await page.waitForFunction("RedlineController.getState().gameMenu.holding");
  await page.locator("#gameMenuModal:visible, #joyconHelpModal:visible").waitFor({ timeout: 5_000 });
  await screenshot(page, "victory-minimized-menu");
  expect(await page.isVisible("#joyconHelpModal"), "First command help opened on the finished board").toBe(false);
  bridge.hold(p1);
  await received(page, bridge.foreign(p1, p2, "B"));
  expect(await page.evaluate("RedlineController.getState().gameMenu.level")).toBe("menu");
  await focus(page, "#gameMenuResumeBtn");
  bridge.press(p1, "B");
  await page.locator("#gameMenuModal").waitFor({ state: "hidden" });
  await page.locator("#victoryBadge").click();
  await page.locator("#victoryModal").waitFor();
  await focus(page, "#victoryMinimizeBtn");
  bridge.press(p1, "right");
  await focus(page, "#victoryRestartBtn");
}

async function restart({ page, bridge }: Table, initiator: string, shot: string) {
  const response = page.waitForResponse(`${server.url}/new-game`);
  bridge.hold(initiator, "A");
  expect((await response).status()).toBe(303);
  await page.locator("#sfCreateHuman").waitFor();
  await claimed(page, p1);
  if (initiator === p1) await page.waitForFunction("RedlineController.getState().held.A");
  expect(await flow(page)).toMatchObject({ step: "entry", carry: { controllers } });
  expect(await page.evaluate("RedlineController.getState().startNav.preferred")).toBe(p1);
  if (initiator === p1) bridge.hold(p1);
  await received(page, bridge.foreign(p1, p2, "down", "A"));
  await screenshot(page, shot);
  expect(await flow(page)).toMatchObject({ step: "entry" });
  expect(await page.locator(".rl-pad-focus").count()).toBe(0);
  bridge.press(p1, "down");
  await page.locator(".rl-pad-focus:focus").waitFor();
  // Worker lists public rooms to the right of both cards, so focus starts on its refresh button.
  if (await page.isVisible("#onlineRooms .rl-pad-focus")) {
    bridge.press(p1, "left");
    await focus(page, "#sfCreateAi");
    bridge.press(p1, "left");
  }
  await focus(page, "#sfCreateHuman");
  bridge.press(p1, "A");
  await page.locator("#sfPairing").waitFor();
  expect(await flow(page)).toMatchObject({ step: "setup", draft: { controlMode: "joycon" }, paired: controllers });
  expect(await page.locator("#sfSlots .sf-slot").evaluateAll(slots => slots.map(s => s.getAttribute("data-paired"))))
    .toEqual(["true", "true", "false", "false"]);
  await claimed(page, p1);
  await received(page, bridge.foreign(p1, p2, "A"));
  expect(await flow(page)).toMatchObject({ step: "setup", paired: controllers, pending: null });
  expect(await page.isEnabled("#sfContinueBtn")).toBe(true);
}

async function humanTable(red: 0 | 1) {
  const table = await padPage(browser, server.url);
  const { page } = table;
  await page.click("#sfCreateHuman");
  await page.click('[data-sf-control="joycon"]');
  await pair(table);
  const seats = await newLobby(table);
  const oldRoom = await gameId(page);
  await start(page, seats, red);
  return { table, seats, oldRoom };
}

test("P2 ends round 20; P1 reviews, restarts with held A and hands off in a fresh game", async () => {
  const { table, seats: first, oldRoom } = await humanTable(1);
  const { page } = table;
  await playToVictory(table, first, "P2 held");
  const state = await finished(table, first, "P2");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("finish-at-handoff")!))).toMatchObject({
    actor: { kind: "finished" }, displayedSeat: first[1].player_id, view: "reconnect", finishGate: ["A"],
  });
  expect(await gameId(page)).toBe(oldRoom);
  await page.waitForFunction("RedlineController.getState().held.A");
  table.bridge.unclaimed(p2);
  await received(page, table.bridge.hold(p1));
  await victory(table, state);
  await restart(table, p1, "restart-entry");
  const second = await newLobby(table);
  expect(await gameId(page)).not.toBe(oldRoom);
  expect(new Set([...first, ...second].map(s => s.player_id)).size).toBe(4);
  await start(page, second, 0);
  const fresh = await handoff(table, second[1]);
  expect(fresh).toMatchObject({ turn: 1, revision: 0, game_phase: "main", winner: null, co_winners: [],
    current_player_id: second[1].player_id, pending_choice: null,
    players: [{ id: second[0].player_id, faction: "red_army" }, { id: second[1].player_id, faction: "taiwan_green" }],
  });
  // Random starter hands can coincide. Check the new deck sizes, legal starters
  // and empty discard piles rather than assuming two shuffles differ.
  expect(fresh.players).toMatchObject([
    { deck_count: 6, discard_pile: [] }, { deck_count: 5, discard_pile: [] },
  ]);
  expect(fresh.players[1].hand).toHaveLength(5);
  expect(fresh.players[1].hand.every(name => ["追隨者", "樂捐者"].includes(name))).toBe(true);
  expect(await page.isVisible("#victoryBadge")).toBe(false);
  expect(await page.isVisible("#victoryModal")).toBe(false);
  await firstHelp(table, p2);
  await advance(table, p2);
  const next = await handoff(table, second[0]);
  expect(next).toMatchObject({ turn: 1, current_player_id: second[0].player_id, winner: null });
  await screenshot(page, "restart-first-handoff");
  expect(table.errors).toEqual([]);
}, 120_000);

test("P1 ends round 20 holding A; finishGate blocks B and Y until release", async () => {
  const { table, seats, oldRoom } = await humanTable(0);
  const { page, bridge } = table;
  await playToVictory(table, seats, "P1 held");
  await finished(table, seats, "P1");
  await page.waitForFunction("RedlineVictoryArt.available() && RedlineController.getState().held.A");
  await padIdle(page);
  expect(await hotseat(page)).toMatchObject({ finishGate: ["A"] });
  const before = await padFocus(page);
  for (const key of ["B", "Y"] as const) {
    await received(page, bridge.hold(p1, "A", key));
    await received(page, bridge.hold(p1, "A"));
    expect(await hotseat(page)).toMatchObject({ finishGate: ["A"] });
    expect(await padFocus(page)).toEqual(before);
    expect(await page.isVisible("#victoryModal")).toBe(true);
    expect(await page.isVisible("#victoryArtViewer")).toBe(false);
  }
  await received(page, bridge.hold(p1));
  bridge.press(p1, "Y");
  await page.locator("#victoryArtViewer").waitFor();
  expect(await hotseat(page)).toMatchObject({ finishGate: [] });
  expect(await gameId(page)).toBe(oldRoom);
  expect(table.errors).toEqual([]);
}, 90_000);

test("P2 stick hold and restart confirmation interrupted by round 20 settlement returns control to P1", async () => {
  const { table, seats, oldRoom } = await humanTable(1);
  const { page, bridge } = table;
  let restarts = 0;
  page.on("request", r => { if (r.url() === `${server.url}/new-game`) restarts++; });
  await playToVictory(table, seats, "P2 confirm");
  await finished(table, seats, "P2");
  bridge.press(p1, "down");
  await focus(page, "#victoryMinimizeBtn");
  bridge.press(p1, "right");
  await focus(page, "#victoryRestartBtn");
  await received(page, bridge.foreign(p1, p2, "A"));
  expect(await page.isVisible("#victoryModal")).toBe(true);
  expect(await gameId(page)).toBe(oldRoom);
  expect(restarts).toBe(0);
  await restart(table, p1, "interrupted-confirm-entry");
  expect(restarts).toBe(1);
  await newLobby(table);
  expect(await gameId(page)).not.toBe(oldRoom);
  expect(table.errors).toEqual([]);
}, 90_000);

test("only the cancelling pad can leave pairing; re-pair and back out of each faction picker stage", async () => {
  const table = await padPage(browser, server.url);
  const { page, bridge } = table;
  const posts: string[] = [];
  page.on("request", r => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname); });
  await page.goto(`${server.url}/new-game`);
  await page.waitForFunction("RedlineController.getState().controller.roster?.length === 2");
  expect(await flow(page)).toMatchObject({ step: "entry", carry: null, paired: [] });
  expect(await page.evaluate("RedlineController.getState().controller.owned")).toBeNull();
  expect(await page.evaluate("RedlineController.getState().startNav.preferred")).toBeNull();
  await page.click("#sfCreateAi");
  expect(await page.isVisible("#sfJoyconConnectGuide")).toBe(false);
  await page.click('[data-sf-control="joycon"]');
  await page.locator("#sfJoyconConnectGuide").waitFor();
  await page.waitForFunction(() => window.RedlineStartFlow.getState().listeners.filter(l => l.owned).length === 2);
  for (const key of ["A", "SL", "SR"] as const) await received(page, bridge.press(p1, key));
  expect(await flow(page)).toMatchObject({ step: "setup", carry: null, max: 3, paired: [] });
  expect(await page.isDisabled("#sfContinueBtn")).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++) {
    await pair(table);
    bridge.press(p1, "B");
    await page.locator('#sfPairing[data-cancelled="true"]').waitFor();
    await page.waitForFunction(() => window.RedlineStartFlow.getState().listeners.filter(l => l.owned).length === 2);
    await received(page, bridge.press(p2, "B"));
    expect(await flow(page)).toMatchObject({ step: "setup", paired: [], cancelledBy: p1, claimPending: false });
    expect(await page.isDisabled("#sfContinueBtn")).toBe(true);
    if (cycle === 0) {
      bridge.press(p1, "B");
      await page.locator("#sfCreateAi").waitFor();
      expect(await flow(page)).toMatchObject({ step: "entry", cancelled: false, listeners: [] });
      await page.click("#sfCreateAi");
    }
  }
  expect(posts).toEqual([]);
  await pair(table);
  const seats = await newLobby(table);
  const press = (key: "A" | "B" | "down" | "up") => bridge.press(p1, key);
  async function phase(name: string) {
    await page.locator(`#factionPicker[data-pad-phase="${name}"] .rl-pad-focus:focus`).waitFor();
    // A scope change can still restore the default button after focus first appears.
    await page.waitForFunction("!factionPickerPadBusy && !RedlineController.getState().reconcilePending");
  }
  if (!await page.isVisible("#factionList .rl-pad-focus")) press("down");
  await phase("faction");
  await navigate(table, p1, page.locator("#factionList").getByRole("button", { name: "反賊", exact: true }));
  for (const stage of ["variant", "base", "read"]) {
    await received(page, press("A"));
    await phase(stage);
    expect(await page.innerText("#factionList .active")).toBe("反賊");
  }
  for (const stage of ["base", "variant", "faction"]) {
    await received(page, press("B"));
    await phase(stage);
  }
  expect(await page.innerText("#factionList .rl-pad-focus")).toBe("反賊");
  expect(posts).not.toContain("/choose-faction");
  await navigate(table, p1, page.locator("#factionList").getByRole("button", { name: "蒙古", exact: true }));
  press("A");
  await phase("base");
  await navigate(table, p1, page.locator('#factionBaseList [data-base-town="東京"]'));
  press("A");
  await phase("read");
  const panel = page.locator("#factionDetailPanel");
  expect(await panel.evaluate(el => el.scrollTop)).toBe(0);
  for (let i = 0; i < 12; i++) press("down");
  await expect.poll(() => panel.evaluate(el => el.scrollTop > 0 && el.scrollTop >= el.scrollHeight - el.clientHeight - 1)).toBe(true);
  await focus(page, "#confirmFactionBtn");
  press("up");
  await expect.poll(() => panel.evaluate(el => el.scrollTop < el.scrollHeight - el.clientHeight - 1)).toBe(true);
  const choose = page.waitForRequest(`${server.url}/choose-faction`);
  press("A");
  const { player_id, faction_id, base_name } = (await choose).postDataJSON();
  expect([player_id, faction_id, base_name]).toEqual([seats[0].player_id, "mongol", "東京"]);
  await page.locator("#factionPicker").waitFor({ state: "hidden" });
  expect(table.errors).toEqual([]);
}, 45_000);

test("lost create and join responses: Joy-Con retry recovers the same room and seats in pairing order", async () => {
  const table = await padPage(browser, server.url);
  const { page, bridge } = table;
  await page.click("#sfCreateHuman");
  await page.click('[data-sf-control="joycon"]');
  await pair(table);
  // Drop one response after each server mutation. Neither retry may create another seat.
  let room = "", host = "", guest = "";
  for (const path of ["create", "join"]) {
    await page.route(`${server.url}/${path}`, async route => {
      const data = await (await route.fetch()).json();
      if (path === "create") {
        room = data.game_id;
        host = data.host_id;
      } else guest = data.player_id;
      await route.abort("connectionreset");
    }, { times: 1 });
    bridge.press(p1, "A");
    await focus(page, "#sfAutoRetryBtn");
    expect(await page.isVisible("#factionPicker")).toBe(false);
    expect(await flow(page)).toMatchObject({ paired: controllers, pending: { controllers } });
    const lobby = await (await page.request.get(`${server.url}/lobby/${room}`)).json();
    expect(lobby.players).toEqual(path === "create" ? [[host, "P1"]] : [[host, "P1"], [guest, "P2"]]);
    if (path === "join") {
      expect(await page.isVisible("#sfAutoBackBtn")).toBe(false);
      expect((await hotseat(page)).seats).toHaveLength(1);
    }
  }
  const seats = await newLobby(table);
  expect(await gameId(page)).toBe(room);
  expect(seats.map(s => s.player_id)).toEqual([host, guest]);
  expect(await flow(page)).toMatchObject({ pending: null });
  expect(table.errors).toEqual([]);
}, 45_000);

test("P2 stick hold and restart confirmation lock input; P1 controls the next table", async () => {
  const { table, seats } = await humanTable(0);
  const { page, bridge } = table;
  const before = await handoff(table, seats[1]);
  await firstHelp(table, p2);
  const menu = page.locator("#gameMenuModal");
  bridge.hold(p2, "STICK");
  await page.waitForFunction("RedlineController.getState().gameMenu.holdMs > 500");
  expect(await menu.isVisible()).toBe(false);
  bridge.hold(p2, "STICK", "right");
  await page.waitForFunction("RedlineController.getState().gameMenu.latched");
  bridge.hold(p2);
  bridge.hold(p2, "STICK");
  await menu.waitFor({ timeout: 5_000 });
  expect(await page.evaluate("RedlineController.getState().gameMenu.gate")).toEqual(["STICK"]);
  bridge.hold(p2, "STICK", "A");
  bridge.hold(p2);
  await focus(page, "#gameMenuResumeBtn");
  for (const id of ["gameMenuSettingsBtn", "gameMenuVolumeDownBtn"]) {
    bridge.press(p2, "down");
    await focus(page, `#${id}`);
  }
  // Only test the controls and stored setting. openPage blocks the audio resource.
  bridge.press(p2, "right");
  await focus(page, "#gameMenuVolumeUpBtn");
  bridge.press(p2, "A");
  await page.locator('#gameMenuVolume[data-volume="40"]').waitFor();
  expect(await page.innerText("#gameMenuVolumeValue")).toBe("40%");
  bridge.press(p2, "left");
  for (let i = 0; i < 5; i++) bridge.press(p2, "A");
  await page.locator('#gameMenuVolume[data-volume="0"]').waitFor();
  expect(await page.evaluate(() => localStorage.getItem("redline.music.volume.v1"))).toBe("0");
  bridge.press(p2, "down");
  await focus(page, "#gameMenuRestartBtn");
  for (const key of ["down", "right", "X", "Y", "SL", "R", "SR", "ZR", "CAPTURE", "PLUS"] as const) bridge.press(p2, key);
  await focus(page, "#gameMenuRestartBtn");
  bridge.hold(p2, "A");
  await focus(page, "#gameMenuConfirmOkBtn");
  expect(await page.evaluate("RedlineController.getState().gameMenu.gate")).toEqual(["A"]);
  bridge.hold(p2);
  bridge.hold(p2, "B");
  await focus(page, "#gameMenuRestartBtn");
  bridge.hold(p2);
  bridge.press(p2, "B");
  await menu.waitFor({ state: "hidden" });
  await padIdle(page);
  bridge.press(p2, "SR");
  await focus(page, "#gameMenuBtn");
  expect(await menu.isVisible()).toBe(false);
  bridge.press(p2, "A");
  await focus(page, "#gameMenuResumeBtn");
  bridge.press(p2, "down");
  bridge.press(p2, "A");
  await focus(page, "#joyconHelpCloseBtn");
  expect(await page.locator("#joyconHelpImage").evaluate(async el => {
    const image = el as HTMLImageElement;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })).toEqual([1280, 960]);
  bridge.press(p2, "B");
  await focus(page, "#gameMenuBtn");
  bridge.press(p2, "A");
  await focus(page, "#gameMenuResumeBtn");
  await confirmRestart(table);
  expect((await view(page)).revision).toBe(before.revision);
  await restart(table, p2, "menu-restart-entry");
  await newLobby(table);
  expect(table.errors).toEqual([]);
}, 60_000);

test("AI public summary accepts the next pad's A once, not as handoff confirmation", async () => {
  const table = await padPage(browser, server.url);
  const { page, bridge } = table;
  await page.click("#sfCreateAi");
  await page.click('[data-sf-control="joycon"]');
  await pair(table);
  const seats = await newLobby(table);
  let acks = 0;
  page.on("websocket", socket => {
    if (new URL(socket.url()).pathname.startsWith("/ws/")) socket.on("framesent", ({ payload }) => {
      if (JSON.parse(payload.toString()).action === "ack_ai_red_army") acks++;
    });
  });
  await start(page, seats, null);
  for (const actor of seats) {
    await handoff(table, actor);
    await firstHelp(table, actor.controller);
    await advance(table, actor.controller);
  }
  await page.locator("#hotseatAiPublic").waitFor();
  await page.waitForFunction(`RedlineHotSeat.getState().lobby.listeners.some(l => l.owned === '${p1}')`);
  bridge.hold(p1, "A");
  await page.locator("#hotseatAiDismiss").waitFor({ timeout: 65_000 });
  expect(await hotseat(page)).toMatchObject({ view: "waiting", controllerOwner: { controller: p2 },
    aiPublic: { open: true, ended: true, steps: expect.any(Number) } });
  expect((await view(page)).ai_red_army.awaiting_ack).toMatchObject({ turn: 1 });
  expect(await page.isVisible("#hand")).toBe(false);
  expect(await page.locator("#hotseatAiSteps li").count()).toBeGreaterThan(0);
  await screenshot(page, "pad-ai-summary");
  expect(acks).toBe(0);
  bridge.hold(p1);
  bridge.hold(p1, "A");
  await page.waitForFunction("RedlineHotSeat.getState().view === 'handoff'", undefined, { timeout: 4_000 });
  const state = await view(page);
  expect(state.ai_red_army.awaiting_ack).toBeNull();
  const next = seats.find(s => s.player_id === (state.pending_choice?.player_id ?? state.current_player_id))!;
  await claimed(page, next.controller);
  expect(await hotseat(page)).toMatchObject({ view: "handoff", displayedSeat: seats[1].player_id,
    handoffSeat: next.player_id, aiPublic: { open: false }, session: { unlocked: false } });
  expect(acks).toBe(1);
  if (next.controller === p1) bridge.hold(p1);
  await handoff(table, next);
  expect(table.errors).toEqual([]);
}, 100_000);

test.runIf(process.env.REDLINE_E2E === "worker")("1720: AI Red survives round 20; control moves from P2 to P1 only", async ({ onTestFinished }) => {
  const { startWorker } = await import("../worker/runtime.ts");
  const { restore, snapshot } = await import("../../packages/engine/snapshot.ts");
  const worker = await startWorker();
  onTestFinished(worker.close);
  const table = await padPage(browser, worker.url);
  const { page, bridge } = table;
  await page.click("#sfCreateAi");
  await page.click('[data-sf-control="joycon"]');
  await pair(table);
  bridge.press(p1, "A");
  await page.locator("#factionPicker").waitFor();
  const { seats } = await hotseat(page);
  expect(seats.map(s => s.controller)).toEqual(controllers);
  const [p1Id, p2Id] = seats.map(s => s.player_id);
  await start(page, seats, null);
  await page.waitForFunction(() => window.lastGameState.ai_red_army.public_hold);

  // Only move the private save to P2's last turn. The Worker plays Red and evaluates victory.
  const id = await gameId(page);
  const sql = await worker.storage(id);
  const [{ state }] = await sql.exec<{ state: string }>("SELECT state FROM room");
  const save: import("../../apps/worker/storage.ts").RoomSave = JSON.parse(state);
  const game = restore(save.session!.game);
  game.turn = 20;
  game.current_player_index = 1;
  game.event_deck.draw_pile = [game._event_by_name("quiet_times")!];
  game._start_event_phase();
  save.session!.game = snapshot(game);
  await sql.exec("UPDATE room SET state=?", JSON.stringify(save));
  await worker.hibernate(id);
  await page.reload();

  await claimed(page, p2);
  expect(await hotseat(page)).toMatchObject({ view: "handoff", handoffSeat: p2Id });
  bridge.press(p2, "A");
  await page.waitForFunction(pid => window.RedlineHotSeat?.getState().view === "open" &&
    window.RedlineSession.current().playerId === pid, p2Id);
  await claimed(page, p2);
  await firstHelp(table, p2);
  const before = await view(page);
  const redId = before.ai_red_army.player_id;
  expect(before).toMatchObject({
    turn: 20, game_phase: "main", turn_phase: "action", current_player_id: p2Id, winner: null,
    players: [{ id: p1Id }, { id: p2Id }, { id: redId, faction: "red_army" }],
    ai_red_army: { enabled: true, public_hold: true },
  });
  await advance(table, p2);
  await page.locator("#hotseatAiDismiss").waitFor({ timeout: 65_000 });
  expect(await hotseat(page)).toMatchObject({
    view: "waiting", displayedSeat: p2Id, controllerOwner: { controller: p2 }, aiPublic: { ended: true },
  });
  expect(await view(page)).toMatchObject({
    current_player_id: redId, winner: null, ai_red_army: { awaiting_ack: { turn: 20 } },
  });
  expect(await page.locator("#hotseatAiSteps li").count()).toBeGreaterThan(0);

  // P2 acknowledges before the 10-second timeout. Finishing must reconnect as P1 without another handoff.
  const resume = page.waitForResponse(`${worker.url}/resume`, { timeout: 8_000 });
  bridge.press(p2, "A");
  const response = await resume;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON().player_id).toBe(p1Id);
  await page.locator("#victoryModal").waitFor();
  await claimed(page, p1);
  expect(await seat(page)).toBe(p1Id);
  expect(await hotseat(page)).toMatchObject({
    view: "open", actor: { kind: "finished" }, handoffSeat: p1Id, displayedSeat: p1Id,
    controllerOwner: { seat: p1Id, controller: p1 },
  });
  const final = await view(page);
  checkHands(final, p1Id);
  expect(final).toMatchObject({
    turn: 21, game_phase: "finished", winner: "red_army", winner_player_id: redId, co_winners: [],
    pending_choice: null, ai_red_army: { status: { state: "finished" } },
  });
  expect(final.action_log).toContain("[Turn 20] End of turn for AI 紅軍");
  expect(await page.innerText("#victoryTitle")).toBe("AI 紅軍 獲勝");
  expect(await page.isVisible("#eventRevealModal")).toBe(false);

  bridge.press(p1, "down");
  await focus(page, "#victoryMinimizeBtn");
  await padIdle(page);
  await received(page, bridge.foreign(p1, p2, "A", "right"));
  expect(await page.isVisible("#victoryModal")).toBe(true);
  await focus(page, "#victoryMinimizeBtn");
  await screenshot(page, "ai-victory-p1-controls");
  bridge.press(p1, "A");
  await page.locator("#victoryBadge").waitFor();
  expect(await page.isVisible("#victoryModal")).toBe(false);
  expect(table.errors).toEqual([]);
}, 100_000);
