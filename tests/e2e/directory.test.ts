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

  test("rejects stale listings and lets the host remove an offline guest", async () => {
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
    host.once("dialog", dialog => dialog.accept());
    await host.getByRole("button", { name: /移除.*Guest/ }).click();
    await third.locator(".public-room", { hasText: "1 / 4" }).waitFor();
    await host.locator("#lobbyRoster", { hasText: "Guest" }).waitFor({ state: "hidden" });
    await host.locator("#listingToggle").click();
    await listed(third).waitFor({ state: "detached" });
  }, 45_000);

  test("guests can give up their seat, and a removed guest returns home without a stale seat", async () => {
    const [host, guest] = await Promise.all([open(), open()]);
    await create(host);
    const join = async () => {
      await listed(guest).filter({ hasText: "加入" }).click();
      await guest.fill("#playerName", "Visitor");
      await guest.click("#joinRoomBtn");
      await guest.click("#closeFactionPickerBtn");
      return seat(guest);
    };
    const first = await join();
    const leave = guest.getByRole("button", { name: "退出房間" });
    expect(await guest.getByRole("button", { name: /移除/ }).count()).toBe(0);
    guest.once("dialog", dialog => dialog.dismiss());
    await leave.click();
    expect(await seat(guest)).toBe(first);
    guest.once("dialog", dialog => dialog.accept());
    await leave.click();
    await guest.locator("#sfCreateHuman").waitFor();
    expect(await guest.inputValue("#sfRoomCode")).toBe("");
    await host.locator("#lobbyRoster", { hasText: "Visitor" }).waitFor({ state: "hidden" });
    expect(await join()).not.toBe(first);

    host.once("dialog", dialog => dialog.accept());
    await host.getByRole("button", { name: /移除.*Visitor/ }).click();
    await guest.locator("#sfCreateHuman").waitFor();
    await guest.locator("#sfJoinError", { hasText: "席位已釋出" }).waitFor();
    expect(await seat(guest)).toBeFalsy();
    await listed(guest).filter({ hasText: "加入" }).waitFor();
    await host.click("#listingToggle");
    await listed(guest).waitFor({ state: "detached" });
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

  test("listed host returns to the same ready seat without joining again", async () => {
    const host = await open();
    await host.click("#sfCreateAi");
    await host.click("#sfContinueBtn");
    await host.check("#sfPublicRoom");
    await host.fill("#playerName", "Kai");
    await host.click("#createRoomBtn");
    await ready(host, 1);
    await host.locator("#listingStatus", { hasText: "公開招募中" }).waitFor();
    await host.locator("#startGameBtn:enabled").waitFor();
    const gameId = await host.inputValue("#roomId");
    const original = await seat(host);
    const joins: string[] = [];
    host.on("request", req => {
      if (new URL(req.url()).pathname === "/join") joins.push(req.url());
    });
    await host.click("#sfBackBtn");
    await listed(host).waitFor();
    expect(await listed(host).innerText()).toBe("返回原席");
    await listed(host).click();
    async function checkHost() {
      await host.locator("#lobbyRoster .self.ready").waitFor();
      expect(await seat(host)).toBe(original);
      expect(await host.inputValue("#roomId")).toBe(gameId);
      expect(await host.isEnabled("#startGameBtn")).toBe(true);
      const lobby = await (await host.request.get(server.url + "/lobby/" + gameId)).json();
      expect(lobby).toMatchObject({ host_id: original, count: 1, players: [[original, "Kai"]],
        factions: { [original]: "taiwan_green" }, bases: { [original]: "臺北" } });
    }
    await checkHost();
    expect(await host.isVisible("#factionPicker")).toBe(false);
    await host.reload();
    await checkHost();
    expect(joins).toEqual([]);
    await host.click("#sfBackBtn");
    await host.locator("#sfCreateHuman").waitFor();
    expect(await host.inputValue("#sfRoomCode")).toBe(gameId);
    await host.getByRole("button", { name: "返回房間" }).click();
    await checkHost();
    expect(joins).toEqual([]);
    await host.click("#startGameBtn");
    await host.waitForFunction(() => window.lastGameState?.game_phase === "main");
  }, 45_000);

  test("listed host recovers an unconfirmed publication and retries a failed resume without joining", async () => {
    const host = await open();
    await host.route("**/listing", async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await host.click("#sfCreateHuman");
    await host.click("#sfContinueBtn");
    await host.check("#sfPublicRoom");
    await host.click("#createRoomBtn");
    await ready(host, 0);
    await host.locator("#listingStatus", { hasText: "發布失敗" }).waitFor();
    const id = await seat(host);
    const code = await host.inputValue("#roomId");
    const requests: string[] = [];
    host.on("request", req => {
      if (req.method() === "POST") requests.push(new URL(req.url()).pathname);
    });
    await host.click("#sfBackBtn");
    const row = listed(host).filter({ hasText: "加入" });
    await host.route("**/listing", route => route.abort(), { times: 1 });
    await row.click();
    await host.locator("#sfJoinError", { hasText: "重試" }).waitFor();
    expect(requests).toEqual(["/listing"]);
    requests.length = 0;

    await host.route("**/resume", route => route.abort(), { times: 1 });
    await row.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await host.locator("#sfJoinError", { hasText: "重試" }).waitFor();
    expect(requests).toEqual(["/listing", "/resume"]);
    expect(await seat(host)).toBeFalsy();
    await listed(host).click();
    await host.locator("#lobbyRoster .self.ready").waitFor();
    expect(await seat(host)).toBe(id);
    expect(await host.inputValue("#roomId")).toBe(code);
    expect(requests).not.toContain("/join");
    await host.locator("#listingStatus", { hasText: "公開招募中" }).waitFor();
    await host.click("#listingToggle");
    await host.locator("#listingStatus", { hasText: "未列出" }).waitFor();
  }, 35_000);

  test("a late resume cannot replace the start screen or recreate a deleted local seat", async () => {
    const host = await open();
    await create(host);
    const code = await host.inputValue("#roomId");
    await host.click("#sfBackBtn");
    const saved = await host.evaluate(() => localStorage.getItem("redline.sessions.v1")!);
    await host.route("**/resume", async route => {
      const result = await route.fetch();
      await host.evaluate(id => {
        const sessions = JSON.parse(localStorage.getItem("redline.sessions.v1")!);
        delete sessions[id];
        localStorage.setItem("redline.sessions.v1", JSON.stringify(sessions));
      }, code);
      await route.fulfill({ response: result });
    }, { times: 1 });
    await listed(host).click();
    await host.locator("#sfJoinError", { hasText: "重試" }).waitFor();
    expect(await seat(host)).toBeFalsy();
    expect(await host.evaluate(() => localStorage.getItem("redline.sessions.v1"))).toBe("{}");
    await host.click("#roomsUpdate");
    await listed(host).filter({ hasText: "加入" }).waitFor();
    await host.evaluate(value => localStorage.setItem("redline.sessions.v1", value), saved);
    await host.reload();
    await listed(host).filter({ hasText: "返回原席" }).click();
    await host.locator("#listingStatus", { hasText: "公開招募中" }).waitFor();
    await host.click("#listingToggle");
    await host.locator("#listingStatus", { hasText: "未列出" }).waitFor();
  }, 30_000);

  test("listed guest and host restore the selected room, not the newest same-name seat", async () => {
    const [host, guest] = await Promise.all([open(), open()]);
    await create(host);
    const code = await host.inputValue("#roomId");
    const firstHost = await seat(host);
    await listed(guest).waitFor();
    const old = await listed(guest).getAttribute("id");
    await host.click("#listingToggle");
    await listed(guest).waitFor({ state: "detached" });
    await host.click("#listingToggle");
    await listed(guest).waitFor();
    const listing = await listed(guest).getAttribute("id");
    expect(listing).not.toBe(old);
    await listed(guest).click();
    await guest.fill("#playerName", "P1");
    await guest.click("#joinRoomBtn");
    await ready(guest, 1);
    const guestSeat = await seat(guest);
    expect(guestSeat).not.toBe(firstHost);
    await guest.locator("#lobbyRoster .self.ready").waitFor();
    await guest.click("#sfBackBtn");
    await host.click("#sfBackBtn");
    await create(host);
    expect(await seat(host)).not.toBe(firstHost);
    await host.click("#sfBackBtn");
    await expect.poll(() => listed(host).count()).toBe(2);
    for (const [page, id] of [[host, firstHost], [guest, guestSeat]] as const) {
      const entry = page.locator("#" + listing);
      await entry.waitFor();
      expect(await entry.innerText()).toBe("返回原席");
      await entry.click();
      await page.locator("#lobbyRoster .self.ready").waitFor();
      expect(await seat(page)).toBe(id);
      expect(await page.inputValue("#roomId")).toBe(code);
      expect(await page.isEnabled("#startGameBtn")).toBe(page === host);
    }
    const lobby = await (await host.request.get(server.url + "/lobby/" + code)).json();
    expect(lobby).toMatchObject({ host_id: firstHost, count: 2 });
    await host.click("#startGameBtn");
    await host.waitForFunction(() => window.lastGameState?.game_phase === "main");
  }, 45_000);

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

  const room = (label: string, human_count: number, ai_red_army: boolean) => ({
    listing_id: crypto.randomUUID(), label, human_count, human_capacity: ai_red_army ? 3 : 4,
    ai_red_army, market_mode: ai_red_army ? "sample_53" : "all_cards", requires_red_army: false,
  });

  test("entry fills every viewport, keeps the art aligned and leaves each control reachable", async () => {
    const page = await open();
    const rooms = Array.from({ length: 12 }, (_, i) => room("R" + i, i % 3 + 1, i % 2 === 1));
    await page.route("**/rooms", route => route.fulfill({ json: { rooms, version: 1000, next_cursor: "more" } }));
    await page.reload();
    await expect.poll(() => listed(page).count()).toBe(12);
    for (const [width, height] of [[1280, 720], [1024, 768], [1920, 1080], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const phone = width === 390;
      const box = await page.evaluate(() => {
        const rect = (selector: string) => {
          const { left, top, right, bottom, width } = document.querySelector(selector)!.getBoundingClientRect();
          return { left, top, right, bottom, width };
        };
        return {
          stage: rect(".we-stage"), art: rect(".we-art"), floor: rect(".we-floor"), fx: rect("#sfFxCanvas"),
          wire: rect(".we-wire > svg"), deck: rect(".we-deck"), human: rect("#sfCreateHuman"), ai: rect("#sfCreateAi"),
          rooms: rect("#onlineRooms"), header: rect("#onlineRooms > header"), code: rect(".sf-path-join"),
          scroll: rect("#roomsScroll"), settings: rect(".sf-fx-controls"),
          overflow: Array.from(document.querySelectorAll(".public-room"))
            .filter(el => el.scrollWidth > el.clientWidth + 1).length,
          pageWidth: document.documentElement.scrollWidth,
        };
      });
      const at = `${width}×${height}`;
      // The artwork, the radar canvas and the red line share one rectangle at every size.
      for (const layer of [box.fx, box.wire]) {
        for (const side of ["left", "top", "width"] as const) expect(layer[side], at).toBeCloseTo(box.art[side], 0);
      }
      expect(box.art.left, at).toBeLessThanOrEqual(0);
      expect(box.art.right, at).toBeGreaterThanOrEqual(width);
      expect(box.stage.left, at).toBe(0);
      expect(box.stage.right, at).toBe(width);
      // The red line is row 497 of the 1280px wide source and forms the top edge of the panel.
      expect(Math.abs(box.art.top + box.art.width * 497 / 1280 - box.deck.top), at).toBeLessThan(1.5);
      expect(box.pageWidth, at).toBe(width);
      expect(box.overflow, at).toBe(0);
      expect(box.deck.right, at).toBeLessThanOrEqual(width);
      expect(box.settings.bottom, at).toBeLessThan(box.deck.top);
      // Room codes belong to the list header, flush with its right-hand side.
      expect(box.code.top, at).toBeGreaterThanOrEqual(box.header.top);
      expect(box.code.bottom, at).toBeLessThanOrEqual(box.header.bottom);
      expect(box.header.right - box.code.right, at).toBeLessThan(12);
      if (phone) {
        expect(box.human.bottom, at).toBeLessThanOrEqual(box.rooms.top);
      } else {
        expect(box.art.top, at).toBeLessThan(0.5);
        expect(Math.abs(box.art.bottom - box.floor.top), at).toBeLessThan(1.5);
        expect(box.floor.bottom, at).toBeCloseTo(height, 0);
        expect(box.deck.bottom, at).toBeLessThanOrEqual(height);
        expect(box.ai.right, at).toBeLessThanOrEqual(box.rooms.left);
        expect(box.scroll.bottom, at).toBeLessThanOrEqual(box.deck.bottom);
      }
      for (const selector of ["#sfCreateHuman", "#sfCreateAi", "#sfRoomCode", "#sfJoinBtn", "#roomsUpdate", "#roomsMore",
        "#sfFxMotion", '[data-sf-fx-quality="low"]']) {
        await page.locator(selector).click({ trial: true });
      }
      await listed(page).last().click({ trial: true });
      await listed(page).first().click({ trial: true });
      await page.evaluate(() => document.querySelector("#lobby")!.scrollTo(0, 0));
      await screenshot(page, `public-entry-full-${width}`);
    }
  }, 40_000);

  test("entry rows, seats and effect settings reflect live state", async () => {
    const page = await open();
    // Startup resumes the saved seat and drops one the server does not know, so MINE needs a real seat.
    await create(page);
    await page.click("#sfBackBtn");
    await listed(page).filter({ hasText: "返回原席" }).waitFor();
    const id = await listed(page).filter({ hasText: "返回原席" }).getAttribute("id");
    expect(id).toMatch(/^join-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
    const rooms = [{ ...room("MINE", 2, false), listing_id: id!.slice("join-".length) }, room("AI", 1, true)];
    await page.route("**/rooms", route => route.fulfill({ json: { rooms, version: 1000, next_cursor: null } }));
    await page.reload();
    await expect.poll(() => listed(page).count()).toBe(2);
    const [mine, ai] = [page.locator(".public-room").first(), page.locator(".public-room").last()];
    expect(await mine.locator("button").innerText()).toBe("返回原席");
    expect(await ai.locator("button").innerText()).toBe("加入");
    for (const [row, seats, filled, own, mode, side] of [
      [mine, 4, 2, 1, "一般", "真人紅軍"], [ai, 3, 1, 0, "簡單", "AI 紅軍"],
    ] as const) {
      expect(await row.locator(".room-pips i").count()).toBe(seats);
      expect(await row.locator(".room-pips i[class]").count()).toBe(filled);
      expect(await row.locator(".room-pips .me").count()).toBe(own);
      expect(await row.locator(".room-seats").innerText()).toContain(`${filled} / ${seats}`);
      expect(await row.locator(".room-mode").innerText()).toBe(mode);
      expect(await row.locator(".room-side").innerText()).toBe(side);
    }

    const fx = page.locator("#sfFx");
    const motion = page.locator("#sfFxMotion");
    const pulse = () => page.locator(".we-pulse").evaluate(el => getComputedStyle(el).display);
    const blur = () => page.locator(".we-deck").evaluate(el => getComputedStyle(el).backdropFilter);
    if (await fx.getAttribute("data-fx") === "fallback") {
      // Without WebGL2 both settings are disabled and nothing may animate.
      expect(await motion.isDisabled()).toBe(true);
      expect(await pulse()).toBe("none");
    } else {
      expect(await motion.getAttribute("aria-checked")).toBe("true");
      expect(await pulse()).not.toBe("none");
      await motion.click();
      expect(await motion.getAttribute("aria-checked")).toBe("false");
      expect(await fx.getAttribute("data-fx-motion")).toBe("off");
      expect(await pulse()).toBe("none");
      await page.click('[data-sf-fx-quality="low"]');
      expect(await page.getAttribute('[data-sf-fx-quality="low"]', "aria-pressed")).toBe("true");
      expect(await blur()).toBe("none");
      await page.click('[data-sf-fx-quality="high"]');
      expect(await blur()).toContain("blur");
    }

    // Only the entry is responsive; the next step gets the fixed stage back.
    const stage = () => page.locator("#designStage").evaluate(el => getComputedStyle(el).transform);
    const viewport = page.locator('meta[name="viewport"]');
    expect(await stage()).toBe("none");
    expect(await viewport.getAttribute("content")).toContain("device-width");
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.click("#sfCreateHuman");
    await page.locator("#sfContinueBtn").waitFor();
    expect(await stage()).not.toBe("none");
    expect(await viewport.getAttribute("content")).toBe("width=980");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("16px");
  }, 30_000);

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
