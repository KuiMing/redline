import type { Browser, Page, WebSocketRoute } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { act, checkHands, dismissAnnouncements, ready, seat, settle, view } from "./game.ts";
import { launchBrowser, openPage, recordScenario, runtime, screenshot, startServer } from "./local.ts";

describe.runIf(runtime === "worker")("public rooms", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let browser: Browser;
  beforeAll(async () => {
    server = await startServer();
    browser = await launchBrowser();
  }, 30_000);
  beforeEach(recordScenario);
  afterEach(async () => {
    await Promise.all(browser.contexts().map(c => c.close()));
  });
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
  });

  const open = () => openPage(browser, server.url);
  const listed = (page: Page) => page.locator(".public-room button");

  async function create(host: Page) {
    await host.locator("#sfCreateHuman").click();
    await host.locator("#sfContinueBtn").click();
    expect(await host.locator("#sfPublicRoom").isChecked()).toBe(false);
    await host.locator("#sfPublicRoom").check();
    await host.locator("#playerName").fill("P1");
    await host.locator("#createRoomBtn").click();
    await host.locator("#factionPicker").waitFor();
    await ready(host, 0);
    await host.locator("#listingStatus", { hasText: "公開招募中" }).waitFor();
  }

  test("subscribes from home, retries a lost join, plays and resumes without exchanging a code", async () => {
    const guest = await open();
    await guest.locator("#roomsMessage", { hasText: "目前沒有" }).waitFor();
    const host = await open();
    await create(host);
    await listed(guest).waitFor();
    await host.locator("#listingToggle").click();
    await listed(guest).waitFor({ state: "detached" });
    await host.locator("#listingToggle").click();
    await listed(guest).waitFor();
    await host.reload();
    await host.locator("#listingStatus", { hasText: "公開招募中" }).waitFor();
    expect(await host.locator("#onlineRooms").isVisible()).toBe(false);
    for (const [width, height] of [[1280, 720], [1024, 768], [760, 480]]) {
      await guest.setViewportSize({ width, height });
      await listed(guest).click({ trial: true });
      await guest.locator("#sfCreateHuman").click({ trial: true });
      await screenshot(guest, `public-entry-${width}`);
    }
    await listed(guest).focus();
    await guest.keyboard.press("Enter");
    await guest.locator("#playerName").fill("P2");
    expect(await guest.locator("#roomId").isVisible()).toBe(false);
    await guest.route("**/join", async route => {
      const body = route.request().postDataJSON();
      expect(Object.keys(body).sort()).toEqual(["device_id", "join_request_id", "listing_id", "name"]);
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await guest.locator("#joinRoomBtn").click();
    await guest.locator("#lobbyStatusHint", { hasText: "重試" }).waitFor();
    expect(await seat(guest)).toBeFalsy();
    await guest.locator("#joinRoomBtn").click();
    await ready(guest, 1);
    const spectator = await open();
    await spectator.locator(".public-room", { hasText: "2 / 4" }).waitFor();
    await host.locator("#startGameBtn").click();
    await listed(spectator).waitFor({ state: "detached" });
    const pages = [host, guest];
    for (const page of pages) {
      await page.locator("#hand .hand-card").first().waitFor({ state: "attached" });
      checkHands(await view(page), await seat(page));
    }
    const id = await seat(guest);
    await settle({ host, pages, players: new Map([[id, guest], [await seat(host), host]]) });
    await dismissAnnouncements(guest);
    await guest.locator('[data-view="command"]').click();
    await act(pages, guest, () => guest.locator('#hand [data-card-mode="resource"]').first().click());
    const state = await view(guest);
    await guest.reload();
    await guest.locator("#hand .hand-card").first().waitFor({ state: "attached" });
    expect(await seat(guest)).toEqual(id);
    expect((await view(guest)).players).toEqual(state.players);
  }, 60_000);

  test("rejects stale listings, preserves names and leaves unready seats in place", async () => {
    const [host, guest, third] = await Promise.all([open(), open(), open()]);
    await create(host);
    await listed(guest).click();
    await guest.locator("#playerName").fill("Guest");
    await host.locator("#listingToggle").click();
    await host.locator("#listingStatus", { hasText: "未列出" }).waitFor();
    await guest.locator("#joinRoomBtn").click();
    await guest.locator("#sfJoinError", { hasText: "重新選擇" }).waitFor();
    await host.locator("#listingToggle").click();
    await listed(guest).click();
    expect(await guest.locator("#playerName").inputValue()).toBe("Guest");
    await guest.locator("#joinRoomBtn").click();
    await guest.locator("#factionPicker").waitFor();
    await guest.close();
    await third.locator(".public-room", { hasText: "2 / 4" }).waitFor();
    await host.locator("#lobbyRoster", { hasText: "Guest" }).waitFor();
    expect(await host.locator("#startGameBtn").isDisabled()).toBe(true);
    await host.locator("#listingToggle").click();
    await listed(third).waitFor({ state: "detached" });
  }, 45_000);

  test("retries publication without recreating; keeps focus through updates and hides a full room", async () => {
    const [host, guest] = await Promise.all([open(), open()]);
    let creations = 0;
    host.on("request", req => { if (new URL(req.url()).pathname === "/create") creations++; });
    await host.route("**/listing", route => route.fulfill({ status: 503 }), { times: 1 });
    await host.locator("#sfCreateHuman").click();
    await host.locator("#sfContinueBtn").click();
    await host.locator("#sfPublicRoom").check();
    await host.locator("#createRoomBtn").click();
    await host.locator("#closeFactionPickerBtn").click();
    await host.locator("#listingStatus", { hasText: "發布失敗" }).waitFor();
    await host.locator("#listingToggle").click();
    await listed(guest).waitFor();
    expect(creations).toBe(1);
    const game_id = await host.evaluate(() => window.RedlineSession.current().gameId);
    const focus = await listed(guest).evaluate(el => window.RedlineController.focusElement(el));
    expect(focus).toBe(true);
    for (const name of ["p2", "p3", "p4"]) {
      await fetch(server.url + "/join", { method: "POST", body: JSON.stringify({ game_id, name }) });
      if (name === "p3") {
        await guest.locator(".public-room", { hasText: "最後一席須選紅軍" }).waitFor();
        expect(await listed(guest).evaluate(el => el === document.activeElement)).toBe(true);
      }
    }
    await listed(guest).waitFor({ state: "detached" });
    await host.locator("#listingStatus", { hasText: "已滿" }).waitFor();
  }, 30_000);

  test("scrolls through multiple pages and returns to the list without claiming a seat", async () => {
    const page = await open();
    const rows = Array.from({ length: 21 }, (_, i) => ({
      listing_id: crypto.randomUUID(), label: String(i), human_count: 1, human_capacity: 3,
      ai_red_army: true, market_mode: "all_cards", requires_red_army: false,
    }));
    await page.route("**/rooms*", route => {
      const more = new URL(route.request().url()).searchParams.get("cursor") === "page2";
      return route.fulfill({ json: {
        rooms: more ? rows.slice(20) : rows.slice(0, 20), version: 1000, next_cursor: more ? null : "page2",
      } });
    });
    await page.locator("#roomsUpdate").click();
    await page.locator("#roomsMore").click();
    await expect.poll(() => listed(page).count()).toBe(21);
    await listed(page).last().click();
    await page.locator("#roomSettingsSummary", { hasText: "AI 紅軍" }).waitFor();
    await page.locator("#sfBackBtn").click();
    await page.locator("#roomsMore").waitFor();
    expect(await seat(page)).toBeFalsy();
  }, 25_000);

  test("coalesces pushed versions during reads, reconnects and stops when leaving home", async () => {
    const page = await open();
    let socket: WebSocketRoute;
    let subscriptions = 0;
    let reads = 0;
    await page.routeWebSocket("**/rooms/ws", ws => {
      subscriptions++;
      socket = ws;
      ws.send(JSON.stringify({ version: subscriptions === 1 ? 0 : 4 }));
    });
    await page.route("**/rooms", async route => {
      ++reads;
      if (reads === 1) {
        await expect.poll(() => subscriptions).toBe(1);
        for (const version of [1, 2, 3]) socket.send(JSON.stringify({ version }));
        await route.fulfill({ json: { rooms: [], version: 0 } });
      } else if (reads === 2) {
        await route.fulfill({ status: 503 });
      } else {
        await route.fulfill({ json: { rooms: [], version: subscriptions === 1 ? 3 : 4 } });
      }
    });
    await page.reload();
    await page.locator("#roomsMessage", { hasText: "無法取得" }).waitFor();
    await page.locator("#roomsMessage", { hasText: "目前沒有" }).waitFor();
    expect(reads).toBe(3);
    await socket!.close();
    await expect.poll(() => subscriptions, { timeout: 5000 }).toBe(2);
    await expect.poll(() => reads).toBe(4);
    await page.waitForTimeout(10_200);
    expect(reads).toBe(4);
    const closed = new Promise<void>(resolve => socket.onClose(() => resolve()));
    await page.locator("#sfCreateHuman").click();
    await closed;
    await page.locator("#sfBackToEntry").click();
    await expect.poll(() => subscriptions).toBe(3);
  }, 35_000);
});
