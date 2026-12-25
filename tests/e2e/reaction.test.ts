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
    const reactorId = await seat(reactor);
    const reactionHand = (await view(reactor)).players.find((p) => p.id === reactorId)!.hand;
    const hand = async () => (await view(actor)).players.find((player) => player.id === actorId)!.hand;
    const initial = await hand();
    expect(initial[0]).toBe("領導");
    await act(game.pages, actor, () => dispatch(actor, "play_card", { mode: "action", index: 0 }));
    expect((await view(actor)).pending_choice).toMatchObject({
      type: "reaction_choice",
      player_id: reactorId,
      source_name: "等待反應",
      cards: [],
      choice_id: null,
    });
    const choice = (await view(reactor)).pending_choice!;
    expect(choice.choice_id).toBeTruthy();
    expect(choice.cards).toEqual([{ name: "爆料黑幕", card_index: 0 }]);
    await reactor.locator("#choiceModalTitle", { hasText: "是否用『爆料黑幕』取消？" }).waitFor();
    expect(await actor.locator("#choiceModal").isVisible()).toBe(false);
    await screenshot(reactor, "reaction-choice");
    await act(game.pages, reactor, () => reactor.click(".reaction-choice-yes"));
    const result = await view(actor);
    expect(result.pending_choice).toBeNull();
    expect(result.last_action_result).toEqual({
      canceled: true,
      canceled_card: "領導",
      reaction_card: "爆料黑幕",
    });
    expect(result.action_log).toContain("[Turn 1] P2's 領導 was canceled by reaction");
    expect(result.action_log).not.toContain("[Turn 1] P2 played 領導");
    expect(await hand()).toEqual(initial.slice(1));
    const owner = await view(reactor);
    const after = owner.players.find((p) => p.id === reactorId)!;
    // Canceling a propaganda-cost card earns the reactor one private draw.
    expect(after.hand).toHaveLength(reactionHand.length);
    expect(after.hand.slice(0, -1)).toEqual(reactionHand.slice(1));
    expect(after).toMatchObject({ discard_pile: ["爆料黑幕"] });
    expect(owner.action_log).toContain(`[Turn 1] P1 抽到：${after.hand.at(-1)}`);
    expect(result.action_log).toContain("[Turn 1] P1 抽了 1 張牌");
    expect(result.action_log.join("\n")).not.toContain("抽到：");
    expect(result.players.find((p) => p.id === actorId)).toMatchObject({ discard_pile: ["領導"] });
  } finally {
    await browser.close();
  }
}, 60_000);
