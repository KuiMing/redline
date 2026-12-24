import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { presentation } from "../../apps/local/backend.ts";
import * as dispatch from "../engine/dispatch.ts";
import { Game } from "../engine/game.ts";
import { Card } from "../engine/models.ts";
import { GameRandom } from "../engine/random.ts";
import { Session } from "../room/session.ts";
import { candidates } from "./index.ts";

const rank = (view: Record<string, unknown>) =>
  candidates(view, "red", presentation.factions, presentation.cardPresentation.cards);

function redTurn(market = "sample_53") {
  const game = new Game(
    [["red", "Red"], ["tw", "Taiwan"]], market, { red: "red_army", tw: "taiwan_green" },
    new GameRandom(57), { red: "北京", tw: "臺北" },
  );
  game.current_player_index = 0;
  game.pending_choice = null;
  const quiet = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [quiet, quiet];
  game._start_event_phase();
  game.purchase_area = game._static_purchase_cards();
  for (const player of game.players) player.hand = [];
  return game;
}

it("keeps 印度奧援 affordable and purchasable by a human Red despite the policy exclusion", () => {
  const game = redTurn();
  game.players[0].resources = { money: 1, propaganda: 2 };
  const index = game.purchase_area.push(game._make_support_card("印度奧援")) - 1;
  const view = game.project("red");
  expect(view.purchase_area_affordable[index]).toBe(true);
  expect(rank(view)).not.toContainEqual({ action: "buy_card", index });
  expect(dispatch.apply(game, "red", { action: "buy_card", index })).toMatchObject({
    success: true, purchased_cards: ["印度奧援"],
  });
});

it("ranks a private low-progress target above growth, 企畫遊說 and the first purchase on every read", () => {
  const game = redTurn();
  const [red, other] = game.players;
  other.organizations.天津 = 1;
  red.hand = [new Card("企畫遊說", "money"), new Card("組織經驗丙", "organization")];
  red.resources.propaganda = 5;
  const view = game.project("red");
  expect(view.players[1].condition_progress).toBeLessThan(0.5);
  expect(view.red_army_state_security_targets).toStrictEqual([{ player_id: "tw", town: "天津" }]);
  expect(game.project("tw")).not.toHaveProperty("red_army_state_security_targets");
  const actions = rank(view);
  expect(actions.slice(0, 4)).toStrictEqual([
    { action: "faction_action", name: "國安部", target_player_id: "tw" },
    { action: "play_card", index: 1, mode: "action" },
    { action: "play_card", index: 0, mode: "action" },
    { action: "buy_card", index: 0 },
  ]);
  expect(rank(game.project("red"))).toStrictEqual(actions);
});

// Scores are private. In legacy views without a target list, 國安部 scores 2.5 + 10 × progress.
// Check the ties (5.25 and 3) and the change of leader just above each tie.
it.each([
  [0, 0.499, "buy_card"],
  [1, 0.275, "buy_card"],
  [1, 0.276, "國安部"],
  [2, 0.05, "buy_card"],
  [2, 0.051, "國安部"],
] as const)("after %i buys at progress %s, %s wins with a full or empty hand", (count, progress, winner) => {
  for (const hand of [[], Array(8).fill("追隨者")]) {
    const [first] = rank({
      current_player_id: "red", purchase_area: ["宣傳家"], purchase_area_affordable: [true],
      purchased_cards_this_turn_count: count,
      players: [{ id: "red", faction: "red_army", hand }, { id: "tw", condition_progress: progress }],
    });
    expect(first.name ?? first.action).toBe(winner);
  }
});

it("keeps the Red victory wording current across the faction data files", () => {
  const dir = new URL("../../data/factions/", import.meta.url);
  const text = "若有玩家為台灣陣營，紅軍於回合結束時在臺灣城鎮擁有至少14個有效組織，則紅軍直接獲勝。";
  const matching = readdirSync(dir).filter((name) => {
    if (!name.endsWith(".json")) return false;
    const source = readFileSync(new URL(name, dir), "utf8");
    expect(source, name).not.toContain("若有玩家選用臺灣，紅軍於回合結束時");
    return source.includes(text);
  });
  expect(matching).toEqual(expect.arrayContaining([
    "red_army.v1.1.json", "taiwan_green.v1.1.json", "taiwan_blue.v1.1.json",
    "all_faction.json", "all_faction.integrated.v2.json",
  ]));
});

function automate(game: Game) {
  vi.useFakeTimers({ toFake: ["Date"] });
  game.ai_red_army_player_id = "red";
  return new Session(game, presentation, vi.fn());
}

function tick(room: Session, count = 1) {
  for (let i = 0; i < count; i++) {
    const due = room.deadline!;
    expect(due.kind).toBe("ai");
    vi.setSystemTime(Math.max(Date.now(), due.at));
    room.fire(due);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("plays three targetless 派遣間諜 as resources instead of exhausting retries, then hands off", () => {
  const game = redTurn("all_cards");
  const [red, other] = game.players;
  expect([red.organizations, other.organizations]).toEqual([{ 北京: 1 }, { 臺北: 1 }]);
  const deck = game.purchase_deck;
  red.hand = deck.draw_pile.filter((card) => card.name === "派遣間諜").slice(0, 3);
  expect(red.hand).toHaveLength(3);
  deck.draw_pile = deck.draw_pile.filter((card) => !red.hand.includes(card));
  const room = automate(game);
  const apply = vi.spyOn(dispatch, "apply");
  tick(room);
  expect(room.game.ai_red_army_status).toMatchObject({ state: "idle", steps_taken: 1 });
  expect(room.game.project("red").players[0].hand_action_legality).toMatchObject(
    Array(3).fill({ playable: false }),
  );
  expect(room.game.project("tw").players[0].hand_action_legality).toEqual([null, null, null]);
  tick(room, 3);
  expect(room.game.players[0].resources.propaganda).toBe(3);
  expect(room.game.players[0].hand).toEqual([]);
  tick(room, 2);
  expect(apply.mock.calls.map(([, , action]) => action)).toEqual([
    { action: "faction_action", name: "政工部", target_player_id: "tw" },
    ...Array(3).fill({ action: "play_card", index: 0, mode: "resource", target_player_id: "tw" }),
    { action: "buy_card", index: 0 }, { action: "advance" },
  ]);
  expect(room.game.current_player().id).toBe("tw");
  expect(room.deadline).toBeNull();
});

it.each(["派遣間諜", "內應間諜"])("reserves %s before checking 盟旗學校 and pays once when affordable", (name) => {
  const game = redTurn();
  const [red, other] = game.players;
  red.organizations.天津 = 1;
  other.faction_id = "mongol";
  other.base = "烏蘭巴托";
  other.organizations = { 烏蘭巴托: 1, 濟南: 1 };
  red.hand = [new Card(name, "spy")];
  game.turn_log.red_army_action_count = 1;
  const room = automate(game);
  const play = { action: "play_card", index: 0, mode: "action", target_player_id: "tw" } as const;
  expect(dispatch.apply(game, "red", play)).toEqual({ error: "No target organization within range" });
  expect(rank(game.project("red"))[0]).toEqual({ ...play, mode: "resource" });
  red.hand.push(game._starter_card("樂捐者"));
  expect(rank(game.project("red"))[0]).toEqual(play);
  tick(room);
  if (name === "派遣間諜") {
    expect(room.game.pending_choice?.towns).toMatchObject([{ town: "天津" }]);
    tick(room);
  }
  expect(room.game.pending_choice?.targets).toMatchObject([{ player_id: "tw", town: "濟南" }]);
  tick(room);
  const [actor, defender] = room.game.players;
  expect(actor.hand).toEqual([]);
  expect(actor.deck.discard_pile.map((card) => card.name)).toEqual([name, "樂捐者"]);
  expect(actor.organizations).toEqual(name === "派遣間諜" ? { 北京: 1 } : { 北京: 1, 天津: 1 });
  expect(defender.organizations).toEqual({ 烏蘭巴托: 1 });
  expect(room.game.pending_choice).toBeNull();
});

function threeSeats(name: string) {
  const game = new Game([["red", "Red"], ["tw", "Taiwan"], ["a", "Third"]], "all_cards",
    { red: "red_army", tw: "taiwan_green", a: "liberals" }, new GameRandom(57),
    { red: "北京", tw: "臺北", a: "三亞" });
  game.current_player_index = 0;
  const quiet = game._event_by_name("quiet_times")!;
  game.event_deck.draw_pile = [quiet, quiet];
  game._start_event_phase();
  game.turn_log.red_army_action_count = 2;
  const [red, tw, leader] = game.players;
  const def = game.structured_cards.find(card => card.name === name)!;
  red.hand = Array.from({ length: 3 }, () => new Card(name, def.type, { ...def.resources }));
  leader.organizations = { 三亞: 1, 海口: 1, 南寧: 1, 廣州: 1, 深圳: 1 };
  leader.hand = [];
  tw.hand = [];
  return game;
}

it.each(["武裝者", "武裝小隊", "武裝集團", "爆料黑幕", "產業滲透"])(
  "plays three copies of inactive %s without spending the retry budget", name => {
    const game = threeSeats(name);
    // Isolate the three card decisions; the earned resources could otherwise fund a purchase.
    game.purchase_area = [];
    const room = automate(game);
    const apply = vi.spyOn(dispatch, "apply");
    tick(room, 3);
    expect(room.revision).toBe(3);
    expect(room.game.players[0].hand).toEqual([]);
    expect(apply.mock.calls.map(([, , action]) => action)).toMatchObject(
      Array(3).fill({ action: "play_card", mode: "resource", index: 0 }),
    );
    tick(room);
    expect(room.game.current_player().id).toBe("tw");
    expect(room.deadline).toBeNull();
  },
);

it.each(["派遣間諜", "內應間諜", "武裝者", "武裝小隊", "武裝集團", "離間"])(
  "targets a legal seat instead of stalling on %s", name => {
    const game = threeSeats(name);
    const [red, tw] = game.players;
    red.organizations.天津 = 1;
    tw.organizations.濟南 = 1;
    tw.hand = [game._starter_card("追隨者")];
    const room = automate(game);
    const apply = vi.spyOn(dispatch, "apply");
    tick(room);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][2]).toMatchObject({
      action: "play_card", mode: "action", target_player_id: name === "離間" ? "a" : "tw",
    });
    expect(room.game.ai_red_army_status.state).toBe("idle");
    expect(room.revision).toBe(1);
    expect(room.game.project("tw").players[0].hand_action_legality.every((x: unknown) => x === null)).toBe(true);
  },
);

it("recovers an old targetless spy hand once, without rearming a rejected recovery", () => {
  const game = threeSeats("派遣間諜");
  game.ai_red_army_status = { state: "stalled", last_run_status: "blocked_retry_exhausted", steps_taken: 0 };
  const save = automate(game).save();
  expect(save.deadline).toBeNull();
  const recovered = Session.restore(save, presentation, vi.fn());
  expect(recovered.deadline?.kind).toBe("ai");
  tick(recovered);
  expect(recovered.game.players[0].hand).toHaveLength(2);
  expect(recovered.revision).toBe(1);
  const fault = Session.restore(save, presentation, vi.fn());
  vi.spyOn(Game.prototype, "play_card").mockReturnValue({ error: "rejected" });
  tick(fault);
  expect(fault.game.ai_red_army_status.state).toBe("stalled");
  expect(Session.restore(fault.save(), presentation, vi.fn()).deadline).toBeNull();
});

it("distinguishes a required sacrifice from 內應間諜 and keeps 情報網's other option", () => {
  const game = redTurn();
  game.ai_red_army_player_id = "red";
  game.players[0].hand = ["派遣間諜", "內應間諜", "情報網"].map((name) => new Card(name, "spy"));
  game.players[1].organizations.濟南 = 1;
  const playable = () => game.project("red").players[0].hand_action_legality;
  expect(playable()).toMatchObject([{ playable: false }, { playable: false }, { playable: true }]);
  const extended = { type: "scoped_card_range", card_types: ["spy"], range: 2 };
  game.event_modifiers = [extended];
  expect(playable()).toMatchObject([{ playable: false }, { playable: true }, { playable: true }]);
  game.event_modifiers = [{ ...extended, target_region: "outer_manchuria" }];
  expect(playable()).toMatchObject([{ playable: false }, { playable: false }, { playable: true }]);
});

it("keeps the purchase count across restore and resource play, declining an affordable fifth card", () => {
  const game = redTurn();
  game.players[0].hand = [new Card("追隨者", "propaganda", { propaganda: 1 })];
  game.players[0].resources.propaganda = 15;
  let room = automate(game);
  const apply = vi.spyOn(dispatch, "apply");
  tick(room, 3);
  room = Session.restore(room.save(), presentation, vi.fn());
  tick(room, 3);
  expect(room.game.project("red").purchase_area_affordable[0]).toBe(true);
  expect(room.game.players[0].resources.propaganda).toBe(4);
  tick(room);
  const buy = { action: "buy_card", index: 0 };
  expect(apply.mock.calls.map(([, , action]) => action)).toEqual([
    buy, buy, buy, { action: "faction_action", name: "政工部", target_player_id: "tw" },
    { action: "play_card", index: 0, mode: "resource" }, buy, { action: "advance" },
  ]);
  expect(room.game.project("tw")).toMatchObject({ turn: 2, current_player_id: "tw", red_army_action_count: 0 });
  expect(room.game.turn_log.purchased_cards_this_turn).toEqual([]);
  expect(room.deadline).toBeNull();
});

it("skips out-of-range 國安部 before any reaction and resumes after a restored human cancellation", () => {
  const game = redTurn();
  game.players[1].hand = [new Card("情報網", "spy")];
  expect(dispatch.apply(game, "red", { action: "faction_action", name: "國安部" }).error).toContain("沒有可以瓦解");
  expect(game.project("tw")).toMatchObject({ pending_choice: null, red_army_action_count: 0 });
  const room = automate(game);
  const apply = vi.spyOn(dispatch, "apply");
  tick(room);
  expect(apply).toHaveBeenCalledTimes(1);
  const choice = room.game.project("tw").pending_choice!;
  expect(choice).toMatchObject({ type: "reaction_choice", played_card_name: "政工部" });
  const start = Date.now();
  vi.setSystemTime(start + 1000);
  const resumed = Session.restore(room.save(), presentation, vi.fn());
  expect(resumed.deadline).toMatchObject({ kind: "reaction", at: start + 10000 });
  resumed.connect("tw", vi.fn())!.message({ action: "resolve_choice", choice_id: choice.choice_id, index: 1 });
  expect(resumed.game.turn_log.red_army_targeted_actions).toEqual({ "政工部:tw": true });
  expect(resumed.deadline).toMatchObject({ kind: "ai", at: start + 3000 });
  resumed.fire(resumed.deadline!);
  expect(apply).toHaveBeenCalledTimes(2);
  tick(resumed);
  expect(resumed.game.current_player().id).toBe("tw");
  expect(resumed.deadline).toBeNull();
});

it("falls back from empty 政工部 supply to a single 統戰部 draw from the discard pile", () => {
  const game = redTurn();
  Object.assign(game.static_purchase_supply, { 內鬥: 0, 分神: 0 });
  const card = new Card("樂捐者", "money", { money: 1 });
  game.players[0].deck.draw_pile = [];
  game.players[0].deck.discard_pile = [card];
  const room = automate(game);
  const apply = vi.spyOn(dispatch, "apply");
  tick(room);
  expect(apply.mock.results.map(({ value }) => value)).toEqual([
    { error: expect.stringContaining("內鬥與分神供應皆空") },
    { success: true, result: { name: "統戰部", drawn: 1 } },
  ]);
  expect(room.deadline?.at).toBe(Date.now() + 3000);
  expect(room.game.turn_log.red_army_action_count).toBe(1);
  expect(room.game.players[0].hand).toEqual([card]);
  expect(room.game.players[0].deck.discard_pile).toEqual([]);
});

it("limits a successful but unchanged advance to one submission per wake, then hands off on recovery", () => {
  const room = automate(redTurn());
  tick(room); // Use the only faction action.
  const advance = vi.spyOn(Game.prototype, "advance_turn_phase").mockReturnValue({ success: true });
  vi.setSystemTime(room.deadline!.at);
  for (let i = 0; i < 6; i++) room.fire(room.deadline!);
  expect(advance).toHaveBeenCalledTimes(1);
  expect(room.game.current_player().id).toBe("red");
  expect(room.deadline?.at).toBe(Date.now() + 3000);
  advance.mockRestore();
  tick(room);
  expect(room.game.current_player().id).toBe("tw");
  expect(room.deadline).toBeNull();
});

it("stops repeated successful advances that do not change the turn, even across restore", () => {
  let room = automate(redTurn());
  tick(room);
  const stuck = vi.spyOn(Game.prototype, "advance_turn_phase").mockReturnValue({ success: true });
  for (let attempts = 0; attempts < 6 && room.deadline; attempts++) {
    tick(room);
    room = Session.restore(room.save(), presentation, vi.fn());
  }
  expect(stuck.mock.calls.length).toBeLessThan(6);
  expect(room.game.ai_red_army_status.state).toBe("stalled");
  expect(room.deadline).toBeNull();
});

it("does not restart the cooldown or retry the same rejected choice after restore", () => {
  const game = redTurn();
  game.players[1].organizations.天津 = 1;
  const room = automate(game);
  tick(room);
  const choice = room.game.project("red").pending_choice!;
  expect(choice.choice_key).toBe("red_army_state_security_target");
  const due = room.deadline!;
  const answer = vi.spyOn(Game.prototype, "resolve_pending_choice").mockReturnValue({ error: "rejected" });
  tick(room);
  const saved = room.save();
  expect(saved.nextDecision).toBe(due.at);
  const restored = Session.restore(saved, presentation, vi.fn());
  restored.fire(due);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(restored.game.project("red")).toMatchObject({
    pending_choice: choice, red_army_action_count: 0,
    ai_red_army: { status: { state: "stalled", last_run_status: "blocked_retry_exhausted", steps_taken: 0 } },
  });
  expect(restored.deadline).toBeNull();
});
