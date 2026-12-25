import type { Browser } from "playwright";
import { expect } from "vitest";
import { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";
import { GameRandom } from "../../packages/engine/random.ts";
import { Session } from "../../packages/room/session.ts";
import { pads, type Key } from "./bridge.ts";
import { claimed, padIdle, padPage } from "./pad-browser.ts";

// Private, nonterminal gesture fixtures only. Serve the real client and map from
// the selected runtime. Both sockets use the same test-local TS Session, so every
// action goes through normal validation, projection and broadcast. No test routes.
const bases = { tibet_dehradun: "德拉敦", uyghur_istanbul: "伊斯坦堡", liberals: "香港城", red_army: "北京", taiwan_green: "臺北" };

export async function deal(browser: Browser, url: string, cards: string[], faction: keyof typeof bases = "tibet_dehradun") {
  const ids = faction === "liberals" ? ["viewer", "enemyA", "enemyB", "enemyC"] : ["viewer", "enemyA"];
  const opponent = faction === "red_army" ? "taiwan_green" : "red_army";
  const reacting = faction === "red_army" || faction === "taiwan_green";
  const game = new Game(ids.map(id => [id, id]), "sample_53",
    { viewer: faction, enemyA: opponent, enemyB: "taiwan_green", enemyC: "minyun" }, new GameRandom(57),
    { viewer: bases[faction], enemyA: bases[opponent], enemyB: "臺北", enemyC: "巴黎" });
  game.current_player_index = reacting ? 1 : 0;
  game.pending_choice = null;
  game.current_event = game._event_by_name("歲月靜好");
  game.event_progress = { count: 0, required: 0, succeeded: true, settled: true, status: "idle" };
  game.event_notification = game._event_display_payload();
  game.event_modifiers = [];
  for (const player of game.players) {
    player.hand = [];
    player.deck.discard_pile = [];
  }
  const viewer = game.players[0];
  viewer.resources = { money: 4, propaganda: 3 };
  viewer.deck.draw_pile = ["追隨者", "追隨者", "追隨者", "樂捐者", "樂捐者"].map(n => game._starter_card(n));
  function card(name: string) {
    if (name.endsWith("奧援")) return game._make_support_card(name);
    const def = game.structured_cards.find(c => c.name === name);
    return def ? new Card(name, def.type, def.resources) : game._starter_card(name);
  }
  viewer.hand = cards.map(card);
  if (reacting) {
    if (opponent === "taiwan_green") game.players[1].hand = [card("領導")];
    game.players[1].deck.draw_pile = [card("領導")];
  }
  const session = new Session(game, { factions: { categories: [] }, cardPresentation: { cards: {} } }, () => {});
  const pad = pads[0];
  const { page, bridge, errors } = await padPage(browser, url, [pad]);
  const sends: { action: string; index?: number; mode?: string }[] = [];
  await page.routeWebSocket(`**/ws/${game.id}/viewer`, socket => {
    const client = session.connect("viewer", data => socket.send(JSON.stringify(data)))!;
    socket.onMessage(message => {
      const action = JSON.parse(message.toString());
      sends.push(action);
      client.message(action);
    });
    socket.onClose(client.close);
  });
  page.on("close", () => session.dispose());
  await page.evaluate(() => localStorage.setItem("redline.controller.v1", JSON.stringify({ enabled: true })));
  await page.goto(`${url}/?game_id=${game.id}&player_id=viewer`);
  await claimed(page, pad);
  await page.locator("#eventRevealModal").waitFor();
  const press = (key: Key) => bridge.press(pad, key);
  if (!reacting) {
    press("down");
    press("B");
    await page.locator('#hand [data-card-index="0"].rl-pad-focus').waitFor();
    await padIdle(page);
  }
  expect(sends).toEqual([]);
  return { page, bridge, pad, press, sends, errors, session, me: () => session.game.players[0] };
}
