import type { Page } from "playwright";
import { expect } from "vitest";
import type { ChoiceView } from "../../packages/protocol/state.ts";
import { dismissAnnouncements, settle, strategicMap } from "./game.ts";

// Read the projected position of a Leaflet canvas marker. Only Playwright sends input.
declare const currentMarkers: Map<string, { getLatLng(): unknown }>;
declare const map: { latLngToContainerPoint(latLng: unknown): { x: number; y: number } };

async function chooseOnMap(page: Page, choice: ChoiceView, build: boolean) {
  const [target] = build ? choice.towns : choice.targets;
  if (!target || typeof target !== "object" || !("town" in target) || typeof target.town !== "string") {
    throw new Error(`No town for ${choice.choice_key}`);
  }
  const frame = await strategicMap(page);
  await frame.waitForFunction(id => window.lastGameState?.pending_choice?.choice_id === id, choice.choice_id);
  await frame.locator("#searchBox").fill(target.town);
  await frame.locator("#interactionHint", { hasText: build ? "可建立城鎮" : "可選目標" }).waitFor();
  // Searching filters markers but leaves the camera at the previous selection.
  await frame.locator("#fitFiltered").click();
  await frame.locator("#map .leaflet-popup, #map .leaflet-pan-anim, #map .leaflet-zoom-anim")
    .first().waitFor({ state: "detached" });
  const point = await frame.evaluate(town => {
    const p = map.latLngToContainerPoint(currentMarkers.get(town)!.getLatLng());
    const rect = document.getElementById("map")!.getBoundingClientRect();
    if (!(p.x >= 0 && p.x < rect.width && p.y >= 0 && p.y < rect.height)) {
      throw new Error(`${town} outside map after focus: (${p.x}, ${p.y}) in ${rect.width}×${rect.height}`);
    }
    return { x: (rect.left + p.x) / innerWidth, y: (rect.top + p.y) / innerHeight };
  }, target.town);
  const box = (await page.locator("#strategicMapFrame").boundingBox())!;
  await page.mouse.click(box.x + box.width * point.x, box.y + box.height * point.y);
  await frame.locator(build ? "#directBuildHint" : "#dissolveHint", { hasText: target.town }).waitFor();
  await frame.locator("#resetFilter").click();
  await frame.locator(build ? "#directBuildBtn" : "#dissolveBtn").click();
}

async function chooseByPointer(page: Page, choice: ChoiceView) {
  await dismissAnnouncements(page);
  if ("interaction_kind" in choice) {
    if (choice.interaction_kind === "build_organization") return chooseOnMap(page, choice, true);
    if (choice.interaction_kind === "dissolve_organization") return chooseOnMap(page, choice, false);
  }
  const cards = page.locator("#choiceModalCards");
  switch (choice.type) {
    case "multi_card_choice":
      expect(choice.count).toBeGreaterThan(0);
      for (let i = 0; i < choice.count!; i++) await cards.locator(".choice-card-btn").nth(i).click();
      return cards.locator(".modal-choice-btn").click();
    case "card_choice":
      return cards.locator(".choice-card-btn").first().click();
    case "reaction_choice":
      return cards.locator(".modal-choice-btn:not(.reaction-choice-no)").first().click();
    case "option_choice":
    case "target_choice":
      return cards.locator(".modal-choice-btn").first().click();
    default:
      throw new Error(`Unexpected choice: ${choice.choice_key} (${choice.type})`);
  }
}

export function settleByPointer(game: Parameters<typeof settle>[0]) {
  return settle(game, chooseByPointer);
}
