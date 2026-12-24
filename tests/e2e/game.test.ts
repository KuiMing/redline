import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { mockBridge, pads } from "./bridge.ts";
import {
  act,
  checkHands,
  dismissAnnouncements,
  dispatch,
  ready,
  seat,
  settle,
  startGame,
  view,
} from "./game.ts";
import { launchBrowser, openPage, recordScenario, runtime, screenshot, startServer } from "./local.ts";

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
}, 30_000);
beforeEach(recordScenario);
afterAll(async () => {
  await server?.stop();
});

test(`regular ${runtime === "worker" ? "Worker" : "Node"} startup exposes no victory fixture`, async () => {
  const response = await fetch(`${server.url}/test/setup-victory-proof`, { method: "POST", body: "{}" });
  expect(response.status).toBe(404);
});

test("existing Python MCP client creates, plays, resumes and acts again", async () => {
  await promisify(execFile)(
    "uv",
    ["run", "--offline", "--no-sync", "python", "-B", "tests/e2e/mcp_client.py"],
    {
      timeout: 40_000,
      env: {
        ...process.env,
        PYTHONPATH: process.cwd(),
        REDLINE_BASE_URL: server.url,
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
      },
    },
  );
}, 45_000);

describe("unmodified browser client", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  }, 30_000);
  afterEach(async () => {
    await Promise.all(browser.contexts().map((c) => c.close()));
  }, 15_000);
  afterAll(async () => {
    await browser?.close();
  });

  test("only a local computer host sees LAN controls", async () => {
    const page = await openPage(browser, server.url);
    await page.locator("#sfCreateHuman").click();
    await page.locator("#sfContinueBtn").click();
    await page.locator("#createRoomBtn").waitFor();
    if (runtime === "worker") {
      expect(await page.locator("#lanInfoField, #lanUrl, #copyLanUrlBtn").count()).toBe(0);
      expect(await page.evaluate(() => performance.getEntriesByType("resource")
        .some(r => new URL(r.name).pathname === "/server-info"))).toBe(false);
    } else {
      expect(await page.locator("#lanInfoField").isVisible()).toBe(true);
    }
  });

  test("host and guest stay home on reload and can return to their original seats", async () => {
    const [host, guest] = await Promise.all([openPage(browser, server.url), openPage(browser, server.url)]);
    await host.locator("#sfCreateHuman").click();
    await host.locator("#sfContinueBtn").click();
    await host.locator("#createRoomBtn").click();
    await host.locator("#closeFactionPickerBtn").click();
    const code = await host.locator("#roomId").inputValue();
    await guest.locator("#sfRoomCode").fill(code);
    await guest.locator("#sfJoinBtn").click();
    await guest.locator("#playerName").fill("n2");
    await guest.locator("#joinRoomBtn").click();
    await guest.locator("#closeFactionPickerBtn").click();

    for (const page of [host, guest]) {
      const id = await seat(page);
      const back = page.getByRole("button", { name: "← 返回主畫面" });
      if (page === host) await back.click();
      else await back.press("Enter");
      await page.locator("#sfCreateHuman").waitFor();
      expect(await seat(page)).toBeFalsy();
      if (runtime === "worker") await page.locator("#onlineRooms").waitFor();

      await page.reload();
      await page.locator("#sfCreateHuman").waitFor();
      expect(await seat(page)).toBeFalsy();
      expect(await page.locator("#sfRoomCode").inputValue()).toBe(code);
      await page.getByRole("button", { name: "返回房間" }).click();
      await page.locator("#closeFactionPickerBtn").click();
      expect(await seat(page)).toBe(id);
      expect(await page.locator("#roomId").inputValue()).toBe(code);
      await back.click({ trial: true });
    }
  }, 30_000);

  test("two players play, reload, hand off and finish all 20 rounds", async () => {
    const game = await startGame(browser, server.url, 2, "sample_53");
    const [red, guest] = game.pages;
    const id = await seat(guest);
    const initial = await settle(game);
    expect(initial.current_player).toBe("P2");
    expect(initial.turn).toBe(1);
    await dismissAnnouncements(guest);
    await guest.locator('[data-view="command"]').click();
    await screenshot(guest, "01-first-turn");
    const handSize = (await view(guest)).players.find((p) => p.id === id)!.hand.length;
    await act(game.pages, guest, () => guest.locator('#hand [data-card-mode="resource"]').first().click());
    const played = (await view(guest)).players.find((p) => p.id === id)!;
    expect(played.hand).toHaveLength(handSize - 1);
    expect((await view(red)).players.find((p) => p.id === id)!.hand).toEqual(
      played.hand.map(() => "未知手牌"),
    );

    const resumed = guest.waitForResponse(`${server.url}/resume`);
    await guest.reload();
    expect((await resumed).ok()).toBe(true);
    await guest.locator("#hand .hand-card").first().waitFor();
    expect(await seat(guest)).toBe(id);
    expect((await view(guest)).players.find((p) => p.id === id)).toEqual(played);
    await settle(game);
    await dismissAnnouncements(guest);
    await screenshot(guest, "02-resumed");
    await act(game.pages, guest, () => guest.locator("#advanceStepBtn").click());
    const handedOff = await settle(game);
    expect(handedOff.current_player).toBe("P1");
    await dismissAnnouncements(red);
    await red.locator('[data-view="command"]').click();
    await screenshot(red, "03-red-turn");
    await act(game.pages, red, () => red.locator('#hand [data-card-mode="resource"]').first().click());
    await settle(game);
    await act(game.pages, red, () => red.locator("#advanceStepBtn").click());

    // Passive survival strategy: spend one card when available, then pass. Only the
    // owner of a pending choice can answer it, including during round settlement.
    for (let turn = 2; turn <= 20; turn++) {
      for (const actor of [guest, red]) {
        const state = await settle(game);
        const current = state.players.find((p) => p.name === state.current_player)!;
        expect(state.turn).toBe(turn);
        expect(current.id).toBe(await seat(actor));
        expect(state.turn_phase).toBe("action");
        if (current.hand.length) {
          await act(game.pages, actor, () => dispatch(actor, "play_card", { index: 0, mode: "resource" }));
          await settle(game);
        }
        await act(game.pages, actor, () => dispatch(actor, "advance"));
      }
    }
    await settle(game);
    for (const page of game.pages) {
      expect(await view(page)).toMatchObject({ game_phase: "finished", winner: "red_army" });
      await page.locator("#victoryModal").waitFor();
      await dismissAnnouncements(page);
      expect(await page.locator("#victoryTitle").innerText()).toContain("P1 獲勝");
      const winner = page.locator("#victorySummary .winner-row");
      await winner.click({ trial: true });
      expect(await winner.locator(".victory-player-name").innerText()).toContain("P1");
      await page.locator("#victoryEndingArt").evaluate(async (image) => {
        if (!(image instanceof HTMLImageElement) || !image.src) throw new Error("Missing victory art");
        await image.decode();
      });
      await screenshot(page, page === red ? "04-victory" : "05-guest-victory");
      // A minimized peer notice can overlap the lower-left button. Test keyboard activation as well.
      await page.locator("#victoryMinimizeBtn").press("Enter");
      await page.locator("#victoryModal").waitFor({ state: "hidden" });
      await page.locator("#victoryBadge").waitFor();
    }
  }, 150_000);

  test.each([3, 4])(
    "%i seats see only their own hands and agree on a full round",
    async (count) => {
      const game = await startGame(browser, server.url, count, "all_cards");
      for (const page of [...game.pages.slice(1), game.host]) {
        const state = await settle(game);
        expect(state.players.find((p) => p.name === state.current_player)?.id).toBe(await seat(page));
        await act(game.pages, page, () => dispatch(page, "advance"));
      }
      await settle(game);
      for (const page of game.pages) {
        expect(await view(page)).toMatchObject({ turn: 2, current_player: "P2" });
      }
      await dismissAnnouncements(game.pages[1]);
      await game.pages[1].locator('[data-view="command"]').click();
      await screenshot(game.pages[1], `${count}-seats`);
    },
    90_000,
  );

  test("the map data and a second socket for the same seat stay consistent across a handoff", async () => {
    const game = await startGame(browser, server.url, 2, "all_cards");
    await settle(game);
    const player = game.pages[1];
    const map = await (await player.request.get(`${server.url}/map-data`)).json();
    const coordinates = await (await player.request.get(`${server.url}/map-geo-coordinates`)).json();
    expect(Object.keys(coordinates).sort()).toEqual(Object.keys(map.towns).sort());
    expect(map.towns).toHaveProperty("臺北");

    await dismissAnnouncements(player);
    await player.locator('[data-view="map"]').click();
    const iframe = player.frameLocator("#strategicMapFrame");
    await iframe.locator("#map.leaflet-container .leaflet-map-pane").waitFor({ state: "attached" });
    const frame = player.frames().find((f) => f.url().includes("/static/leaflet_game_map.html"))!;
    const revision = (await view(player)).revision;
    await frame.waitForFunction((r) => window.lastGameState?.revision === r, revision);
    expect((await frame.evaluate(() => window.lastGameState)).map).toEqual((await view(player)).map);
    await screenshot(player, "strategic-map");
    await act(game.pages, player, () => dispatch(player, "advance"));
    const settled = await settle(game);
    await frame.waitForFunction((r) => window.lastGameState?.revision === r, settled.revision);
    const next = await frame.evaluate(() => window.lastGameState);
    expect(next.current_player).toBe("P1");
    expect(next.map).toEqual((await view(player)).map);
    expect(next.map.legal_organization_moves).toEqual({});
    checkHands(next, await seat(player));
  }, 60_000);

  test("mock Bridge pairs two Joy-Cons and keeps the hand masked until the new seat confirms", async () => {
    const bridge = mockBridge();
    const page = await openPage(browser, server.url, bridge.connect);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) bridge.reset();
    });
    await page.locator("#sfCreateHuman").click();
    await page.locator('[data-sf-control="joycon"]').click();
    await page.waitForFunction(
      () => window.RedlineStartFlow.getState().listeners.filter((l) => l.owned).length === 2,
    );
    for (const pad of pads) {
      bridge.press(pad, "SL+SR");
      await page.waitForFunction((id) => window.RedlineStartFlow.getState().paired.includes(id), pad);
    }
    await page.waitForFunction((id) => window.RedlineController.getState().controller.owned === id, pads[0]);
    await page.locator("#sfContinueBtn").click();
    await page.locator("#factionPicker").waitFor();
    const seats = await page.evaluate(() => window.RedlineHotSeat.getState().seats);
    expect(seats.map((s) => s.controller)).toEqual(pads);
    for (const [index, player] of seats.entries()) {
      await page.waitForFunction(
        (id) =>
          window.RedlineSession?.current().playerId === id &&
          window.RedlineHotSeat?.getState().controllerOwner.seat === id,
        player.player_id,
      );
      await ready(page, index);
    }
    await page.waitForFunction((id) => window.RedlineSession?.current().playerId === id, seats[0].player_id);
    await page.locator("#startGameBtn:enabled").click();
    async function confirmHandoff(index: number) {
      const actor = seats[index];
      await page.waitForFunction((id) => {
        const s = window.RedlineHotSeat?.getState();
        return s?.view === "handoff" && s.handoffSeat === id && s.controllerOwner.seat === id;
      }, actor.player_id);
      await page.locator("#hotseatMask").waitFor();
      await page.locator("#hand .hand-card").first().waitFor({ state: "attached" });
      expect(await page.locator("#hand").isVisible()).toBe(false);
      expect(await page.locator("#stageViewport").evaluate((el) => el.hasAttribute("inert"))).toBe(true);
      await screenshot(page, index === 1 ? "handoff-masked" : "handoff-back-masked");
      bridge.press(actor.controller, "A");
      await page.waitForFunction(
        (id) =>
          window.RedlineHotSeat?.getState().view === "open" &&
          window.RedlineSession?.current().playerId === id,
        actor.player_id,
      );
      await page.locator("#hotseatMask").waitFor({ state: "hidden" });
      await page.locator("#hand .hand-card").first().waitFor({ state: "attached" });
      expect(await page.locator("#stageViewport").evaluate((el) => el.hasAttribute("inert"))).toBe(false);
      checkHands(await view(page), actor.player_id);
    }
    await confirmHandoff(1);
    await dismissAnnouncements(page);
    await page.locator("#joyconHelpCloseBtn").click();
    await page.locator("#hand .hand-card").first().waitFor();
    await screenshot(page, "handoff-confirmed");
    await act([page], page, () => page.locator("#advanceStepBtn").click());
    await confirmHandoff(0);
  }, 90_000);

  test("built-in Red Army takes a turn without revealing its hand", async () => {
    const game = await startGame(browser, server.url, 1, "sample_53", true);
    const initial = await settle(game);
    const red = initial.players.find((p) => p.faction === "red_army")!;
    expect(initial.ai_red_army.player_id).toBe(red.id);
    expect(initial.current_player).toBe("P1");
    await dismissAnnouncements(game.host);
    await act(game.pages, game.host, () => dispatch(game.host, "advance"));
    await game.host.waitForFunction(
      (previous) => {
        const { turn, ai_red_army } = window.lastGameState;
        return turn > 1 || (ai_red_army.public_report?.steps.length ?? 0) > previous;
      },
      initial.ai_red_army.public_report?.steps.length ?? 0,
      { timeout: 30_000 },
    );
    const state = await view(game.host);
    expect(state.ai_red_army.status.state).not.toBe("error");
    checkHands(state, await seat(game.host));
    await screenshot(game.host, "ai-turn");
  }, 60_000);
});
