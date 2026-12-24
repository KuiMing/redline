import { expect, test, vi } from "vitest";
import { LocalBackend } from "../../apps/local/backend.ts";
import { startServer } from "../../apps/local/server.ts";
import { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";
import { act, dispatch, seat, startGame, view } from "./game.ts";
import { launchBrowser, result, screenshot } from "./local.ts";

test("only the reactor sees the cancel card and can cancel the original command", async (context) => {
  context.onTestFinished(({ task }) => result(task.name, task.result?.state ?? "unknown"));
  // Deal one specific pair of cards in this process only. No production test
  // routes, forced outcomes or changes to the independent 20-round game.
  const deal = Game.prototype._init_decks;
  vi.spyOn(Game.prototype, "_init_decks").mockImplementationOnce(function (this: Game) {
    deal.call(this);
    for (const player of this.players) {
      const name = player.faction_id === "red_army" ? "爆料黑幕" : "領導";
      const def = this.structured_cards.find((card) => card.name === name)!;
      player.hand[0] = new Card(name, def.type, def.resources);
    }
  });
  vi.spyOn(Game.prototype, "_draw_event_deck_cards").mockReturnValueOnce([]);
  const backend = new LocalBackend();
  const server = await startServer(0, backend);
  let browser;
  try {
    browser = await launchBrowser();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local server");
    const game = await startGame(browser, `http://127.0.0.1:${address.port}`, 2, "sample_53");
    const [reactor, actor] = game.pages;
    const actorId = await seat(actor);
    const hand = async () => (await view(actor)).players.find((player) => player.id === actorId)!.hand;
    const initial = await hand();
    expect(initial[0]).toBe("領導");
    await act(game.pages, actor, () => dispatch(actor, "play_card", { mode: "action", index: 0 }));
    expect((await view(actor)).pending_choice).toMatchObject({
      type: "reaction_choice",
      cards: [],
      choice_id: null,
    });
    const choice = (await view(reactor)).pending_choice!;
    expect(choice.choice_id).toBeTruthy();
    expect(JSON.stringify(choice.cards)).toContain("爆料黑幕");
    await screenshot(reactor, "reaction-choice");
    await act(game.pages, reactor, () =>
      dispatch(reactor, "resolve_choice", { index: 1, choice_id: choice.choice_id }),
    );
    expect((await view(actor)).pending_choice).toBeNull();
    expect((await view(actor)).last_action_result).toMatchObject({
      canceled: true,
      canceled_card: "領導",
      reaction_card: "爆料黑幕",
    });
    expect(await hand()).toEqual(initial.slice(1));
  } finally {
    vi.restoreAllMocks();
    await browser?.close();
    backend.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 60_000);
