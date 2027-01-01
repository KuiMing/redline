import type { Page } from "playwright";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import type { RoomSave } from "../../apps/worker/storage.ts";
import { restore, snapshot } from "../../packages/engine/snapshot.ts";
import { startWorker } from "../worker/runtime.ts";
import { act, dismissAnnouncements, endAction, seat, startGame, view } from "./game.ts";
import { launchBrowser, recordScenario, runtime, screenshot } from "./local.ts";

// Keep the real lobby, seats and decks. Only the test process can lay out the
// board; the Worker must decide the outcome when Red ends the round in the UI.
async function lastTurn(names: string[]) {
  const worker = await startWorker();
  onTestFinished(worker.close);
  const browser = await launchBrowser();
  onTestFinished(() => browser.close());
  const { host, pages } = await startGame(browser, worker.url, names.length, "sample_53", false, names);
  const id = await host.evaluate(() => window.RedlineSession.current().gameId);
  const sql = await worker.storage(id);
  const [{ state }] = await sql.exec<{ state: string }>("SELECT state FROM room");
  const save: RoomSave = JSON.parse(state);
  const game = restore(save.session!.game);
  game.turn = 20;
  game.current_player_index = 0;
  game.event_deck.draw_pile = [game._event_by_name("quiet_times")!];
  game._start_event_phase();

  // Green meets 14/14. In the four-seat game Manchuria ties and Mongolia
  // qualifies at 10/14. Their one-time eras have already expired.
  const layout = [
    { era: "taiwan", inside: 14 },
    { era: "manchuria", inside: 14 },
    { era: "mongolia", inside: 10 },
  ];
  for (const [i, player] of game.players.slice(1).entries()) {
    const { era, inside } = layout[i];
    game.era_engine.activated.add(era);
    let placed = 0;
    for (const town of game.towns_by_ruler.紅軍) {
      if (game._place_organization(player, town)) placed++;
      if (placed === inside) break;
    }
    expect(placed, player.name).toBe(inside);
  }

  // Refilling Red's hand will reshuffle and broadcast a real peer action on
  // the same revision as victory, without a synthetic log or a second action.
  const [red] = game.players;
  red.deck.discard([...red.deck.draw_pile, red.hand.pop()!]);
  red.deck.draw_pile = [];
  save.session!.game = snapshot(game);
  await sql.exec("UPDATE room SET state=?", JSON.stringify(save));
  await worker.hibernate(id);
  await Promise.all(pages.map(async page => {
    await page.reload();
    await page.locator("#eventRevealCard").click();
    await page.locator("#eventRevealModal").waitFor({ state: "hidden" });
    expect(await view(page)).toMatchObject({
      turn: 20, game_phase: "main", turn_phase: "action", current_player_id: red.id,
      winner: null, co_winners: [], pending_choice: null,
    });
  }));
  return { pages, url: worker.url };
}

async function checkSettlement(page: Page, winner: string, allies: string[], current: string) {
  const final = await view(page);
  expect(final).toMatchObject({
    turn: 21, game_phase: "finished", current_player_id: current, winner, co_winners: allies, pending_choice: null,
  });
  expect(final).toMatchObject({ winner_player_id: current });
  expect(final.action_log).toContainEqual(expect.stringContaining("[Turn 20] RED 牌庫用盡"));
  const modal = page.locator("#victoryModal");
  await modal.waitFor();
  expect(await modal.locator("#victoryTitle").innerText()).toBe(`${winner} 獲勝`);
  expect(await modal.locator("#victorySubtitle").innerText()).toBe("臺灣（綠線）｜第 21 回合結算");
  const co = modal.locator("#victoryCoWinners");
  expect(await co.isVisible()).toBe(allies.length > 0);
  if (allies.length) expect(await co.innerText()).toBe(`共同勝利者：${allies.join("、")}`);
  expect(await modal.locator("#victoryEndingBody").innerText()).toContain("牆內 14 個組織已經紮根、牆外 1 個");
  expect(await modal.locator("#victorySummary .winner-row").count()).toBe(1);
  expect(await modal.locator("#victorySummary .winner-row .victory-player-name").innerText()).toContain(winner);
  expect(await modal.locator("a#victoryRestartBtn").getAttribute("href")).toBe("/new-game");
}

async function reviewBoard(page: Page) {
  await page.locator("#victoryMinimizeBtn").click({ timeout: 3_000 });
  await page.locator("#victoryModal").waitFor({ state: "hidden" });
  expect(await page.locator(".purchase-card-select-button:enabled").count()).toBe(0);
  expect(await page.isVisible("#purchaseSelectionControls")).toBe(false);
  await page.locator("#victoryBadge").click();
  await page.locator("#victoryModal").waitFor();
}

async function restart(page: Page, url: string) {
  const link = page.locator("#victoryModal").getByRole("link", { name: "重新開始" });
  const [response] = await Promise.all([
    page.waitForResponse(`${url}/new-game`),
    link.click({ timeout: 3_000 }),
  ]);
  expect(response.status()).toBe(303);
  await page.locator("#sfCreateHuman").waitFor();
  expect(await seat(page)).toBeFalsy();
}

describe.runIf(runtime === "worker")("round 20 settlement by mouse", () => {
  beforeEach(recordScenario);
  test.each([
    { scenario: "1730: Green beats Red's survival", winner: "GREEN", allies: [] },
    { scenario: "1731: co-winners can restart", winner: "自由臺灣", allies: ["盟友甲", "盟友乙"] },
    { scenario: "Green ties Red's name but only Green wins", winner: "RED", allies: ["盟友甲", "盟友乙"] },
  ])("$scenario", async ({ winner, allies }) => {
    const { pages, url } = await lastTurn(["RED", winner, ...allies]);
    const [red, green, ...peers] = pages;
    const current = await seat(green);
    await act(pages, red, () => endAction(red));
    for (const page of pages) await checkSettlement(page, winner, allies, current);
    expect(await red.isVisible("#lrConfirmModal")).toBe(false);
    await screenshot(green, `settlement-${pages.length}-${winner}-winner`);
    await reviewBoard(green);
    await restart(green, url);
    await restart(red, url);
    for (const [i, peer] of peers.entries()) {
      await dismissAnnouncements(peer);
      await screenshot(peer, `settlement-p${i + 3}-peer`);
      // Test each control independently: a blocked button must not mask the other failure.
      await expect.soft(reviewBoard(peer)).resolves.toBeUndefined();
      await expect.soft(restart(peer, url)).resolves.toBeUndefined();
    }
  }, 60_000);
});
