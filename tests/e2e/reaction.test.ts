import { expect, test } from "vitest";
import { act, dispatch, seat, startGame, view } from "./game.ts";
import { launchBrowser, recordScenario, screenshot, startServer } from "./local.ts";

test("only the reactor sees the cancel card and can cancel the original command", async (context) => {
  recordScenario(context);
  const server = await startServer({ reaction: true });
  context.onTestFinished(server.stop);
  const browser = await launchBrowser();
  try {
    const game = await startGame(browser, server.url, 2, "sample_53");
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
    await browser.close();
  }
}, 60_000);
