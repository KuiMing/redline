import type { Browser, Page } from "playwright";
import { expect } from "vitest";
import { openPage, recordAction } from "./local.ts";
import type { ChoiceView, PlayerView as View } from "../../packages/protocol/state.ts";

const factions = [
  { label: "紅軍", base: "北京" },
  { label: "臺灣", base: "臺北", variant: "綠線" },
  { label: "滿洲", base: "東京" },
  { label: "蒙古", base: "烏蘭巴托" },
];

declare global {
  interface Window {
    lastGameState: View;
    RedlineSession: { current(): { playerId: string; gameId: string; resumeToken: string } };
    RedlineStartFlow: { getState(): { paired: string[]; listeners: { owned: string | null }[] } };
    RedlineController: {
      getState(): { controller: { owned: string | null } };
      focusElement(el: Element): boolean;
    };
    RedlineHotSeat: {
      getState(): {
        seats: { player_id: string; controller: string }[];
        controllerOwner: { seat: string | null };
        handoffSeat: string | null;
        view: string;
      };
    };
    sendAction(action: string, payload: Record<string, unknown>): void;
  }
}

export function view(page: Page) {
  return page.evaluate(() => window.lastGameState);
}

export function seat(page: Page) {
  return page.evaluate(() => window.RedlineSession.current().playerId);
}

export async function strategicMap(page: Page) {
  await page.frameLocator("#strategicMapFrame").locator("#map.leaflet-container").waitFor();
  return page.frame({ url: /\/static\/leaflet_game_map\.html/ })!;
}

export async function ready(page: Page, index: number) {
  const faction = factions[index];
  await page.locator("#factionList").getByRole("button", { name: faction.label, exact: true }).click();
  if (faction.variant) {
    await page
      .locator("#factionVariantList")
      .getByRole("button", { name: faction.variant, exact: true })
      .click();
  }
  await page.locator(`#factionBaseList [data-base-town="${faction.base}"]`).click();
  await page.locator("#confirmFactionBtn").click();
  await page.locator("#toggleReadyBtn").click();
}

export function startGame(browser: Browser, url: string, count: number, market: string, ai = false, names: string[] = []) {
  return enterGame(() => openPage(browser, url), count, market, ai, names);
}

export function startGameFromPages(pages: Page[], market: string) {
  return enterGame(i => pages[i], pages.length, market, false, []);
}

async function enterGame(pageAt: (i: number) => Page | Promise<Page>, count: number, market: string, ai: boolean, names: string[]) {
  const host = await pageAt(0);
  await host.locator(ai ? "#sfCreateAi" : "#sfCreateHuman").click();
  await host.locator(`[data-sf-market="${market}"]`).click();
  await host.locator('[data-sf-control="computer"]').click();
  await host.locator("#sfContinueBtn").click();
  await host.locator("#playerName").fill(names[0] ?? "P1");
  await host.locator("#createRoomBtn").click();
  await host.locator("#factionPicker").waitFor();
  const code = await host.locator("#roomId").inputValue();
  await ready(host, ai ? 1 : 0);

  const pages = [host];
  for (let i = 1; i < count; i++) {
    const guest = await pageAt(i);
    await guest.locator("#sfRoomCode").fill(code);
    await guest.locator("#sfJoinBtn").click();
    await guest.locator("#playerName").fill(names[i] ?? `P${i + 1}`);
    await guest.locator("#joinRoomBtn").click();
    await ready(guest, i);
    pages.push(guest);
  }
  await host.locator("#startGameBtn").click();
  await Promise.all(
    pages.map((page) => page.locator("#hand .hand-card").first().waitFor({ state: "attached" })),
  );
  const ids = await Promise.all(pages.map(seat));
  expect(new Set(ids).size).toBe(count);
  const players = new Map(ids.map((id, i) => [id, pages[i]]));
  for (const [id, page] of players) {
    const state = await view(page);
    expect(state.game_phase).toBe("main");
    expect(state.market_mode).toBe(market);
    expect(state.ai_red_army.enabled).toBe(ai);
    expect(state.players).toHaveLength(count + Number(ai));
    checkHands(state, id);
  }
  return { host, pages, players };
}

export function checkHands(state: View, id: string) {
  const me = state.players.find((p) => p.id === id)!;
  expect(me.hand.length).toBeGreaterThan(0);
  expect(me.hand).not.toContain("未知手牌");
  for (const other of state.players.filter((p) => p.id !== id)) {
    expect(other.hand).toEqual(Array(other.hand.length).fill("未知手牌"));
    expect(other.hand_variants).toEqual(Array(other.hand.length).fill(null));
    expect(other.hand_action_legality).toEqual(Array(other.hand.length).fill(null));
  }
}

// Wait for a committed change in every seat. Rejected actions only notify the actor.
export async function act(pages: Page[], actor: Page, action: () => Promise<unknown>) {
  const before = await actor.evaluate(() => window.lastGameState.revision);
  const started = performance.now();
  await action();
  async function receive(page: Page) {
    await page.waitForFunction((previous) => {
      const state = window.lastGameState;
      return state.revision > previous || !!state.error;
    }, before);
    expect(await page.evaluate(() => window.lastGameState.error)).toBeUndefined();
  }
  await receive(actor);
  await Promise.all(pages.filter((page) => page !== actor).map(receive));
  recordAction(performance.now() - started);
}

export function dispatch(page: Page, action: string, payload: Record<string, unknown> = {}) {
  return page.evaluate((args) => window.sendAction(args.action, args.payload), { action, payload });
}

function resolveByCommand(page: Page, choice: ChoiceView) {
  const index = choice.type === "multi_card_choice"
    ? Array.from({ length: choice.count! }, (_, i) => i)
    : choice.type === "reaction_choice" ? 1 : 0;
  return dispatch(page, "resolve_choice", { choice_id: choice.choice_id, index });
}

export async function settle(game: Awaited<ReturnType<typeof startGame>>, resolve = resolveByCommand) {
  for (let step = 0; step < 40; step++) {
    const state = await view(game.host);
    const choice = state.pending_choice;
    if (!choice || state.winner) return state;
    const page = game.players.get(choice.player_id);
    if (!page && choice.player_id === state.ai_red_army.player_id) {
      await game.host.waitForFunction((revision) => window.lastGameState.revision > revision, state.revision);
      continue;
    }
    if (!page) throw new Error(`Unknown decision owner for ${choice.choice_key}`);
    const own = (await view(page)).pending_choice!;
    expect(own.player_id).toBe(choice.player_id);
    expect(own.choice_id).toBeTruthy();
    for (const other of game.pages.filter((p) => p !== page)) {
      expect((await view(other)).pending_choice).toMatchObject({
        player_id: own.player_id,
        choice_id: null,
        cards: [],
        options: [],
        targets: [],
        towns: [],
      });
    }
    if (
      ["event_discard_self", "trash_from_hand_or_discard", "cancel_other_player_action"].includes(
        own.choice_key,
      )
    ) {
      expect(own.cards.length).toBeGreaterThan(0);
    }
    await act(game.pages, page, () => resolve(page, own));
  }
  throw new Error("Unresolved choice chain");
}

export async function endAction(page: Page) {
  await page.locator("#advanceStepBtn").click();
  const confirm = page.locator("#lrConfirmOkBtn");
  if (await confirm.isVisible()) await confirm.click();
}

export async function dismissAnnouncements(page: Page) {
  const state = await view(page);
  expect(state.error).toBeUndefined();
  // The choice and victory dialogs cover the era and action dialogs until dismissed.
  const selectors = ["#eventRevealCard"];
  if (!(await page.locator("#choiceModal:visible, #victoryModal:visible").count())) {
    selectors.push("#eraAchievementMinimizeBtn", "#closeUnavailableActionModalIcon");
  }
  for (const selector of selectors) {
    const button = page.locator(selector);
    if (await button.isVisible()) await button.click();
  }
}
