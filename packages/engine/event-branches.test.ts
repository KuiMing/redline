import { expect, test, vi } from "vitest";
import { era_card_entry, era_notification_payload, player_matches_era_trigger } from "./era-rules.ts";
import {
  event_condition_text, event_display_payload, event_effect_actor_text, event_effect_text,
  event_region_text, event_result_text,
} from "./event-display.ts";
import {
  event_purchase_trigger_matches, event_state_condition_met, event_trigger_actor_allowed,
  event_trigger_matches_scope,
} from "./event-triggers.ts";
import { Game } from "./game.ts";
import { Card, GamePhase, TurnPhase } from "./models.ts";
import { GameRandom } from "./random.ts";

const seats = {
  Ben: ["aomen", "澳門"], Angie: ["mongol", "烏蘭巴托"], Red: ["red_army", "北京"],
  test: ["taiwan_green", "臺北"], HK: ["hong_kong", "香港城"], 哈薩克: ["kazakh", "阿拉木圖"],
  Cy: ["liberals", "上海"],
} as const;
type Seat = keyof typeof seats;

function table(order: Seat[], event = "quiet_times", next = "quiet_times") {
  const factions = Object.fromEntries(order.map(id => [id, seats[id][0]]));
  const g = new Game(order.map(id => [id, id]), "all_cards", factions, new GameRandom(42));
  for (const [i, id] of order.entries()) {
    const p = g.players[i];
    p.base = seats[id][1];
    p.organizations = { [p.base]: 1 };
    p.deck.discard_pile = [];
  }
  g.game_phase = GamePhase.MAIN;
  g.turn_phase = TurnPhase.ACTION;
  g.pending_base_choices = {};
  g.pending_choice = null;
  g.action_log = [];
  g._action_log_visibility = [];
  g.event_modifiers = [];
  g.event_deck.draw_pile = [next, event].map(id => g._event_by_name(id)!);
  g.event_deck.discard_pile = [];
  g._start_event_phase();
  return g;
}

function pass(g: Game, ...ids: Seat[]) {
  for (const id of ids) {
    expect(g.current_player().id).toBe(id);
    expect(g.advance_turn_phase()).toEqual({ success: true });
  }
}

const cards = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => new Card(`${prefix}${i}`, "command"));
const names = (pile: Card[]) => pile.map(c => c.name);

// Both 83ed2f6 fixtures replace the first faction after setup. Pin Python's seed-4
// placeholder (still choosing a base) and draw order instead of relying on a shared RNG.
function lastSeatRed(first: [string, string], redName: string, market: string) {
  const factions = { [first[0]]: "qiong", red: "red_army" };
  const g = new Game([first, ["red", redName]], market, factions, new GameRandom(42));
  g.game_phase = GamePhase.MAIN;
  g.event_deck.draw_pile = [];
  g.event_deck.discard_pile = [];
  const red = g.players[1];
  red.deck.draw_pile = ["追隨者", "追隨者", "追隨者", "追隨者", "追隨者", "樂捐者"].map(n => g._starter_card(n));
  return g;
}

function privateChoice(g: Game, owner: string, waiting: string, key: string) {
  const choice = g.project(owner).pending_choice;
  expect(choice).toMatchObject({ player_id: owner, choice_key: key, choice_id: expect.stringMatching(/\S/) });
  expect(g.project(waiting).pending_choice).toMatchObject({
    player_id: owner, choice_key: key, choice_id: null, prompt: "等待其他玩家完成選擇。",
    cards: [], options: [], targets: [], towns: [],
  });
  return choice;
}

test.each(["_end_turn", "advance_turn_phase"] as const)(
  "154: Red resolves 藏國騷亂, Tibet acts, then 上海合作組織 applies (%s)", entry => {
    const g = lastSeatRed(["actor", "dafdsaf"], "RED", "sample_53");
    const [tibet, red] = g.players;
    g.pending_base_choices = {};
    tibet.faction_id = "tibet";
    const towns = { 三亞: 1, 上海: 1, 上粉沙打: 1, 丹東: 1, 丹江口: 1, 九龍城: 1, 伊寧: 1, 列城: 1 };
    tibet.organizations = { ...towns };
    const tibetHand = ["追隨者", "追隨者", "樂捐者", "追隨者", "追隨者"];
    tibet.hand = tibetHand.map(n => g._starter_card(n));
    tibet.deck.draw_pile = ["樂捐者", "追隨者", "追隨者", "樂捐者", "追隨者"].map(n => g._starter_card(n));
    red.hand = Array.from({ length: 3 }, () => g._starter_card("追隨者"));
    const payment = red.hand[0];
    g.event_deck.draw_pile = [g._event_by_name("上海合作組織")!];
    g.turn = 10;
    g.current_player_index = 1;
    g.round_start_player_index = 0;
    g.turn_phase = TurnPhase.ACTION;
    expect(g.current_event).toBeNull();
    expect(g.event_progress).toBeNull();
    expect(g.pending_choice).toBeNull();

    // The original regression calls _end_turn directly. The player command first enters END.
    if (entry === "_end_turn") g._end_turn();
    else expect(g.advance_turn_phase()).toEqual({ success: true });
    const checkEra = (hand: string[], discard: string[]) => {
      expect(g.era_blocks_turn_handoff).toBe(true);
      for (const { id } of g.players) {
        const view = g.project(id);
        expect(view).toMatchObject({
          turn: 11, current_player_id: red.id, game_phase: GamePhase.MAIN,
          turn_phase: entry === "_end_turn" ? TurnPhase.ACTION : TurnPhase.END,
          active_eras: ["tibet"], era_notification: { id: "tibet", name: "[藏國]藏國騷亂" },
          current_event: null, event_deck_count: 1, event_discard_count: 0, event_modifiers: [],
          pending_choice: { player_id: red.id },
        });
        expect(view.players[0]).toMatchObject({
          faction: "tibet", hand: id === tibet.id ? tibetHand : Array(5).fill("未知手牌"), deck_count: 5,
        });
        expect(view.players[0].orgs).toEqual(towns);
        expect(view.players[1]).toMatchObject({
          hand: id === red.id ? hand : hand.map(() => "未知手牌"), deck_count: 4, discard_pile: discard,
        });
        expect(view.players[1].orgs).toEqual({ 北京: 1 });
      }
      expect(g.advance_turn_phase()).toEqual({ error: "Resolve pending choice before advancing phase" });
    };
    const refill = ["追隨者", "追隨者", "追隨者", "樂捐者", "追隨者"];
    checkEra(refill, []);
    const discard = privateChoice(g, red.id, tibet.id, "era_red_discard_to_build_near_target");
    expect(discard).toMatchObject({ type: "multi_card_choice", cards: refill, count: 2, min_count: 1 });
    expect(g.resolve_pending_choice(red.id, [0], null, discard.choice_id)).toEqual({
      success: true, choice_key: discard.choice_key, discarded_cards: ["追隨者"], discarded_count: 1,
      pending_choice: true, remaining_builds: 1, town_count: 2,
    });
    expect(red.deck.discard_pile).toEqual([payment]);
    checkEra(refill.slice(1), ["追隨者"]);
    const build = privateChoice(g, red.id, tibet.id, "era_red_build_near_target");
    expect(build.choice_id).not.toBe(discard.choice_id);
    expect(build).toMatchObject({ type: "town_choice", remaining_builds: 1, towns: [
      { town: "吉爾吉特", near_target_towns: ["列城"] }, { town: "阿里", near_target_towns: ["列城"] },
    ] });
    expect(g.resolve_pending_choice(red.id, 0, null, build.choice_id)).toEqual({
      success: true, choice_key: build.choice_key, choice_index: 0, town: "吉爾吉特",
      selected: { town: "吉爾吉特", near_target_towns: ["列城"] }, remaining_builds: 0,
    });

    expect(g.era_blocks_turn_handoff).toBe(false);
    const log = [
      "[Turn 10] End of turn for RED", "[Turn 11] Era triggered: [藏國]藏國騷亂",
      "[Turn 11] RED discarded 1 card(s) for [藏國]藏國騷亂",
      "[Turn 11] RED built organization in 吉爾吉特 via era effect",
      "[Turn 11] Event drawn: 上海合作組織 (auto deferred)",
    ];
    for (const { id } of g.players) {
      const view = g.project(id);
      expect(view).toMatchObject({
        turn: 11, current_player_id: tibet.id, turn_phase: TurnPhase.ACTION, pending_choice: null,
        current_event: { name: "上海合作組織", status: "auto_pending", progress: {
          auto_target_player_id: red.id, succeeded: false, settled: false,
        } }, event_modifiers: [], action_log: log,
      });
      expect(view.players.map(p => p.orgs)).toEqual([towns, { 北京: 1, 吉爾吉特: 1 }]);
    }
    // A foreign choice used to block both playing a card and passing on Tibet's turn.
    if (entry === "advance_turn_phase") {
      expect(g.play_card(0, "resource")).toEqual({ success: true });
      expect(tibet.resources).toEqual({ money: 0, propaganda: 2 });
      expect(g.event_progress.status).toBe("auto_pending");
      expect(g.event_modifiers).toEqual([]);
      log.push(
        "[Turn 11] Era [藏國]藏國騷亂: dafdsaf gained 1 propaganda from resource-card bonus",
        "[Turn 11] dafdsaf played 追隨者 as resource",
      );
    }
    expect(g.advance_turn_phase()).toEqual({ success: true });
    for (const { id } of g.players) {
      expect(g.project(id)).toMatchObject({
        turn: 11, current_player_id: red.id, turn_phase: TurnPhase.ACTION, pending_choice: null,
        current_event: { name: "上海合作組織", status: "auto", progress: { succeeded: true, settled: true } },
        event_modifiers: [{
          event_id: "shanghai_cooperation_org", type: "scoped_card_range", range: 5, remaining_turns: 1,
          player_faction: "red_army", card_types: ["armed", "spy"], target_region: "outer_manchuria",
        }],
        action_log: [...log, "[Turn 11] End of turn for dafdsaf",
          "[Turn 11] Event auto resolved: 上海合作組織 / scoped_card_range for RED"],
      });
    }
    expect(g.advance_turn_phase()).toEqual({ success: true });
    for (const { id } of g.players) {
      expect(g.project(id)).toMatchObject({
        turn: 12, current_player_id: tibet.id, turn_phase: TurnPhase.ACTION, pending_choice: null,
        active_eras: [], era_notification: null, event_modifiers: [], current_event: { status: "auto_pending" },
      });
    }
  },
);

test("310,412: elite defection waits for refill and the chosen copy before Shanghai Cooperation", () => {
  const g = table(["test", "Red"], "elite_defection", "shanghai_cooperation_org");
  const [host] = g.players;
  const selected = g._starter_card("樂捐者"), played = g._starter_card("樂捐者");
  host.hand = [];
  host.deck.draw_pile = [...cards(2, "牌庫"), selected];
  host.deck.discard_pile = [played, ...cards(9, "棄牌")];
  g.turn_phase = TurnPhase.END;
  pass(g, "test");
  expect(g.event_progress.settled).toBe(false);
  expect(host.hand).toHaveLength(5);
  expect(host.deck.draw_pile).toHaveLength(8);
  expect(host.deck.discard_pile).toEqual([]);
  expect(g.advance_turn_phase().pending_choice).toBe(true);
  expect(g.pending_choice).toMatchObject({ player_id: host.id, choice_key: "event_discard_self" });
  expect(g.current_event.id).toBe("elite_defection");
  const index = g.pending_choice!.cards.indexOf(selected);
  expect(g.resolve_pending_choice(host.id, [index])).toMatchObject({ success: true, chosen_cards: ["樂捐者"] });
  expect(host.hand).toHaveLength(4);
  expect(host.deck.draw_pile).toHaveLength(8);
  expect(host.deck.discard_pile).toEqual([selected]);
  expect([...host.hand, ...host.deck.draw_pile].filter(c => c === played)).toHaveLength(1);
  const view = g.project(host.id);
  expect(view.action_log.join("\n")).toContain("test discarded 1 chosen card(s): 樂捐者");
  expect(view.current_event).toMatchObject({ name: "上海合作組織", status: "auto_pending" });
  expect(view.current_player_id).toBe(host.id);
});

test.each([[4, 1, 1], [4, 0, 1], [1, 4, 2], [1, 1, 4]])(
  "311–313: Red refills from hand %i, draw %i, discard %i without losing cards",
  (held, draw, discard) => {
    const g = table(["Red", "test"]);
    const [red] = g.players;
    red.hand = cards(held, "留");
    red.deck.draw_pile = cards(draw, "抽");
    const discards = cards(discard, "棄");
    red.deck.discard_pile = [...discards];
    const inventory = () => [...red.hand, ...red.deck.draw_pile, ...red.deck.discard_pile]
      .map(c => c.cardInstanceId).sort();
    const before = inventory();
    const reshuffle = held + draw < 5;
    pass(g, "Red");
    expect(red.hand).toHaveLength(5);
    expect(inventory()).toEqual(before);
    expect(red.deck.draw_pile).toHaveLength(reshuffle ? before.length - 5 : 0);
    expect(red.deck.discard_pile).toEqual(reshuffle ? [] : discards);
    expect(g.action_log.filter(line => line.includes("牌庫用盡"))).toEqual(reshuffle
      ? [expect.stringContaining(`Red 牌庫用盡，將棄牌堆 ${discard} 張牌洗成新牌庫`)] : []);
  },
);

test.each([18, 3])("338–339: trade war offers every discard, including the last of %i", count => {
  const g = table(["Cy", "Red"], "trade_war");
  const [p] = g.players;
  const pile = cards(count, "棄牌");
  p.deck.discard_pile = [...pile];
  g._track_event_purchase(g._starter_card("分神"), { money: 2, propaganda: 2 }, p);
  g._settle_current_event();
  expect(g.project(p.id).pending_choice).toMatchObject({
    type: "card_choice", choice_key: "event_topdeck_from_discard", player_id: p.id, cards: names(pile),
  });
  expect(g.resolve_pending_choice(p.id, count - 1).success).toBe(true);
  expect(p.deck.draw_pile.at(-1)).toBe(pile.at(-1));
});

test.each([["era", null, "時代關卡效果"], ["effect", "測試事件", "測試事件"]] as const)(
  "401–402,406,411: %s draw names are private; every seat sees the count",
  (source, trigger, label) => {
    const g = table(["Red", "哈薩克", "HK"]);
    g.current_player_index = 1;
    const owner = g.current_player();
    for (const p of g.players) p.hand = [];
    owner.deck.draw_pile = [g._starter_card("樂捐者"), g._starter_card("追隨者")];
    expect(g._draw_player_cards(owner, 2, source, trigger)).toHaveLength(2);
    for (const { id } of g.players) {
      const { players, action_log } = g.project(id);
      const mine = id === owner.id;
      expect(players[1].deck_count).toBe(0);
      expect(players[1].hand).toEqual(mine ? ["追隨者", "樂捐者"] : ["未知手牌", "未知手牌"]);
      expect(action_log.at(-1)).toContain(`哈薩克 因${label}${mine ? "抽到：追隨者、樂捐者" : "抽了 2 張牌"}`);
      if (!mine) expect(action_log.join("\n")).not.toMatch(/追隨者|樂捐者/);
    }
  },
);

test("416: one rail and two road moves count individually toward elite defection", () => {
  const g = table(["Cy", "Red"], "elite_defection");
  const [p] = g.players;
  p.base = "臺北";
  p.organizations = { 臺北: 1, 桃園: 1, 基隆: 1, 臺中: 1 };
  p.moves_left = 3;
  const progress = () => g.project(p.id).current_event!.player_results[0];
  expect(progress()).toMatchObject({ count: 0, required: 3, met: false });
  const moves = [["桃園", "新竹", "rail"], ["基隆", "新北", "road"], ["臺中", "南投", "road"]];
  for (const [i, [from, to, mode]] of moves.entries()) {
    expect(g.move_organization(from, to, mode)).toEqual({ success: true });
    expect(progress()).toMatchObject({ count: i + 1, met: i === 2, result: null });
  }
  expect(p.moves_left).toBe(0);
});

test("481: the final non-Red turn cannot settle Hong Kong's three-seat failure", () => {
  const g = table(["HK", "test", "Red"], "hong_kong_protest");
  pass(g, "HK");
  g.turn_phase = TurnPhase.END;
  pass(g, "test");
  expect(g.project("Red")).toMatchObject({
    current_player_id: "Red", hk_free_base_relocation: false, pending_choice: null,
    current_event: { status: "active", progress: { settled: false } },
  });
  expect(g.advance_turn_phase().pending_choice).toBe(true);
  expect(g.pending_choice).toMatchObject({ player_id: "HK", choice_key: "event_discard_self" });
});

test.each(["Ben", "Angie"])("491: Ben, Red, Angie each act just once (%s starts)", first => {
  const g = table(["Ben", "Red", "Angie"], "major_disaster");
  if (first === "Angie") g.open_round_after_red();
  const order = first === "Ben" ? ["Ben", "Red", "Angie"] : ["Angie", "Ben", "Red"];
  for (const [i, id] of order.entries()) {
    expect(g.current_player().id).toBe(id);
    expect(g.event_progress.settlement_started).toBeFalsy();
    if (id === "Angie") {
      const hand = g.current_player().hand;
      hand.push(g._starter_card("宣傳家"));
      expect(g.play_card(hand.length - 1, "resource").success).toBe(true);
      expect(g.event_progress.player_progress.Angie.met).toBe(true);
    }
    expect(g.advance_turn_phase()).toEqual(i === 2 ? { success: true, pending_choice: true } : { success: true });
  }
  expect(g.project("Ben")).toMatchObject({
    turn: 1, current_player_id: order[2], pending_choice: { player_id: "Ben", choice_key: "event_discard_self" },
    current_event: { player_results: [
      { player_name: "Ben", result: "failure" }, { player_name: "Angie", result: "success" },
    ] },
  });
  expect(g.resolve_pending_choice("Ben", [0]).success).toBe(true);
  expect(g.project("Ben")).toMatchObject({ turn: 2, current_player_id: order[0], current_event: { id: "quiet_times" } });
});

test("1699: 烏魯木齊七五事件 stays active after the last refill card until Red ends the round", () => {
  const g = lastSeatRed(["viewer", "viewer"], "red", "all_cards");
  const [viewer, red] = g.players;
  viewer.faction_id = "taiwan_green";
  viewer.base = "臺北";
  viewer.organizations = { 北京: 1 };
  viewer.resources = { money: 0, propaganda: 0 };
  const held = new Card("保留手牌", "command"), last = new Card("牌庫保留", "command");
  viewer.hand = [held];
  viewer.deck.draw_pile = [last];
  viewer.deck.discard_pile = [];
  const redHand = ["樂捐者", "紅軍奧援", "樂捐者", "追隨者", "追隨者"];
  red.hand = redHand.map(n => n === "紅軍奧援" ? g._make_support_card(n) : g._starter_card(n));
  g.pending_base_choices = [];
  g.current_event = g._event_by_name("烏魯木齊七五事件")!;
  g.event_progress = g._new_event_progress(g.current_event);
  g.event_notification = g._event_display_payload();
  const progress = g.event_progress;

  const result = { player_id: viewer.id, player_name: viewer.name, count: 0, required: 1, met: false, result: null };
  const checkActive = (current: string, hand: string[], log: string[]) => {
    expect(g.event_progress).toEqual({
      count: 0, required: 1, succeeded: false, settled: false, status: "active",
      completed_player_ids: [], player_progress: { viewer: result },
    });
    expect(g.event_notification).toMatchObject({ name: "烏魯木齊七五事件", status: "active", player_results: [result] });
    for (const { id } of g.players) {
      const view = g.project(id);
      expect(view).toMatchObject({
        turn: 1, current_player_id: current, game_phase: GamePhase.MAIN, turn_phase: TurnPhase.ACTION,
        pending_base_choices: [], pending_choice: null, event_deck_count: 0, event_discard_count: 0,
        current_event: {
          id: "urumqi_incident", name: "烏魯木齊七五事件", status: "active", player_results: [result],
          progress: { succeeded: false, settled: false, count: 0, required: 1 },
        },
        action_log: log,
      });
      expect(view.players.map(p => p.orgs)).toEqual([{ 北京: 1 }, { 北京: 1 }]);
      expect(view.players[0]).toMatchObject({
        faction: "taiwan_green", base: "臺北", resources: { money: 0, propaganda: 0 },
        hand: id === viewer.id ? hand : hand.map(() => "未知手牌"), deck_count: 2 - hand.length, discard_pile: [],
      });
      expect(view.players[1]).toMatchObject({
        faction: "red_army", base: "北京", deck_count: 6, discard_pile: [],
        hand: id === red.id ? redHand : Array(5).fill("未知手牌"),
      });
    }
  };
  checkActive(viewer.id, ["保留手牌"], []);
  expect(g.advance_turn_phase()).toEqual({ success: true });
  checkActive(red.id, ["保留手牌", "牌庫保留"], ["[Turn 1] End of turn for viewer"]);
  expect(viewer.hand).toEqual([held, last]);
  expect(viewer.deck.draw_pile).toEqual([]);
  expect(viewer.deck.discard_pile).toEqual([]);
  expect(g.event_progress.settlement_started).toBeFalsy();

  expect(g.advance_turn_phase()).toEqual({ success: true, pending_choice: true });
  expect(progress).toMatchObject({ settlement_started: true, qualified_player_ids: [viewer.id], settlement_queue: [] });
  for (const { id } of g.players) {
    expect(g.project(id)).toMatchObject({
      turn: 1, current_player_id: red.id, turn_phase: TurnPhase.END,
      current_event: { status: "settling", progress: { settled: false }, player_results: [
        { ...result, count: 1, met: true, result: "success" },
      ] },
    });
  }
  const build = privateChoice(g, viewer.id, red.id, "event_build_organization");
  expect(build).toMatchObject({ type: "town_choice", remaining_builds: 1, towns: [{ town: "天津" }, { town: "石家莊" }] });
  expect(g.resolve_pending_choice(viewer.id, 0, null, build.choice_id)).toEqual({
    success: true, choice_key: "event_build_organization", choice_index: 0, town: "天津", selected: { town: "天津" },
  });
  expect(progress).toMatchObject({ settled: true, succeeded: true, status: "success" });
  expect(g.event_notification).toBeNull();
  for (const { id } of g.players) {
    const view = g.project(id);
    expect(view).toMatchObject({
      turn: 2, current_player_id: viewer.id, turn_phase: TurnPhase.ACTION, current_event: null, pending_choice: null,
      action_log: [
        "[Turn 1] End of turn for viewer", "[Turn 1] End of turn for red",
        "[Turn 1] 事件結算（整輪結束）：烏魯木齊七五事件｜成功：viewer｜失敗：無",
        "[Turn 1] viewer built organization in 天津 via event",
      ],
    });
    expect(view.players.map(p => p.orgs)).toEqual([{ 北京: 1, 天津: 1 }, { 北京: 1 }]);
    expect(view.players[0].hand).toEqual(id === viewer.id ? ["保留手牌", "牌庫保留"] : ["未知手牌", "未知手牌"]);
  }
});

test("498: Urumqi penalizes all three outside the wall, never Red", () => {
  const g = table(["test", "Angie", "哈薩克", "Red"], "urumqi_incident");
  for (const p of g.players) p.hand = cards(1, p.id);
  g._settle_current_event();
  expect(g.event_progress).toMatchObject({ qualified_player_ids: [], status: "failure" });
  expect(g.players.map(p => p.hand.length)).toEqual([0, 0, 0, 1]);
  expect(g.players.map(p => names(p.deck.discard_pile))).toEqual([["test0"], ["Angie0"], ["哈薩克0"], []]);
});

function congress() {
  const g = table(["Ben", "Angie", "Red"], "national_people_congress");
  const [ben, angie, red] = g.players;
  ben.organizations.成都 = angie.organizations.西安 = 1;
  return { g, ben, angie, red };
}

test.each([false, true])("500–501,517: 盟旗學校 triggered before settlement: %s", early => {
  const { g, ben, angie, red } = congress();
  const progress = g.event_progress;
  expect(g._activated_faction_action(ben, "賭徒耳語", { guess: "odd" }).pending_choice).toBe(true);
  expect(g.resolve_pending_choice(ben.id, 0).success).toBe(true);
  pass(g, "Ben", "Angie");
  for (const { id } of g.players) {
    expect(g.project(id).current_event!.player_results).toMatchObject([
      { player_name: "Ben", count: 1, met: true, result: null },
      { player_name: "Angie", count: 0, met: false, result: null },
    ]);
  }
  expect(g.action_log.join("\n")).not.toMatch(/Event (success|failure)/);
  red.hand = cards(1, "代價");
  if (early) {
    expect(g.dissolve_organization(red, angie, "西安", "faction_action").success).toBe(true);
    expect(red.hand).toEqual([]);
    expect(progress.player_progress.Angie.met).toBe(true);
  }
  expect(progress.settled).toBe(false);
  expect([ben.hand.length, angie.hand.length]).toEqual([5, 5]);
  expect(g.advance_turn_phase().success).toBe(true);
  if (!early) {
    expect(g.project(red.id).pending_choice).toMatchObject({
      choice_key: "event_red_dissolve", player_id: red.id, targets: [{ player_id: angie.id, town: "西安" }],
    });
    expect(g.resolve_pending_choice(red.id, 0).success).toBe(true);
  }
  expect(progress).toMatchObject({ status: early ? "success" : "mixed", settled: true, player_progress: {
    Ben: { result: "success" }, Angie: { result: early ? "success" : "failure" },
  } });
  expect([ben.hand.length, angie.hand.length]).toEqual([6, early ? 6 : 5]);
  expect(angie.organizations).toEqual({ 烏蘭巴托: 1 });
  expect(ben.organizations).toEqual({ 澳門: 1, 成都: 1 });
  expect(g.current_player()).toBe(ben);
});

test("503: stale and self dissolves neither pay nor credit 盟旗學校", () => {
  const { g, angie, red } = congress();
  red.hand = cards(1, "代價");
  angie.hand = cards(1, "保留");
  expect(g.dissolve_organization(red, angie, "長沙", "faction_action").error).toBeTruthy();
  expect(names(red.hand)).toEqual(["代價0"]);
  expect(g.dissolve_organization(angie, angie, "西安").success).toBe(true);
  expect(names(angie.hand)).toEqual(["保留0"]);
  expect(g.event_progress.player_progress.Angie.count).toBe(0);
});

test.each(["國安部", "內應間諜"])("504–505: %s only credits the defender on resolution", action => {
  const { g, angie, red } = congress();
  pass(g, "Ben", "Angie");
  red.organizations.鄭州 = 1;
  const security = action === "國安部";
  red.hand = cards(1, "代價");
  if (!security) red.hand.unshift(new Card("內應間諜", "spy", { propaganda: 1 }));
  const opened = security ? g._activated_faction_action(red, action) : g.play_card(0, "action");
  expect(opened.pending_choice).toBe(true);
  expect(g.event_progress.player_progress.Angie.met).toBe(false);
  const index = g.project(red.id).pending_choice.targets.findIndex((t: { player_id: string }) => t.player_id === angie.id);
  expect(index).toBeGreaterThanOrEqual(0);
  if (security) {
    expect(g.resolve_pending_choice(red.id, index).success).toBe(true);
    expect(red.hand).toEqual([]);
  } else {
    expect(g.cancel_pending_choice(red.id).success).toBe(true);
    expect(angie.organizations.西安).toBe(1);
  }
  expect(g.project("Ben").current_event!.player_results).toMatchObject([
    { player_name: "Ben", met: false }, { player_name: "Angie", met: security },
  ]);
});

test("518: Red's end-turn topdeck resumes settlement before the next seat", () => {
  const g = table(["Ben", "Angie", "Red"], "major_disaster");
  pass(g, "Ben", "Angie");
  const red = g.current_player();
  red.deck.discard_pile = cards(2, "頂牌");
  g.turn_log.pending_topdeck_uses = 1;
  g.turn_log.purchased_cards_this_turn = [...red.deck.discard_pile];
  expect(g.advance_turn_phase().pending_choice).toBe(true);
  expect(g.pending_choice!.choice_key).toBe("topdeck_purchased_choice");
  expect(g.event_progress.settlement_started).toBeFalsy();
  expect(g.resolve_pending_choice(red.id, 0).success).toBe(true);
  expect(g.event_progress.settlement_started).toBe(true);
  expect(g.pending_choice).toMatchObject({ choice_key: "event_discard_self", player_id: "Ben" });
});

function activate(g: Game, era: string) {
  g._pending_era_activations.push(era);
  expect(g._continue_era_activation_queue()).toMatchObject({ success: true, queued: [] });
}

test.each([
  ["HK", "hong_kong", "[香港]香港人被自殺", "bonus_discard_on_red_card", "reduce_purchase_cost"],
  ["Angie", "mongolia", "[蒙古]莫日根事件爆發", "add_static_cards_to_discard", "hand_card_resource_bonus"],
] as const)("432,454: %s era notice coexists with 歲月靜好 and actual positions", (id, era, name, red, counter) => {
  const g = table([id, "Red"]);
  activate(g, era);
  const view = g.project(id);
  expect(view.players[0].orgs).toEqual({ [seats[id][1]]: 1 });
  expect(view.current_event).toMatchObject({ name: "歲月靜好", status: "idle", progress: { settled: true } });
  expect(view.era_notification).toMatchObject({ id: era, name, runtime_effects: {
    red_suppression: { type: red }, revolution_counterattack: { type: counter },
  } });
  const target_camp = seats[id][0];
  expect(view.active_era_details[0].effects).toMatchObject({
    red_suppression: { target_camp }, revolution_counterattack: { target_camp },
  });
});

function taiwanGame(size: number) {
  const g = table(size === 2 ? ["test", "Red"] : ["test", "Red", "HK", "Cy"]);
  Object.assign(g.players[0].organizations, { 天津: 1, 成都: 1, 南京: 1, 杭州: 1, 廣州: 1, 合肥: 1, 西安: 1 });
  return g;
}

test.each([2, 4])("443–444: Taiwan rewards builds through round 14 with %i seats", size => {
  const g = taiwanGame(size);
  const [taiwan] = g.players;
  g.current_player_index = 1;
  g.turn = 12;
  for (const [turn, remaining, town] of [[13, 2, "基隆"], [14, 1, "新北"]] as const) {
    pass(g, "Red");
    for (const id of size === 4 ? ["HK", "Cy"] as const : []) {
      expect(g.era_engine.active.taiwan.remaining).toBe(remaining);
      pass(g, id);
    }
    expect(g.project(taiwan.id)).toMatchObject({
      turn, current_player_id: taiwan.id, my_era_stage: { active: true, remaining },
    });
    expect(g.build_organization_with_support("臺北", town)).toMatchObject({ success: true });
    expect(taiwan.resources.propaganda).toBe(1);
    expect(g.turn_log.built_towns).toEqual([town]);
    expect(g.turn_log.era_effects_applied).toMatchObject([{ era: "taiwan", town }]);
    expect(g.action_log.join("\n")).toContain(`[Turn ${turn}] Era [臺灣]綏靖派反對介入對岸: test gained 1 propaganda`);
    pass(g, "test");
    expect(g.era_engine.active.taiwan.remaining).toBe(remaining);
  }
  pass(g, "Red");
  expect(g.project(taiwan.id).my_era_stage).toMatchObject({ achieved: true, active: false, remaining: null });
  expect(names(taiwan.deck.discard_pile)).toEqual(["內鬥", "內鬥", "內鬥"]);
});

test("447: an activation that fails after modifying the discard pile cannot pay twice", () => {
  const g = taiwanGame(2);
  const apply = vi.spyOn(g, "_apply_era_activation_effects").mockImplementationOnce(() => {
    g.players[0].deck.discard_pile.push(g._starter_card("內鬥"));
    throw new Error("partial activation");
  });
  expect(() => g._check_era_trigger()).toThrow("partial activation");
  expect(g.era_engine.get_activated_eras()).toEqual(["taiwan"]);
  expect(g._pending_era_activations).toEqual([]);
  expect(g._check_era_trigger()).toEqual({ success: true, pending_choice: false, queued: [] });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(names(g.players[0].deck.discard_pile)).toEqual(["內鬥"]);
});

test.each([
  [false, "上海", 0, 61], [true, "上海", 0, ["南京", "杭州"]],
  [true, "臺北", 0, []], [true, "臺北", 2, ["廈門", "福州"]],
] as const)("460,464–465: 思想家 with rebels era %s from %s +%i", (active, origin, bonus, expected) => {
  const g = table(["Cy", "Red"]);
  const [p] = g.players;
  p.base = origin;
  p.organizations = { [origin]: 1 };
  p.build_range_bonus = bonus;
  p.hand = [new Card("思想家", "propaganda", { propaganda: 3 })];
  if (active) activate(g, "rebels");
  expect(g.project(p.id).era_notification?.name).toBe(active ? "[反賊]公知世代的終結" : undefined);
  const effect = g._card_build_effects(p.hand[0])[0];
  const towns = g._card_build_town_choices(p, effect).map(c => c.town);
  const inner = towns.filter(t => g._is_inside_wall_town(t));
  expect(towns.length - inner.length).toBe(36);
  if (typeof expected === "number") expect(inner).toHaveLength(expected);
  else expect(inner).toEqual(expected);
});

test("653–658: era notifications use printed copy and explain missing or custom data", () => {
  const name = "[蒙古]莫日根事件爆發";
  const row = era_card_entry(name)!;
  expect(row[0]).toBe(name);
  expect(era_notification_payload({ id: "mongolia", name })).toMatchObject({
    id: "mongolia", name, summary_text: row[1], trigger_text: row[2], success_text: row[3], fail_text: row[4],
  });
  expect(era_card_entry("未知")).toBeNull();
  expect(era_notification_payload({ name: "未知", trigger: { type: "count_only", count: 5 } })).toMatchObject({
    name: "未知", summary_text: "（時代關卡簡述暫缺）", duration_text: "持續時間未明", remaining: null,
    minimized: false, trigger_text: "在指定區域擁有至少 5 個有效組織。",
  });
  expect(era_notification_payload({ duration: { type: "turns", value: 3 } }).duration_text).toBe("持續 3 回合");
  expect(era_notification_payload({ duration: { type: "permanent" } }).duration_text).toBe("持續至遊戲結束");
});

test("659–661,666–667: optional faction and camp filters, zero threshold and unknown era type", () => {
  const g = table(["test", "Red"]);
  const matches = (trigger: object) => player_matches_era_trigger(g.faction_by_id, g.players[0], trigger);
  expect(matches({})).toBe(true);
  expect(matches({ faction_id: "taiwan_green" })).toBe(true);
  expect(matches({ faction_id: "hong_kong" })).toBe(false);
  expect(matches({ camp: "taiwan" })).toBe(true);
  expect(matches({ camp: "unknown" })).toBe(false);
  expect(g._evaluate_era_trigger({ type: "count_only", camp: "taiwan", region: "china", count: 0 })).toBe(true);
  expect(g._evaluate_era_trigger({ type: "unknown" })).toBe(false);
});

test.each([
  [null!, "無"], [{}, "無"], [{ type: "new" }, "new至少 1 次"],
  [{ type: "draw", count: 2 }, "藉由卡牌效果或能力抽牌至少 2 次"],
  [{ type: "build_organization" }, "建立組織至少 1 次"],
  [{ type: "build_organization", scope: "牆內" }, "建立組織（牆內）至少 1 次"],
  [{ type: "buy_card", min_cost: 3, card_names: ["分神", "內鬥"] }, "購買符合條件的卡牌（總費用 3 點以上 / 分神或內鬥）至少 1 次"],
] as const)("669–673: event condition %j", (trigger, label) => {
  expect(event_condition_text(trigger)).toBe(label);
});

test("675–677,688: result labels distinguish pending, settling, settled and idle events", () => {
  const mission = { type: "mission" }, auto = { type: "auto" };
  const active = "非紅軍任務進行中：每位玩家個別判定，整輪結束時結算";
  expect(event_result_text(null!, {})).toBe("");
  expect(event_display_payload(mission, {})).toMatchObject({ status: "active", result_text: active });
  for (const [status, label] of Object.entries({
    active, success_pending: "所有非紅軍玩家已達成條件；將於整輪結束時個別結算",
    settling: "整輪結束：正在逐一結算每位非紅軍玩家的成功／失敗效果",
    success: "所有非紅軍玩家任務成功", mixed: "各玩家個別結算：部分成功、部分失敗",
    failure: "所有非紅軍玩家任務失敗，紅軍效果生效",
  })) expect(event_result_text(mission, { status }), status).toBe(label);
  for (const [status, label] of Object.entries({
    auto: "紅軍事件效果已自動套用", auto_pending: "等待 紅軍 回合發動紅軍事件效果", idle: "本次事件無效果", active: "",
  })) expect(event_result_text(auto, { status }), status).toBe(label);
  expect(event_result_text(auto, { status: "auto_pending", auto_target_player_name: "玩家A" })).toBe("等待 玩家A 回合發動紅軍事件效果");
});

test("678–679: event actors and regions have readable fallbacks", () => {
  expect(event_effect_actor_text({ player_faction: "red_army" })).toBe("紅軍");
  expect(event_effect_actor_text({ target_faction: "hong_kong" })).toBe("香港");
  expect(event_effect_actor_text({ target_camp: "other" })).toBe("other");
  expect(event_effect_actor_text({})).toBe("");
  expect(event_effect_actor_text({}, "taiwan")).toBe("台灣");
  expect(event_region_text(null!)).toBe("指定區域");
  expect(event_region_text("other")).toBe("other");
  expect(event_region_text("southeast_asia")).toBe("南洋");
});

test.each([
  [null!, null, "無"], [{ type: "none" }, null, "無"], [{ type: "mystery" }, null, "mystery"],
  [{ type: "draw", player_faction: "red_army", count: 2 }, null, "紅軍：抽 2 張牌"],
  [{ type: "draw" }, null, "抽 1 張牌"], [{ type: "draw" }, "hong_kong", "香港：抽 1 張牌"],
  [{ type: "build_organization_in_region", region: "southeast_asia" }, null, "在南洋免費建立 1 個組織"],
] as const)("680–685: event effect %j with default actor %s", (effect, actor, label) => {
  expect(event_effect_text(effect, actor)).toBe(label);
});

test("689,697,700: event effects draw two, add exactly three conflicts and offer unrestricted builds", () => {
  const g = table(["Red", "HK"]);
  const [red] = g.players;
  const before = red.hand.length;
  g._apply_event_effect({ type: "draw", count: 2 }, red);
  expect(red.hand).toHaveLength(before + 2);
  g._apply_event_effect({ type: "add_internal_conflict", count: 3 }, red);
  expect(names(red.deck.discard_pile)).toEqual(["內鬥", "內鬥", "內鬥"]);
  expect(g._apply_event_effect({ type: "build_organization" }, red)).toEqual({ success: true, pending_choice: true });
  expect(g.project(red.id).pending_choice).toMatchObject({
    choice_key: "event_build_organization", towns: expect.arrayContaining([{ town: "上海" }, { town: "臺北" }]),
  });
});

test("711–713,716,720–721,724: event trigger defaults, purchase overrides and unscoped counts", () => {
  const g = table(["Red", "test"]);
  const [red] = g.players;
  expect(event_trigger_matches_scope(g.map, g.towns_by_ruler, { scope: "牆內" }, null)).toBe(true);
  expect(event_trigger_matches_scope(g.map, g.towns_by_ruler, { scope: "南洋" }, "東京")).toBe(true);
  expect(event_trigger_actor_allowed(null!)).toBe(true);
  const purchase = (type: string, cost?: object) => event_purchase_trigger_matches(
    g.structured_cards, g.support_taxonomy, { type, min_cost: 2 }, g._starter_card("分神"), cost,
  );
  expect(purchase("draw", { money: 2 })).toBe(false);
  expect(purchase("buy_card")).toBe(false);
  expect(purchase("buy_card", { money: 2 })).toBe(true);
  red.organizations.東京 = 1;
  const state = (condition: string) => event_state_condition_met(g.map, g.towns_by_ruler, { condition, count: 2 }, red);
  expect(state("unknown")).toEqual([false, 0]);
  expect(state("own_organization_in_scope")).toEqual([true, 2]);
});
