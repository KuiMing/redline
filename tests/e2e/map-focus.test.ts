import type { Frame } from "playwright";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { act, dismissAnnouncements, startGame, strategicMap, view } from "./game.ts";
import { launchBrowser, recordScenario, startServer } from "./local.ts";
import { settleByPointer } from "./pointer-choices.ts";

declare const currentMarkers: Map<string, { getLatLng(): unknown }>;
declare const map: {
  getZoom(): number;
  getSize(): { x: number; y: number };
  latLngToContainerPoint(latLng: unknown): { x: number; y: number };
};

beforeEach(recordScenario);

async function table(count: number, reaction = false) {
  const server = await startServer({ reaction });
  onTestFinished(server.stop);
  const browser = await launchBrowser();
  onTestFinished(() => browser.close());
  return startGame(browser, server.url, count, "sample_53");
}

function markerPosition(frame: Frame, town: string) {
  return frame.evaluate(name => {
    const { x, y } = map.latLngToContainerPoint(currentMarkers.get(name)!.getLatLng());
    const size = map.getSize();
    return { zoom: map.getZoom(), x, y, width: size.x, height: size.y };
  }, town);
}

test("a single search result stays selectable without the vector basemap", async () => {
  const game = await table(2);
  const state = await settleByPointer(game);
  const player = game.pages[1];
  await dismissAnnouncements(player);
  await player.locator('[data-view="map"]').click();
  const frame = await strategicMap(player);
  await frame.locator("#map.redline-basemap-unavailable").waitFor();
  await frame.waitForFunction(r => window.lastGameState?.revision === r && currentMarkers.size > 0, state.revision);

  const errors: string[] = [];
  player.on("pageerror", error => errors.push(error.message));
  await frame.locator("#searchBox").fill("巴黎");
  expect(await frame.evaluate(() => [...currentMarkers.keys()])).toEqual(["巴黎"]);
  await frame.getByRole("button", { name: "聚焦結果" }).click();
  const { zoom, x, y, width, height } = await markerPosition(frame, "巴黎");
  expect(zoom).toBe(9);
  expect(Math.abs(x - width / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(y - height / 2)).toBeLessThanOrEqual(1);
  await frame.locator("#map").click();
  expect(await frame.innerText("#statusSelectedTown")).toBe("巴黎");
  await expect.poll(() => frame.locator(".leaflet-popup-content .name").allInnerTexts()).toEqual(["巴黎"]);
  expect(errors).toEqual([]);
}, 60_000);

test("two successive builds can be confirmed by pointer from a distant map view", async () => {
  const game = await table(4, true);
  const player = game.pages[1];
  await dismissAnnouncements(player);
  await player.locator('[data-view="command"]').click();
  const build = player.locator('#hand [data-card-name="組織經驗乙"][data-card-mode="action"]');
  await act(game.pages, player, () => build.click());
  const state = await view(player);
  const choice = state.pending_choice!;
  expect(choice).toMatchObject({ choice_key: "card_build_organization", remaining_builds: 2 });
  const { town } = choice.towns[0] as { town: string };
  await player.locator('[data-view="map"]').click();
  const frame = await strategicMap(player);
  await frame.locator("#interactionHint", { hasText: "可建立城鎮" }).waitFor();
  await frame.locator("#searchBox").fill("巴黎");
  await frame.locator("#fitFiltered").click();
  await frame.locator("#searchBox").fill(town);
  const point = await markerPosition(frame, town);
  expect(point.x).toBeGreaterThan(point.width);

  const result = await settleByPointer(game);
  expect(result).toMatchObject({ pending_choice: null, revision: state.revision + 2 });
  expect(result.players.find(p => p.id === choice.player_id)).toMatchObject({ orgs: { [town]: 1 } });
}, 60_000);
