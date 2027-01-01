import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { mockBridge, pads } from "./bridge.ts";
import {
  act,
  checkHands,
  dismissAnnouncements,
  dispatch,
  endAction,
  ready,
  seat,
  settle,
  startGame,
  startGameFromPages,
  strategicMap,
  view,
} from "./game.ts";
import { launchBrowser, openPage, recordScenario, runtime, screenshot, startServer } from "./local.ts";
import { settleByPointer } from "./pointer-choices.ts";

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
      await page.reload();
      await page.locator("#factionPicker").waitFor();
      expect(await seat(page)).toBe(id);
    }
  }, 30_000);

  async function createRoom(ai = false) {
    const page = await openPage(browser, server.url);
    await page.click(ai ? "#sfCreateAi" : "#sfCreateHuman");
    await page.click("#sfContinueBtn");
    await page.click("#createRoomBtn");
    await page.locator("#factionPicker").waitFor();
    return page;
  }

  const choose = (page: Page, group: string, name: string) =>
    page.locator(group).getByRole("button", { name, exact: true }).click();

  async function liberalBase(page: Page) {
    await choose(page, "#factionList", "反賊");
    await choose(page, "#factionVariantList", "自由派");
    const beijing = page.locator('[data-base-town="北京"]');
    expect(await beijing.isDisabled()).toBe(true);
    expect(await beijing.getAttribute("title")).toContain("紅軍");
    expect(await page.isEnabled("#confirmFactionBtn")).toBe(false);
    await page.click('[data-base-town="丹東"]');
    await page.click("#confirmFactionBtn");
    await page.click("#toggleReadyBtn");
  }

  test("reserves Beijing for the AI before a liberal player confirms", async () => {
    const page = await createRoom(true);
    const scripts = await page.evaluate(() => performance.getEntriesByType("resource")
      .map(entry => new URL(entry.name)).map(url => url.pathname + url.search));
    expect(scripts).toEqual(expect.arrayContaining([
      "/static/app.js?v=command-center-3", "/static/style.css?v=command-center-3",
      "/static/room_timeline.js?v=command-center-3", "/static/room_timeline.css?v=command-center-3",
      "/static/hotseat_core.js?v=player-progress-1",
      "/static/controller_ui.js?v=command-center-1", "/static/hotseat_ui.js?v=room-seats-1",
    ]));
    if (runtime === "worker") expect(scripts).toContain("/static/room_directory.js?v=room-seats-1");
    const red = page.locator("#factionList button", { hasText: "紅軍" });
    expect(await red.isDisabled()).toBe(true);
    expect(await red.innerText()).toContain("AI 控制");
    await liberalBase(page);
    await page.click("#startGameBtn:enabled");
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await page.waitForFunction(() => window.lastGameState?.game_phase);
      const state = await view(page);
      expect(state.game_phase).toBe("main");
      expect(state.players).toMatchObject([
        { faction: "liberals", base: "丹東" }, { faction: "red_army", base: "北京" },
      ]);
      expect(state).toMatchObject({ pending_base_choices: {} });
    }
  }, 30_000);

  test("changing faction requires a fresh variant and submits the displayed base only", async () => {
    const page = await createRoom();
    await ready(page, 0);
    await page.locator("#lobbyRoster .self.ready").waitFor();
    const submissions: unknown[] = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/choose-faction") {
        const { faction_id, base_name } = req.postDataJSON();
        submissions.push({ faction_id, base_name });
      }
    });
    await page.click("#openFactionPickerBtn");
    await choose(page, "#factionList", "臺灣");
    const confirm = page.locator("#confirmFactionBtn");
    expect(await confirm.isEnabled()).toBe(false);
    expect(await page.innerText("#factionPickerInfo")).toContain("路線");
    await choose(page, "#factionVariantList", "藍線");
    expect(await confirm.isEnabled()).toBe(true);
    await page.click("#closeFactionPickerBtn");
    await page.click("#openFactionPickerBtn");
    expect(await page.innerText("#factionPickerInfo")).toContain("北京");
    await choose(page, "#factionList", "反賊");
    await choose(page, "#factionVariantList", "自由派");
    expect(await confirm.isEnabled()).toBe(false);
    await choose(page, "#factionList", "臺灣");
    await page.waitForResponse(r => new URL(r.url()).pathname.startsWith("/lobby/"));
    expect(await confirm.isEnabled()).toBe(false);
    expect(submissions).toEqual([]);
    await choose(page, "#factionVariantList", "綠線");
    expect(await page.innerText("#factionPickerInfo")).toContain("臺北");
    await confirm.click();
    await page.locator("#factionPicker").waitFor({ state: "hidden" });
    expect(submissions).toEqual([{ faction_id: "taiwan_green", base_name: "臺北" }]);
    await page.locator("#lobbyRoster .self", { hasText: "臺北" }).waitFor();
  }, 30_000);

  test.each([2, 4])("the picker marks claimed factions and updates a conflicting draft with %i players", async count => {
    const host = await createRoom();
    await ready(host, 0);
    const game_id = await host.inputValue("#roomId");
    for (let i = 2; i < count; i++) {
      const joined = await host.request.post(`${server.url}/join`, { data: { game_id, name: `P${i}` } });
      expect(await joined.json()).toHaveProperty("player_id");
    }
    const guest = await openPage(browser, server.url);
    await guest.fill("#sfRoomCode", game_id);
    await guest.click("#sfJoinBtn");
    await guest.fill("#playerName", `P${count}`);
    await guest.click("#joinRoomBtn");
    await guest.locator("#factionPicker").waitFor();
    const red = guest.locator("#factionList button", { hasText: "紅軍" });
    expect(await red.isDisabled()).toBe(true);
    expect(await red.innerText()).toContain("已被選走");

    await choose(guest, "#factionList", "臺灣");
    await choose(guest, "#factionVariantList", "藍線");
    expect(await guest.isEnabled("#confirmFactionBtn")).toBe(true);
    await host.click("#openFactionPickerBtn");
    expect(await host.innerText("#factionList .active")).toBe("紅軍");
    await choose(host, "#factionList", "臺灣");
    await choose(host, "#factionVariantList", "綠線");
    await host.click("#confirmFactionBtn");

    const taken = guest.locator("#factionList button:disabled", { hasText: "臺灣" });
    await taken.waitFor();
    expect(await taken.innerText()).toContain("已被選走");
    const hint = await guest.innerText("#factionPickerInfo");
    if (count === 4) {
      expect(hint).toMatch(/臺灣.*最後一個席位.*只能選擇紅軍/);
      expect(await guest.locator("#factionList button:enabled").allInnerTexts()).toEqual(["紅軍"]);
    } else {
      expect(hint).toMatch(/臺灣.*重新選擇/);
    }
    expect(await guest.isVisible("#factionVariantList")).toBe(false);
    expect(await guest.isVisible("#factionBaseList")).toBe(false);
    expect(await guest.isEnabled("#confirmFactionBtn")).toBe(false);
    expect(await red.innerText()).toBe("紅軍");
    await choose(guest, "#factionList", "紅軍");
    await guest.click("#confirmFactionBtn");
    await guest.locator("#lobbyRoster .self", { hasText: "紅軍" }).waitFor();
  }, 30_000);

  test("an occupied draft base cannot be confirmed after a lobby refresh", async () => {
    const host = await createRoom(true);
    await choose(host, "#factionList", "蒙古");
    await host.click('[data-base-town="東京"]');
    expect(await host.isEnabled("#confirmFactionBtn")).toBe(true);
    const guest = await openPage(browser, server.url);
    await guest.fill("#sfRoomCode", await host.inputValue("#roomId"));
    await guest.click("#sfJoinBtn");
    await guest.fill("#playerName", "second");
    await guest.click("#joinRoomBtn");
    await ready(guest, 2);
    await host.locator('#factionBaseList [data-base-town="東京"]:disabled').waitFor();
    expect(await host.isEnabled("#confirmFactionBtn")).toBe(false);
    expect(await host.innerText("#factionPickerInfo")).toContain("重新選擇");
    await host.click('[data-base-town="紐約"]');
    await host.click("#confirmFactionBtn");
    await host.locator("#lobbyRoster .self", { hasText: "紐約" }).waitFor();
  }, 30_000);

  test("room timeline filters chat and activity without interrupting a turn", async () => {
    const game = await startGame(browser, server.url, 2, "sample_53");
    const [red, guest] = game.pages;
    await settle(game);
    for (const page of game.pages) {
      await dismissAnnouncements(page);
      await page.click('[data-view="command"]');
    }
    expect(await guest.innerText(".hud-turn")).toBe("輪到你");
    expect(await red.innerText(".hud-turn")).toContain("P2");
    expect(await guest.innerText(".hud-organizations")).not.toContain("P2");
    expect(await guest.innerText(".hud-organizations")).toContain("P1");
    expect(await guest.innerText("#victoryProgress")).toContain("只計牆內組織");
    expect(await guest.innerText("#victoryProgress")).toContain("/14");
    expect(await red.innerText("#victoryProgress")).toContain("/20");
    expect(await red.innerText(".hud-chip-resource")).toContain("我 · P1");
    expect(await red.innerText("#phaseActionMeta")).toContain("等待 P2");
    expect(await red.innerText('[data-purchase-index="0"]')).toContain("等輪到你再選");
    await guest.click("#victoryProgress");
    expect(await guest.innerText("#myFactionBody")).toContain("有效進度");
    await guest.click('[data-view="command"]');
    await guest.click("#advanceStepBtn");
    await guest.locator("#lrConfirmModal").waitFor();
    await guest.click("#lrConfirmCancelBtn");
    expect(await guest.innerText("#phaseActionMeta")).not.toContain("下一步：結束行動");

    const state = await view(guest);
    await red.click("#timelineChat");
    await red.fill("#timelineInput", "草稿");
    await guest.fill("#timelineInput", "<b>一起玩</b>");
    await guest.press("#timelineInput", "Enter");
    const chat = red.locator('#timelineLog [data-kind="chat"]');
    await chat.waitFor();
    expect(await chat.innerText()).toContain("<b>一起玩</b>");
    expect(await chat.locator("div b").count()).toBe(0);
    expect(await view(guest)).toEqual(state);
    await act(game.pages, guest, () => guest.locator('#hand [data-card-mode="resource"]').first().click());
    await red.locator('#timelineActivity [data-unread]:not(:empty)').waitFor();
    expect(await red.inputValue("#timelineInput")).toBe("草稿");
    const activity = red.locator('#timelineLog [data-kind="activity"]');
    expect(await activity.count()).toBe(0);
    await red.click("#timelineActivity");
    expect(await activity.first().innerText()).toContain("P2");
    expect(await chat.count()).toBe(0);
    await red.click("#timelineCollapse");
    expect(await red.innerText("#timelineExpand")).toContain("展開側欄");
    const emoji = "🙂".repeat(240);
    await guest.fill("#timelineInput", emoji + "🙂");
    await guest.press("#timelineInput", "Enter");
    expect(await guest.inputValue("#timelineInput")).toBe(emoji + "🙂");
    expect(await guest.isVisible("#timelineLimit")).toBe(true);
    expect(await guest.isDisabled("#timelineSend")).toBe(true);
    await guest.fill("#timelineInput", emoji);
    await guest.click("#timelineSend");
    await red.locator('#timelineExpand [data-unread="chat"]:not(:empty)').waitFor();
    await red.click("#timelineExpand");
    await red.click("#timelineAll");
    expect(await red.inputValue("#timelineInput")).toBe("草稿");
    expect(await chat.count()).toBe(2);
    expect(await red.innerText("#timelineLog > :last-child")).toContain(emoji);
    const divider = red.locator("#timelineDivider");
    await divider.press("End");
    expect(await divider.getAttribute("aria-valuenow")).toBe("440");
    for (const width of [1280, 844]) {
      await red.setViewportSize({ width, height: Math.floor(width * 9 / 16) });
      expect(await red.locator("#roomTimeline").evaluate(pane => {
        const left = pane.getBoundingClientRect().left;
        const market = (id: string) => document.querySelector(`#${id} .purchase-card-item`)!.getBoundingClientRect();
        const random = market("purchaseRandom"), fixed = market("purchaseStatic");
        return Math.abs(random.left - fixed.left) < 1 && Math.abs(random.width - fixed.width) < 1 &&
          [...document.querySelectorAll("#hand .card, #purchaseStatic button, #purchaseRandom button")]
            .every(card => card.getBoundingClientRect().right <= left + 1);
      })).toBe(true);
    }
    await divider.press("Home");
    expect(await divider.getAttribute("aria-valuenow")).toBe("240");

    await red.click("#timelineActivity");
    await red.evaluate(`{
      window.RedlineTimeline.append('chat', 'P2', '較早的訊息');
      for (let i = 0; i < 199; i++) window.RedlineTimeline.append('activity', 'P2', String(i));
    }`);
    const unread = red.locator('#timelineChat [data-unread="chat"]');
    expect(await unread.textContent()).toBe("1");
    await red.evaluate("window.RedlineTimeline.append('activity', 'P2', '最後一筆')");
    expect(await unread.textContent()).toBe("");
    expect(await activity.count()).toBe(200);

    // A handoff can open a mandatory prompt, so finish the keyboard checks first.
    await act(game.pages, guest, () => endAction(guest));
    await settle(game);
    const handoff = activity.filter({ hasText: "結束回合" });
    await handoff.waitFor({ state: "attached" });
    expect(await handoff.innerText()).toContain("P2");
  }, 45_000);

  test("same-name players have distinct turn controls after handoff and reload", async () => {
    const game = await startGame(browser, server.url, 2, "sample_53", false, ["Sam", "Sam"]);
    const [host, guest] = game.pages;
    await settle(game);
    expect(await host.isEnabled("#advanceStepBtn")).toBe(false);
    expect(await guest.isEnabled("#advanceStepBtn")).toBe(true);
    for (const [i, sender] of game.pages.entries()) {
      await dismissAnnouncements(sender);
      await sender.click('[data-view="command"]');
      await sender.fill("#timelineInput", "你好");
      await sender.press("#timelineInput", "Enter");
      const row = host.locator('#timelineLog [data-kind="chat"] b').nth(i);
      expect(await row.textContent()).toContain(`Sam（第 ${i + 1} 席）`);
    }
    await act(game.pages, guest, () => endAction(guest));
    await settle(game);
    await host.reload();
    await host.waitForFunction(() => window.lastGameState?.game_phase === "main");
    expect((await view(host)).current_player_id).toBe(await seat(host));
    expect(await host.isEnabled("#advanceStepBtn")).toBe(true);
    expect(await guest.isEnabled("#advanceStepBtn")).toBe(false);
  }, 45_000);

  test("two players play, reload, hand off and finish all 20 rounds, then restart via the UI", async () => {
    const game = await startGame(browser, server.url, 2, "sample_53");
    const [red, guest] = game.pages;
    const firstRoom = await red.evaluate(() => window.RedlineSession.current().gameId);
    const id = await seat(guest);
    const initial = await settleByPointer(game);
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
    await settleByPointer(game);
    await dismissAnnouncements(guest);
    await screenshot(guest, "02-resumed");
    await act(game.pages, guest, () => endAction(guest));
    const handedOff = await settleByPointer(game);
    expect(handedOff.current_player).toBe("P1");
    await dismissAnnouncements(red);
    await red.locator('[data-view="command"]').click();
    const ability = red.locator("#turnActionButtons #redArmyAbilityBtn:has(+ #advanceStepBtn)");
    expect(await red.locator("#redArmyAbilityBtn").count()).toBe(1);
    expect(await ability.isVisible()).toBe(true);
    await screenshot(red, "03-red-turn");
    await act(game.pages, red, () => red.locator('#hand [data-card-mode="resource"]').first().click());
    await settleByPointer(game);
    await dismissAnnouncements(red);
    await act(game.pages, red, () => endAction(red));

    // Passive survival strategy: spend one card when available, then pass. Only the
    // owner of a pending choice can answer it, including during round settlement.
    for (let turn = 2; turn <= 20; turn++) {
      for (const actor of [guest, red]) {
        const state = await settleByPointer(game);
        const current = state.players.find((p) => p.name === state.current_player)!;
        expect(state.turn).toBe(turn);
        expect(current.id).toBe(await seat(actor));
        expect(state.turn_phase).toBe("action");
        await dismissAnnouncements(actor);
        if (current.hand.length) {
          if (!(await actor.locator("#commandView").isVisible())) await actor.locator('[data-view="command"]').click();
          await act(game.pages, actor, () => actor.locator('#hand [data-card-mode="resource"]').first().click());
          await settleByPointer(game);
          await dismissAnnouncements(actor);
        }
        await act(game.pages, actor, () => endAction(actor));
      }
    }
    await settleByPointer(game);
    for (const page of game.pages) {
      const final = await view(page);
      expect(final).toMatchObject({ game_phase: "finished", winner: "red_army", pending_choice: null });
      await page.locator("#victoryModal").waitFor();
      await dismissAnnouncements(page);
      expect(await page.locator("#victoryTitle").innerText()).toContain("P1 獲勝");
      const winner = page.locator("#victorySummary .winner-row");
      await winner.click();
      expect(await winner.locator(".victory-player-name").innerText()).toContain("P1");
      await page.locator("#victoryEndingArt").evaluate(async (image) => {
        if (!(image instanceof HTMLImageElement) || !image.src) throw new Error("Missing victory art");
        await image.decode();
      });
      await screenshot(page, page === red ? "04-victory" : "05-guest-victory");
      const actions = page.locator("#victoryModal .era-achievement-actions");
      const restart = actions.locator("#victoryMinimizeBtn + #victoryRestartBtn");
      expect(await actions.evaluate(el => getComputedStyle(el).display)).toBe("flex");
      expect(await restart.innerText()).toBe("重新開始");
      expect(await restart.getAttribute("href")).toBe("/new-game");
      expect(await restart.evaluate(el => getComputedStyle(el).textDecorationLine)).toBe("none");
      const review = actions.getByRole("button", { name: "檢視最終盤面" });
      if (page === red) await review.click();
      else await review.press("Enter");
      await page.locator("#victoryModal").waitFor({ state: "hidden" });
      await page.locator("#victoryBadge").waitFor();
      await dismissAnnouncements(page);
      await page.locator('[data-view="map"]').click();
      const frame = await strategicMap(page);
      await frame.waitForFunction(r => window.lastGameState?.revision === r, final.revision);
      expect(await frame.evaluate(() => window.lastGameState.map)).toEqual(final.map);
      expect(await page.locator("#advanceStepBtn").isVisible()).toBe(false);
      if (page === red) await screenshot(page, "06-final-board");
      await page.keyboard.press("y");
      await page.locator("#victoryArtViewerImage").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#victoryArtViewer").waitFor({ state: "hidden" });
      await page.locator("#victoryBadge").click();
      await page.locator("#victoryModal").waitFor();
      const [navigation] = await Promise.all([
        page.waitForResponse(`${server.url}/new-game`),
        page === red ? restart.click() : restart.press("Enter"),
      ]);
      expect(navigation.status()).toBe(303);
      await page.locator("#sfCreateHuman").waitFor();
      expect(await seat(page)).toBeFalsy();
      expect(await page.evaluate(() => window.RedlineSession.current().gameId)).toBeFalsy();
      const stale = page.locator("#hand .hand-card, #victoryModal:visible, #victoryBadge:visible, #choiceModal:visible");
      expect(await stale.count()).toBe(0);
    }

    const next = await startGameFromPages(game.pages, "sample_53");
    const nextRoom = await red.evaluate(() => window.RedlineSession.current().gameId);
    expect(nextRoom).not.toBe(firstRoom);
    await settleByPointer(next);
    for (const [player, page] of next.players) {
      expect(game.players.has(player)).toBe(false);
      expect(await page.evaluate(() => window.RedlineSession.current().gameId)).toBe(nextRoom);
      const state = await view(page);
      expect(state).toMatchObject({ turn: 1, current_player: "P2", winner: null, co_winners: [], pending_choice: null });
      const hand = state.players.find(p => p.id === player)!.hand;
      expect(hand).toHaveLength(5);
      const displayed = await page.locator("#hand .hand-card").evaluateAll(cards =>
        cards.map(card => card.getAttribute("data-card-name")),
      );
      expect(displayed).toEqual(hand);
      expect(await page.locator("#advanceStepBtn").isEnabled()).toBe(page === guest);
    }
    await dismissAnnouncements(guest);
    await act(next.pages, guest, () => endAction(guest));
    await settleByPointer(next);
    await dismissAnnouncements(red);
    const redId = await seat(red);
    for (const page of next.pages) {
      expect(await view(page)).toMatchObject({
        turn: 1, current_player: "P1", current_player_id: redId, winner: null, pending_choice: null,
      });
      expect(await page.locator("#advanceStepBtn").isEnabled()).toBe(page === red);
    }
    await screenshot(red, "07-restarted-handoff");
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

  async function pairedLobby(controllers: string[]) {
    const bridge = mockBridge(controllers);
    const page = await openPage(browser, server.url, bridge.connect);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) bridge.reset();
    });
    await page.locator("#sfCreateHuman").click();
    await page.locator('[data-sf-control="joycon"]').click();
    await page.waitForFunction(
      (count) => window.RedlineStartFlow.getState().listeners.filter((l) => l.owned).length === count,
      controllers.length,
    );
    for (const pad of controllers) {
      bridge.press(pad, "SL+SR");
      await page.waitForFunction((id) => window.RedlineStartFlow.getState().paired.includes(id), pad);
    }
    await page.waitForFunction((id) => window.RedlineController.getState().controller.owned === id, controllers[0]);
    await page.locator("#sfContinueBtn").click();
    await page.locator("#factionPicker").waitFor();
    const seats = await page.evaluate(() => window.RedlineHotSeat.getState().seats);
    expect(seats.map((s) => s.controller)).toEqual(controllers);
    return { page, bridge, seats };
  }

  test("a late pad claim cannot reopen the confirmed faction before the lobby refresh", async () => {
    const { page, seats, bridge } = await pairedLobby(pads);
    const resumeRoster = bridge.pauseNewConnections();
    await ready(page, 0);
    await page.waitForFunction(id => window.RedlineSession?.current().playerId === id, seats[1].player_id);
    await page.locator("#factionPicker").waitFor();
    await choose(page, "#factionList", "臺灣");
    await choose(page, "#factionVariantList", "綠線");
    await page.click('[data-base-town="臺北"]');

    // Let the real POST succeed, but keep the last pre-selection lobby visible to the pad.
    let release!: () => void;
    const refresh = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/lobby/*", async route => {
      await refresh;
      await route.continue();
    });
    try {
      await page.click("#confirmFactionBtn");
      await page.locator("#factionPicker").waitFor({ state: "hidden" });
      expect(await page.isDisabled("#toggleReadyBtn")).toBe(true);
      resumeRoster();
      await page.waitForFunction(id => window.RedlineController.getState().controller.owned === id, pads[1]);
      // The 1.5 s lobby poll spans multiple 400 ms handoff checks.
      await page.waitForRequest("**/lobby/*");
      expect(await page.isVisible("#factionPicker")).toBe(false);
    } finally {
      release();
    }
    await page.click("#toggleReadyBtn");
    await page.waitForFunction(id => window.RedlineSession?.current().playerId === id, seats[0].player_id);
    await page.locator("#startGameBtn:enabled").waitFor();
  }, 45_000);

  test("mock Bridge reserves Beijing for the fourth local seat and hands back to the host", async () => {
    const { page, seats } = await pairedLobby([...pads, "L24802-00000003", "R24803-00000004"]);
    for (const [index, player] of seats.entries()) {
      await page.waitForFunction(
        id => window.RedlineSession?.current().playerId === id &&
          window.RedlineHotSeat?.getState().controllerOwner.seat === id,
        player.player_id,
      );
      if (index === 0) await liberalBase(page);
      else await ready(page, index === 3 ? 0 : index);
    }
    await page.waitForFunction(id => window.RedlineSession?.current().playerId === id, seats[0].player_id);
    await page.click("#startGameBtn:enabled");
    await page.waitForFunction(() => window.lastGameState?.game_phase === "main");
    expect((await view(page)).players[3]).toMatchObject({ faction: "red_army", base: "北京" });
  }, 90_000);

  test("mock Bridge pairs two Joy-Cons and keeps the hand masked until the new seat confirms", async () => {
    const { page, bridge, seats } = await pairedLobby(pads);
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
    await act([page], page, () => endAction(page));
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
