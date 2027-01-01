import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { Card } from "../../packages/engine/models.ts";
import { pads } from "./bridge.ts";
import { dismissAnnouncements, view } from "./game.ts";
import { launchBrowser, recordScenario, screenshot, startServer } from "./local.ts";
import { focus, navigate, padIdle, received } from "./pad-browser.ts";
import { deal } from "./pad-deal.ts";

let server: Awaited<ReturnType<typeof startServer>>;
let browser: Browser;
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

const handCard = (i: number) => `#hand .hand-card[data-card-index="${i}"]`;
const revision = (page: Page, n: number) => page.waitForFunction(r => window.lastGameState.revision === r, n);

test("eight-card hand scrolls both ways and keeps the late duplicate through redraw, preview, X and Y", async () => {
  const hand = ["追隨者", "樂捐者", "宣傳家", "思想家", "歐洲奧援", "資助者", "追隨者", "樂捐者"];
  const { page, press, sends, me, errors } = await deal(browser, server.url, hand);
  async function check(index: number) {
    const card = page.locator(`${handCard(index)}.rl-pad-focus`);
    await card.waitFor();
    expect(await page.locator("#hand .rl-pad-focus").count()).toBe(1);
    expect(await card.getAttribute("data-card-name")).toBe(hand[index]);
    const pos = await card.evaluate(el => {
      const row = document.querySelector("#hand")!;
      const r = row.getBoundingClientRect(), c = el.getBoundingClientRect();
      return { inside: c.left >= r.left - 1 && c.right <= r.right + 1, scroll: row.scrollLeft };
    });
    expect(pos.inside).toBe(true);
    return pos.scroll;
  }
  async function moveTo(target: number) {
    const current = Number(await page.locator("#hand .rl-pad-focus").getAttribute("data-card-index"));
    for (let i = 0; i < Math.abs(target - current); i++) press(target > current ? "right" : "left");
    await page.locator(`${handCard(target)}.rl-pad-focus`).waitFor();
  }
  const scroll = [await check(0)];
  for (let i = 1; i < hand.length; i++) {
    press("right");
    scroll.push(await check(i));
  }
  expect(scroll[6]).toBeGreaterThan(scroll[5]);
  expect(scroll[7]).toBeGreaterThan(scroll[6]);
  press("right");
  expect(await check(7)).toBe(scroll[7]);
  for (let i = 6; i >= 0; i--) {
    press("left");
    await check(i);
  }
  expect(await check(0)).toBe(0);
  for (let i = 0; i < 6; i++) press("right");
  expect(await check(6)).toBe(scroll[6]);
  await page.evaluate("render(window.lastGameState)");
  await padIdle(page);
  expect(await check(6)).toBe(scroll[6]);
  press("A");
  await page.locator("#cardPreviewModal").waitFor();
  expect(await page.getAttribute("#cardPreviewModal", "aria-label")).toContain("追隨者");
  await page.evaluate("render(window.lastGameState)");
  press("B");
  await padIdle(page);
  expect(await check(6)).toBe(scroll[6]);
  expect(sends).toEqual([]);
  press("X");
  await revision(page, 1);
  expect((await view(page)).players[0].hand).toEqual([...hand.slice(0, 6), hand[7]]);
  await padIdle(page);
  await moveTo(5);
  await check(5);
  const money = me().resources.money;
  press("X");
  await revision(page, 2);
  expect(me().resources.money).toBe(money + 2);
  expect((await view(page)).players[0].hand).toEqual([...hand.slice(0, 5), hand[7]]);
  await padIdle(page);
  await moveTo(5);
  press("Y");
  await expect.poll(() => sends.length).toBe(3);
  expect(sends).toMatchObject([
    { action: "play_card", index: 6, mode: "resource" }, { action: "play_card", index: 5, mode: "resource" },
    { action: "play_card", index: 5, mode: "action" },
  ]);
  expect(errors).toEqual([]);
}, 30_000);

test("turn guidance highlights the only affordable card and keeps preview separate from selection", async () => {
  const { page, session, me, sends, errors } = await deal(browser, server.url, [], "taiwan_green");
  const game = session.game;
  game.current_player_index = 0;
  me().resources = { money: 0, propaganda: 3 };
  for (let i = 6; i < game.purchase_area.length; i++) game.purchase_area[i] = game._make_support_card("歐洲奧援");
  await page.reload();
  await page.locator("#eventRevealModal").waitFor();
  await dismissAnnouncements(page);
  await page.click("#timelineCollapse");
  expect(await page.innerText("#phaseActionMeta")).toContain("可買「宣傳家」（3 宣傳）。結束行動會清空剩餘資源");
  expect(await page.innerText("#hand")).toContain("回合結束時會補牌");
  expect(await page.innerText("#hudMainRow")).toContain("我的組織共 1");
  expect(await page.innerText("#victoryProgress")).toContain("只計牆內組織 0/14");

  const card = page.locator('#purchaseStatic [data-card-name="宣傳家"]');
  expect(await card.locator(".market-caption").innerText()).toContain("3宣傳");
  expect(await card.locator(".market-effect").innerText()).toContain("宣傳+2");
  await card.press("Enter");
  await page.locator("#cardPreviewModal").waitFor();
  await page.keyboard.press("Escape");
  expect(await page.innerText("#purchaseSelectionSummary")).toBe("");

  const green = page.locator('.purchase-card-item:has([data-card-name="宣傳家"]) button');
  const amber = page.locator('.purchase-card-item:has([data-card-name="思想家"]) button');
  expect(await green.innerText()).toContain("可購買");
  expect(await amber.innerText()).toContain("預選 · 差 2宣傳");
  const colors = await page.locator(".purchase-card-select-button:enabled")
    .evaluateAll(buttons => buttons.map(button => getComputedStyle(button).backgroundColor));
  const affordable = await green.evaluate(button => getComputedStyle(button).backgroundColor);
  const shortfall = await amber.evaluate(button => getComputedStyle(button).backgroundColor);
  expect(affordable).not.toBe(shortfall);
  expect(colors.filter(color => color === affordable)).toHaveLength(1);
  expect(colors.filter(color => color === shortfall)).toHaveLength(8);
  await amber.click();
  expect(await page.isDisabled("#openPurchaseConfirmBtn")).toBe(true);
  expect(await page.innerText("#purchaseSelectionSummary")).toContain("還差 2宣傳");
  await amber.click();
  await green.click();
  expect(await green.innerText()).toContain("✓ 已選");
  expect(colors).not.toContain(await green.evaluate(button => getComputedStyle(button).backgroundColor));
  expect(await page.isEnabled("#openPurchaseConfirmBtn")).toBe(true);
  expect(sends).toEqual([]);

  game.static_purchase_supply.宣傳家 = 0;
  game.purchase_area.pop();
  await page.reload();
  await page.locator("#eventRevealModal").waitFor();
  await dismissAnnouncements(page);
  expect(await green.innerText()).toContain("已售完");
  expect(await green.isDisabled()).toBe(true);
  expect(await page.innerText("#phaseActionMeta")).toContain("目前沒有可買的牌");
  const remaining = page.locator("#purchaseRandom .purchase-card-item");
  expect(await remaining.count()).toBe(4);
  const width = (element: HTMLElement) => element.getBoundingClientRect().width;
  expect(await remaining.first().evaluate(width)).toBeCloseTo(await card.evaluate(width), 0);
  expect(errors).toEqual([]);
}, 30_000);

test("turn guidance keeps keyboard focus in card previews until Escape", async () => {
  const { page, sends, errors } = await deal(browser, server.url, ["追隨者"]);
  const preview = page.locator("#cardPreviewModal");
  for (const name of ["內鬥", "宣傳家"]) {
    const card = page.locator(`#purchaseStatic [data-card-name="${name}"]`);
    await card.press("Enter");
    await preview.waitFor();
    for (const key of ["Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await page.keyboard.press("Enter");
      expect(await preview.evaluate(el => el.contains(document.activeElement))).toBe(true);
      expect(await page.innerText("#purchaseSelectionSummary")).toBe("");
      expect(sends).toEqual([]);
    }
    await page.keyboard.press("Escape");
    expect(await preview.isVisible()).toBe(false);
    expect(await card.evaluate(el => el === document.activeElement)).toBe(true);
  }
  expect(errors).toEqual([]);
}, 30_000);

test("turn guidance does not promise resources from a hand of only 內鬥", async () => {
  const { page, me, session } = await deal(browser, server.url, ["內鬥"]);
  me().resources = { money: 0, propaganda: 1 };
  const game = session.game;
  for (let i = 6; i < game.purchase_area.length; i++) game.purchase_area[i] = game._make_support_card("歐洲奧援");
  await page.reload();
  await page.locator("#eventRevealModal").waitFor();
  await dismissAnnouncements(page);
  const hint = await page.innerText("#phaseActionMeta");
  expect(hint).not.toContain("出牌補足資源");
  expect(hint).toContain("目前沒有可買的牌。結束行動會清空剩餘資源");
}, 30_000);

test("turn guidance tracks a mixed purchase, cancellation and a safe handoff", async () => {
  const { page, sends, me, errors } = await deal(browser, server.url, ["樂捐者", "追隨者"]);
  const resource = page.locator(`${handCard(0)} [data-card-mode="resource"]`);
  expect(await resource.innerText()).toBe("資金+1");
  expect(await page.innerText(`${handCard(0)} [data-card-mode="action"]`)).toContain("無效果");
  const select = (name: string) => page.locator(`.purchase-card-item:has([data-card-name="${name}"]) button`);
  for (const name of ["分神", "內鬥"]) {
    expect(await select(name).isDisabled()).toBe(true);
    expect(await select(name).innerText()).toContain("效果限定");
    expect(await select(name).evaluate(el => el.classList.contains("purchase-blocked"))).toBe(true);
  }
  await select("資本家").click();
  await select("資助者").click();
  expect(await page.innerText("#purchaseSelectionSummary")).toContain("還差 1資金");
  expect(await page.innerText("#phaseActionMeta")).toContain("還差 1資金");
  expect(await page.isDisabled("#openPurchaseConfirmBtn")).toBe(true);
  await page.click("#advanceStepBtn");
  expect(await page.innerText("#lrConfirmInfo")).toContain("資本家、資助者");
  expect(await page.innerText("#lrConfirmInfo")).toContain("資金 4");
  await page.click("#lrConfirmCancelBtn");
  expect(sends).toHaveLength(0);
  await resource.click();
  await revision(page, 1);
  expect(await page.innerText("#phaseActionMeta")).toContain("資源足夠");
  await page.click("#openPurchaseConfirmBtn");
  expect(await page.innerText("#purchaseConfirmModal")).toContain("棄牌堆");
  expect(await page.innerText("#purchaseConfirmModal")).toContain("置頂");
  await page.click("#purchaseConfirmModal .modal-cancel-btn");
  expect(await page.isVisible("#purchaseReceipt")).toBe(false);
  await page.click("#openPurchaseConfirmBtn");
  await page.click("#confirmPurchaseBtn");
  await revision(page, 2);
  const summary = await page.innerText("#purchaseSelectionSummary");
  expect(summary).toContain("資本家、資助者");
  expect(summary).toContain("5 資金 ＋ 3 宣傳 → 棄牌堆");
  expect(me().resources).toEqual({ money: 0, propaganda: 0 });
  expect(me().deck.discard_pile.map(c => c.name)).toEqual(["樂捐者", "資本家", "資助者"]);
  await page.click("#purchaseReceipt");
  expect(await page.innerText("#unavailableActionMessage")).toContain("資本家、資助者");
  await page.click("#closeUnavailableActionModalIcon");
  await page.reload();
  await revision(page, 2);
  await dismissAnnouncements(page);
  expect(await page.innerText("#phaseActionMeta")).toContain("可繼續出牌");
  await page.click("#advanceStepBtn");
  expect(await page.isVisible("#lrConfirmModal")).toBe(false);
  await revision(page, 3);
  expect(errors).toEqual([]);
}, 30_000);

test.each(["pointer", "Joy-Con"])("purchase receipt yields to a timed counter-reaction (%s)", async input => {
  const { page, press, session, errors } = await deal(browser, server.url, ["領導", "爆料黑幕"]);
  session.game.players[1].hand = [new Card("情報網", "spy")];
  const opponent = session.connect("enemyA", () => {})!;
  await page.click('[data-purchase-index="0"]');
  await page.click("#openPurchaseConfirmBtn");
  await page.click("#confirmPurchaseBtn");
  await revision(page, 1);
  const receipt = page.locator("#purchaseReceipt");
  const modal = page.locator("#unavailableActionModal");
  if (input === "Joy-Con") {
    // Another tab can play for this seat while the receipt is open.
    await receipt.click();
    await modal.waitFor();
    session.connect("viewer", () => {})!.message({ action: "play_card", index: 0, mode: "action" });
  } else {
    await page.click(`${handCard(0)} [data-card-mode="action"]`);
  }
  await revision(page, 2);
  const choice = session.game.pending_choice!;
  expect(choice).toMatchObject({ type: "reaction_choice", player_id: "enemyA" });
  expect(await receipt.isDisabled()).toBe(true);
  if (input === "pointer") await page.evaluate("showPurchaseReceipts()");
  expect(await modal.isVisible()).toBe(false);
  opponent.message({ action: "resolve_choice", choice_id: choice.choice_id, index: 1 });
  await revision(page, 3);
  expect((await view(page)).pending_choice).toMatchObject({ type: "reaction_choice", player_id: "viewer" });
  expect(await modal.isVisible()).toBe(false);
  expect(await receipt.isDisabled()).toBe(true);
  if (input === "Joy-Con") {
    await focus(page, ".reaction-choice-yes");
    await padIdle(page);
    press("A");
  } else {
    await page.click(".reaction-choice-yes");
  }
  await revision(page, 4);
  expect((await view(page)).pending_choice).toBeNull();
  await receipt.click();
  expect(await modal.innerText()).toContain("宣傳家");
  expect(errors).toEqual([]);
}, 20_000);

test.each([false, true])("cancelled first play preserves the end warning and later committed plays (reload=%s)", async reload => {
  const { page, me, errors } = await deal(browser, server.url, ["情報網", "樂捐者"], "liberals");
  me().resources = { money: 0, propaganda: 0 };
  async function cancelIntel(next: number) {
    await page.click(`${handCard(0)} [data-card-mode="action"]`);
    await page.locator("#choiceModalCards button").first().click();
    await page.locator(".multi-target-choice").first().waitFor();
    if (reload && next === 3) {
      await page.reload();
      await page.locator(".multi-target-choice").first().waitFor();
      await dismissAnnouncements(page);
    }
    await page.click("#closeChoiceModal");
    await revision(page, next);
    expect(me().hand[0].name).toBe("情報網");
    await page.click("#advanceStepBtn");
  }
  await cancelIntel(3);
  expect(await page.innerText("#lrConfirmInfo")).toContain("還有 2 張手牌");
  await page.click("#lrConfirmCancelBtn");
  await page.click(`${handCard(1)} [data-card-mode="action"]`);
  await revision(page, 4);
  await cancelIntel(7);
  expect(await page.isVisible("#lrConfirmModal")).toBe(false);
  await revision(page, 8);
  expect(errors).toEqual([]);
}, 30_000);

test("drawing an identical replacement still counts as playing a card", async () => {
  const { page, me } = await deal(browser, server.url, ["領導"]);
  me().deck.draw_pile = [new Card("領導", "action")];
  me().resources = { money: 0, propaganda: 0 };
  await page.click(`${handCard(0)} [data-card-mode="action"]`);
  await revision(page, 1);
  expect(me().hand.map(card => card.name)).toEqual(["領導"]);
  expect(await page.innerText("#phaseActionMeta")).toContain("可繼續出牌");
  await page.click("#advanceStepBtn");
  expect(await page.isVisible("#lrConfirmModal")).toBe(false);
  await revision(page, 2);
}, 20_000);

test("faction-blocked cards stay red when funded and movement needs a legal origin", async () => {
  const { page, session, me, errors } = await deal(browser, server.url, ["交通經驗丙"]);
  const game = session.game;
  game.purchase_area[6] = game._make_support_card("東洋奧援");
  me().resources = { money: 20, propaganda: 20 };
  await page.click(`${handCard(0)} [data-card-mode="action"]`);
  await revision(page, 1);
  expect(me().moves_left).toBeGreaterThan(0);
  expect((await view(page)).map.legal_organization_moves).toEqual({});
  expect(await page.innerText("#phaseActionMeta")).not.toContain("遷移");
  const blocked = page.locator('[data-purchase-index="6"].purchase-blocked');
  expect(await blocked.isDisabled()).toBe(true);
  expect(await blocked.innerText()).toContain("印度研究分析室");
  expect(await page.isDisabled("#openPurchaseConfirmBtn")).toBe(true);
  await page.click("#advanceStepBtn");
  expect(await page.innerText("#lrConfirmInfo")).toContain("移動 2");
  expect(errors).toEqual([]);
}, 30_000);

test("rejected payment does not create a receipt or move a card", async () => {
  const { page, me, errors } = await deal(browser, server.url, ["追隨者"]);
  await page.click('.purchase-card-item:has([data-card-name="宣傳家"]) button');
  await page.click("#openPurchaseConfirmBtn");
  // The browser still has the original balance; the authoritative seat can no longer afford the card.
  me().resources = { money: 0, propaganda: 0 };
  await page.click("#confirmPurchaseBtn");
  await page.waitForFunction(() => !!window.lastGameState.error);
  expect(await page.isVisible("#purchaseReceipt")).toBe(false);
  expect(await page.innerText("#purchaseSelectionSummary")).not.toContain("已購買");
  expect(me().deck.discard_pile).toEqual([]);
  expect(errors).toEqual([]);
}, 30_000);

test("purchase focus keeps the hint above play, B selects, Y previews the purchase and R changes sections", async () => {
  const { page, press, sends, errors } = await deal(browser, server.url, ["宣傳家"]);
  expect(await page.locator("#gameTabs > .game-tab").allTextContents())
    .toEqual(["指揮中心", "戰略地圖", "戰況紀錄", "我的陣營", "事件卡"]);
  expect(await page.getAttribute("#gameMenuBtn", "aria-controls")).toBe("gameMenuModal");
  expect(await page.locator("#joyconHelpBtn").count()).toBe(0);
  expect(await page.isVisible("#padToggleBtn")).toBe(false);
  expect(await page.isVisible("#padPanel")).toBe(false);
  expect(await page.textContent("#purchaseSelectionSummary")).toBe("");
  for (let i = 0; i < 4 && !await page.isVisible("#purchaseRandom .rl-pad-focus"); i++) {
    press("up");
    await padIdle(page);
  }
  await page.locator("#purchaseRandom .rl-pad-focus").waitFor();
  const hint = page.locator("#padHint");
  expect(await hint.innerText()).toContain("R/SR");
  expect(await hint.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= document.querySelector("#gameTabs .game-tab")!.getBoundingClientRect().bottom - 1 &&
      Math.abs((r.left + r.right - window.innerWidth) / 2) < 3;
  })).toBe(true);
  press("B");
  await page.locator("#purchaseSelectionSummary", { hasText: "已選 1 張" }).waitFor();
  await padIdle(page);
  press("Y");
  const confirm = page.locator("#purchaseConfirmModal");
  await confirm.waitFor();
  press("B");
  await confirm.waitFor({ state: "hidden" });
  for (const section of ["map", "log", "myFaction"]) {
    press("R");
    await page.locator(`.game-tab.active[data-view="${section}"]`).waitFor();
  }
  expect(sends).toEqual([]);
  expect(errors).toEqual([]);
}, 30_000);

test("support action hints match the printed tier-II regions on both variants", async () => {
  const { page, session, me } = await deal(browser, server.url, ["英美奧援", "英美奧援"]);
  me().hand[1] = session.game._make_support_card("英美奧援", 1);
  await page.reload();
  const regions = ["歐洲/天方", "東洋/臺灣"];
  for (const [i, pair] of regions.entries()) {
    const title = await page.getAttribute(`${handCard(i)} [data-card-mode="action"]`, "title");
    expect(title).toContain(`II級（${pair}其一主導）`);
    expect(title).not.toContain(regions[1 - i]);
  }
}, 20_000);

test("ordinary aid X requires explicit confirmation; B, disabled controls and modal shortcuts never discard", async () => {
  const { page, press, sends, me, errors } = await deal(browser, server.url, ["歐洲奧援", "資助者"]);
  const button = page.locator(`${handCard(0)} [data-card-mode="resource"]`);
  expect(await button.innerText()).toBe("棄置");
  expect(await page.innerText("#padHint")).toMatch(/X.*棄置/);
  expect(await page.innerText("#padHint")).not.toMatch(/B.*棄置|X 資源/);
  const aid = me().hand[0];
  const resources = { ...me().resources };
  await received(page, press("B"));
  expect(await page.isVisible("#lrConfirmModal")).toBe(false);
  for (const attr of ["disabled", "style"]) {
    await button.evaluate((el, k) => el.setAttribute(k, k === "style" ? "display: none" : ""), attr);
    await received(page, press("X"));
    await padIdle(page);
    expect(await page.isVisible("#lrConfirmModal")).toBe(false);
    await button.evaluate((el, k) => el.removeAttribute(k), attr);
  }
  for (const cancel of ["B", "A"] as const) {
    await padIdle(page);
    press("X");
    await focus(page, "#lrConfirmCancelBtn");
    expect(await page.innerText("#lrConfirmTitle")).toBe("確認：棄置 歐洲奧援");
    press("X");
    await received(page, press("R"));
    await padIdle(page);
    expect(await page.isVisible("#lrConfirmModal")).toBe(true);
    expect(await page.getAttribute(".game-tab.active", "data-view")).toBe("command");
    press(cancel);
    await page.locator("#lrConfirmModal").waitFor({ state: "hidden" });
    await page.locator(`${handCard(0)}.rl-pad-focus`).waitFor();
    expect(sends).toEqual([]);
  }
  await padIdle(page);
  press("X");
  await focus(page, "#lrConfirmCancelBtn");
  press("right");
  await focus(page, "#lrConfirmOkBtn");
  await padIdle(page);
  expect(sends).toEqual([]);
  expect(me().deck.discard_pile).toEqual([]);
  expect(me().resources).toEqual(resources);
  press("A");
  await revision(page, 1);
  expect(sends).toMatchObject([{ action: "play_card", mode: "resource", index: 0 }]);
  expect((await view(page)).players[0].hand).toEqual(["資助者"]);
  expect(me().resources).toEqual(resources);
  expect(me().deck.discard_pile).toMatchObject([
    { cardInstanceId: aid.cardInstanceId, name: "歐洲奧援", card_type: "support" },
  ]);
  expect(errors).toEqual([]);
}, 30_000);

test("Red Army aid X takes the resource path, never the discard confirmation", async () => {
  const { page, press, sends, me, errors } = await deal(browser, server.url, ["紅軍奧援", "資助者"]);
  const aid = me().hand[0];
  const { money, propaganda } = me().resources;
  expect(await page.innerText(`${handCard(0)} [data-card-mode="resource"]`)).toBe("資金+1 宣傳+1");
  const hint = await page.innerText("#padHint");
  expect(hint).toContain("X 資源");
  expect(hint).not.toContain("棄置");
  press("X");
  await revision(page, 1);
  expect(sends).toMatchObject([{ action: "play_card", mode: "resource", index: 0 }]);
  expect(await page.isVisible("#lrConfirmModal")).toBe(false);
  expect((await view(page)).players[0].hand).toEqual(["資助者"]);
  expect(me().resources).toEqual({ money: money + 1, propaganda: propaganda + 1 });
  expect(me().deck.discard_pile).toMatchObject([
    { cardInstanceId: aid.cardInstanceId, name: "紅軍奧援", card_type: "support" },
  ]);
  expect(errors).toEqual([]);
}, 20_000);

test("情報網 rejects foreign or held A, rolls back with B, then affects only confirmed recipients", async () => {
  const { page, press, pad, bridge, session, sends, errors } = await deal(browser, server.url, ["情報網"], "liberals");
  const discards = () => session.game.players.map(p => p.deck.discard_pile.map(c => c.name));
  const selected = () => page.locator('.multi-target-choice[aria-pressed="true"]').allTextContents();
  const target = (id: string) => `.multi-target-choice[data-target-player-id="enemy${id}"]`;
  const confirm = page.locator("#choiceMultiTargetConfirm");
  for (const cancel of [true, false]) {
    await page.locator(`${handCard(0)}.rl-pad-focus`).waitFor();
    await padIdle(page);
    press("Y");
    await page.locator("#choiceModalCards .rl-pad-focus").waitFor();
    expect(await page.innerText("#choiceModalCards .rl-pad-focus")).toContain("至多3位玩家");
    bridge.hold(pad, "A");
    await focus(page, target("A"));
    await padIdle(page);
    expect(await selected()).toEqual([]);
    await received(page, bridge.hold(pad));
    const choice = (await view(page)).pending_choice;
    expect(choice?.choice_key).toBe("intel_network_internal_conflict_targets");
    expect(await confirm.isDisabled()).toBe(true);
    const sent = sends.length;
    await received(page, bridge.foreign(pad, pads[1], "A", "right", "A", "B"));
    expect(sends).toHaveLength(sent);
    await focus(page, target("A"));
    expect(await selected()).toEqual([]);
    expect((await view(page)).pending_choice).toEqual(choice);
    press("A");
    await page.locator(`${target("A")}[aria-pressed=true]`).waitFor();
    if (cancel) {
      press("B");
      await revision(page, 3);
      expect((await view(page)).players[0].hand).toEqual(["情報網"]);
      expect(discards()).toEqual([[], [], [], []]);
      expect(sends.at(-1)?.action).toBe("cancel_choice");
    }
  }
  press("right");
  await focus(page, target("B"));
  press("right");
  await focus(page, target("C"));
  press("A");
  press("left");
  await focus(page, target("B"));
  press("A");
  press("A");
  await expect.poll(selected).toEqual(["enemyA", "enemyC"]);
  press("down");
  await focus(page, "#choiceMultiTargetConfirm");
  expect(await confirm.innerText()).toBe("確認選擇（2／3）");
  expect(discards()).toEqual([["情報網"], [], [], []]);
  await screenshot(page, "pad-intel-recipients");
  press("A");
  await revision(page, 6);
  expect((await view(page)).pending_choice).toBeNull();
  expect(discards()).toEqual([["情報網"], ["內鬥"], [], ["內鬥"]]);
  expect(errors).toEqual([]);
}, 30_000);

test.each([
  ["領導", "爆料黑幕", false], ["領導", "產業滲透", true], ["領導", "情報網", true],
  ["統戰部", "爆料黑幕", true], ["統戰部", "產業滲透", false], ["統戰部", "情報網", false],
] as const)("%s vs %s: reaction displaces the event; cancel=%s", async (action, card, cancel) => {
  const { page, press, pad, bridge, session, sends, me, errors } = await deal(browser, server.url, [card],
    action === "領導" ? "red_army" : "taiwan_green");
  const reveal = page.locator("#eventRevealModal");
  expect(await reveal.getAttribute("aria-label")).toContain("歲月靜好");
  const actor = session.connect("enemyA", () => {})!;
  actor.message(action === "領導" ? { action: "play_card", index: 0, mode: "action" } : { action: "faction_action", name: action });
  await revision(page, 1);
  expect((await view(page)).pending_choice).toMatchObject({ type: "reaction_choice", cards: [{ name: card }] });
  await reveal.waitFor({ state: "hidden" });
  await page.evaluate("render(window.lastGameState)");
  expect(await page.innerText("#choiceModalTitle")).toContain(card);
  expect(await page.locator(".reaction-choice-actions button").allInnerTexts()).toEqual(["是", "否"]);
  press("B");
  await focus(page, ".reaction-choice-yes");
  await padIdle(page);
  await received(page, bridge.foreign(pad, pads[1], "A"));
  expect(sends).toEqual([]);
  await focus(page, ".reaction-choice-yes");
  press("B");
  press("right");
  await focus(page, ".reaction-choice-no");
  if (cancel) {
    press("left");
    await focus(page, ".reaction-choice-yes");
  }
  expect(sends).toEqual([]);
  expect(await reveal.isVisible()).toBe(false);
  press("A");
  await revision(page, 2);
  expect((await view(page)).pending_choice).toBeNull();
  expect(me().hand.some(c => c.name === card)).toBe(!cancel);
  expect(sends).toMatchObject([{ action: "resolve_choice", index: Number(cancel) }]);
  await page.evaluate("render(window.lastGameState)");
  expect(await reveal.isVisible()).toBe(false);
  expect(errors).toEqual([]);
}, 20_000);

type Fixture = Awaited<ReturnType<typeof deal>>;

function mapFrame(page: Page) {
  return page.frames().find(f => f.url().includes("/static/leaflet_game_map.html"))!;
}

async function slTown(table: Fixture, ruler: string, town: string, target: boolean) {
  const { page, pad, press } = table;
  await padIdle(page);
  press("SL");
  await page.locator("#lrFocusMenu .rl-pad-focus").waitFor();
  expect(await page.innerText("#lrFocusMenuTitle")).toContain("289 座");
  await navigate(table, pad, page.locator(`#lrFocusOpt-ruler-${ruler}`));
  await padIdle(page);
  press("A");
  const button = page.locator(`#lrFocusTown-${town}`);
  await navigate(table, pad, button);
  expect(await button.getAttribute("data-target")).toBe(target ? "true" : null);
  await padIdle(page);
  press("A");
  await page.locator("#lrFocusMenu").waitFor({ state: "hidden" });
  await page.waitForFunction(`RedlineController.getState().shortcuts.lastMapAck?.outcome === 'success'`);
  await padIdle(page);
  expect(await page.evaluate("RedlineController.getState()")).toMatchObject({
    scope: "map", focusKind: target ? "map" : "browse", focusTown: town,
    map: { selected: null }, shortcuts: { lastMapAck: { cmd: "focusTown" } },
  });
}

async function camera(page: Page, town: string, zoom: number) {
  const frame = mapFrame(page);
  await frame.waitForFunction(`map.getZoom() === ${zoom}`);
  const detail = frame.locator(".leaflet-popup-content");
  // Leaflet fades the previous popup out while the zoomed one opens.
  await expect.poll(() => detail.count()).toBe(1);
  expect(await detail.innerText()).toContain(town);
  expect(await frame.evaluate(`(() => {
    const p = map.latLngToContainerPoint(townDisplayLatLng(byName.get(${JSON.stringify(town)})));
    const size = map.getSize();
    return Math.abs(p.x - size.x / 2) <= 1 && Math.abs(p.y - size.y / 2) <= 1;
  })()`)).toBe(true);
}

test("SL from command mounts the map; B and A reopen a read-only town at zoom 9 and 10", async () => {
  const table = await deal(browser, server.url, ["宣傳家"]);
  const { page, sends, press, errors } = table;
  expect(mapFrame(page)).toBeUndefined();
  for (const town of ["屏東", "宜蘭"]) {
    await slTown(table, "臺灣", town, false);
    for (const zoom of [9, 10]) {
      if (zoom === 10) press("ZR");
      await camera(page, town, zoom);
      await padIdle(page);
      press("B");
      await expect.poll(() => mapFrame(page).locator(".leaflet-popup-content").count()).toBe(0);
      await padIdle(page);
      expect(await page.innerText("#padHint")).toContain("A 城鎮說明");
      press("A");
      await camera(page, town, zoom);
      expect(await mapFrame(page).evaluate("window.__redlineControllerAdapter.snapshot()"))
        .toMatchObject({ selected: null, detail: town });
    }
  }
  expect(sends).toEqual([]);
  expect(errors).toEqual([]);
}, 45_000);

test("思想家: SL only browses an occupied town; ZR preserves the distant build target and A/B never build", async () => {
  const table = await deal(browser, server.url, ["思想家"], "uyghur_istanbul");
  const { page, press, sends, me, errors } = table;
  press("Y");
  await page.waitForFunction("RedlineController.getState().map?.scope === 'choice'");
  const choice = (await view(page)).pending_choice!;
  expect(choice.choice_key).toBe("card_build_organization");
  const towns = (choice.towns as { town: string }[]).map(t => t.town);
  expect(towns).toEqual(expect.arrayContaining(["利雅德", "溫哥華"]));
  expect(towns).not.toContain("伊斯坦堡");
  const sig = await page.evaluate("RedlineController.getState().map.sig");
  await slTown(table, "天方", "伊斯坦堡", false);
  press("Y");
  press("A");
  await padIdle(page);
  expect(await page.evaluate("RedlineController.getState().map.selected")).toBeNull();
  await slTown(table, "天方", "利雅德", true);
  const distance = async () => Math.abs(await mapFrame(page).evaluate<number>(
    "window.__redlineControllerAdapter.snapshot().targets.find(t => t.town === '溫哥華').x"));
  await camera(page, "利雅德", 9);
  expect(await distance()).toBeLessThan(100_000);
  press("ZR");
  await camera(page, "利雅德", 10);
  expect(await distance()).toBeGreaterThan(100_000);
  await padIdle(page);
  expect(await page.evaluate("RedlineController.getState().map")).toMatchObject({ sig, selected: null, focusTown: "利雅德" });
  expect(await page.innerText("#padHint")).toContain("Y 建立組織 利雅德");
  press("A");
  await page.waitForFunction("RedlineController.getState().map.selected === '利雅德'");
  press("B");
  await expect.poll(() => mapFrame(page).locator(".leaflet-popup-content").count()).toBe(0);
  expect(await page.evaluate("RedlineController.getState().map.selected")).toBe("利雅德");
  press("B");
  await page.waitForFunction("RedlineController.getState().map.selected === null");
  expect((await view(page)).pending_choice?.choice_id).toBe(choice.choice_id);
  expect(sends).toHaveLength(1);
  await slTown(table, "天方", "利雅德", true);
  press("A");
  await page.waitForFunction("RedlineController.getState().map.selected === '利雅德'");
  await padIdle(page);
  press("Y");
  await revision(page, 2);
  expect(me().organizations.利雅德).toBe(1);
  expect(me().moves_left).toBe(3);
  expect((await view(page)).pending_choice).toBeNull();
  await page.waitForFunction("RedlineController.getState().map.scope === 'move'");
  expect(errors).toEqual([]);
}, 45_000);

test.each([1, 2])("宣傳家 × %i: Y builds at the focused town, then moves one organization", async count => {
  const { page, press, me, sends, errors } = await deal(browser, server.url, Array(count).fill("宣傳家"));
  press("Y");
  const focused = "RedlineController.getState().map?.scope === 'choice' && RedlineController.getState().focusKind === 'map'";
  await page.waitForFunction(focused);
  const choice = (await view(page)).pending_choice!;
  expect(choice.choice_key).toBe("card_build_organization");
  if (count === 2) {
    expect(choice).toMatchObject({ queueable_card_names: ["宣傳家"] });
    await page.locator('.game-tab[data-view="command"]').click();
    await padIdle(page);
    press("ZR");
    expect(await page.getAttribute(".game-tab.active", "data-view")).toBe("command");
    press("right");
    await page.waitForFunction(focused);
    expect((await view(page)).pending_choice?.choice_id).toBe(choice.choice_id);
  }
  await padIdle(page);
  const town = await page.evaluate<string>("RedlineController.getState().focusTown");
  expect(choice.towns).toContainEqual(expect.objectContaining({ town }));
  expect(sends).toHaveLength(1);
  press("Y");
  await revision(page, 2);
  expect(me().organizations[town]).toBe(1);
  expect(me().hand.filter(c => c.name === "宣傳家")).toHaveLength(count - 1);
  expect(me().moves_left).toBe(1);
  await page.waitForFunction("RedlineController.getState().map.scope === 'move'");
  const before = { ...me().organizations };
  const directions = ["right", "down", "left", "up"] as const;
  for (let step = 0; step < 16; step++) {
    await padIdle(page);
    const hint = await page.innerText("#padHint");
    const move = /Y 移動 (\S+)→(\S+)/.exec(hint);
    if (move) {
      const [, from, to] = move;
      press("Y");
      await revision(page, 3);
      expect(me().moves_left).toBe(0);
      expect(me().organizations[from] ?? 0).toBe(before[from] - 1);
      expect(me().organizations[to]).toBe((before[to] ?? 0) + 1);
      expect(errors).toEqual([]);
      return;
    }
    if (hint.includes("A 選取") && step % 4 === 3) press("A");
    press(directions[step % 4]);
  }
  throw new Error(`No move target: ${await page.innerText("#padHint")}`);
}, 45_000);
