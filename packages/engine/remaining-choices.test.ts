import { expect, test } from "vitest";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";

function setup(
  [a, baseA]: [string, string] = ["tibet_dehradun", "德拉敦"],
  [b, baseB]: [string, string] = ["red_army", "北京"],
  event = "歲月靜好",
) {
  const game = new Game([["a", "Actor"], ["b", "Other"]], "all_cards", { a, b }, new GameRandom(42), {
    a: baseA, b: baseB,
  });
  game.current_player_index = game.round_start_player_index = 0;
  game.pending_choice = null;
  game.event_modifiers = [];
  game.event_deck.draw_pile = [game._event_by_name(event)!];
  game._start_event_phase();
  for (const player of game.players) {
    player.hand = [];
    player.deck.discard_pile = [];
  }
  const [actor, other] = game.players;
  return { game, actor, other };
}

function card(game: Game, name: string) {
  if (name.endsWith("奧援")) return game._make_support_card(name);
  const def = game.structured_cards.find(c => c.name === name);
  return def ? new Card(name, def.type, { ...def.resources }) : game._starter_card(name);
}

function play(game: Game) {
  const result = apply(game, "a", { action: "play_card", index: 0, mode: "action" });
  expect(result).toMatchObject({ success: true });
  return result;
}

function choose(game: Game, index: number | number[], id = "a") {
  const choice_id = game.project(id).pending_choice.choice_id;
  const result = apply(game, id, { action: "resolve_choice", index, choice_id });
  expect(result).toMatchObject({ success: true });
  return result;
}

const names = (cards: Card[]) => cards.map(c => c.name);

test("149: with 倫敦 as base, building in 南寧 gives no 安全屋 credit at 全國人大召開", () => {
  const { game, actor } = setup(["hong_kong", "倫敦"], ["liberals", "上海"], "全國人大召開");
  expect(game._player_has_ability(actor, "安全屋")).toBe(false);
  game._record_action_build(actor, "南寧");
  expect(game.turn_log.built_towns).toEqual(["南寧"]);
  expect(game.event_progress).toMatchObject({ count: 0, succeeded: false, completed_player_ids: [] });
});

test("152: 商貿組織 earns congress credit only after 情報網 passes on 樹立信心", () => {
  const { game, actor, other } = setup(["federalists", "成都"], ["liberals", "上海"], "全國人大召開");
  actor.hand = [card(game, "樹立信心")];
  other.hand = [card(game, "情報網")];
  expect(apply(game, "a", { action: "play_card", index: 0, mode: "action" })).toEqual({ pending_choice: true });
  expect(game.pending_choice).toMatchObject({ player_id: "b", choice_key: "cancel_other_player_action" });
  expect(game.turn_log.faction_first_money_triggered).toBeFalsy();
  expect(game.event_progress).toMatchObject({ count: 0, succeeded: false });
  choose(game, 0, "b");
  expect(game.turn_log.faction_first_money_triggered).toBe(true);
  expect(game.event_progress).toMatchObject({
    count: 1, required: 2, completed_player_ids: ["a"], succeeded: false, status: "active",
  });
});

test("314, 316: 臺灣奧援 keeps both discard previews distinct and powers 點燃熱情", () => {
  const { game, actor } = setup(["red_army", "北京"], ["taiwan_green", "臺北"]);
  actor.deck.discard_pile = [card(game, "點燃熱情"), game._make_support_card("臺灣奧援", 1)];
  actor.hand = [game._make_support_card("臺灣奧援", 0), card(game, "點燃熱情")];
  actor.deck.draw_pile = ["抽牌底", "抽牌一", "抽牌二"].map(name => new Card(name, "command"));
  play(game);
  expect(game.pending_choice).toBeNull();
  expect(game.turn_log.played_propaganda_card).toBe(true);
  expect(game.project("a").players[0]).toMatchObject({
    discard_pile: ["點燃熱情", "臺灣奧援", "臺灣奧援"],
    discard_variants: [null, { variant_index: 1 }, { variant_index: 0 }],
  });
  play(game);
  expect(names(actor.hand)).toEqual(["抽牌二", "抽牌一"]);
});

test("315, 357: a lone 北國奧援 I rolls back at sacrifice and again at target on replay", () => {
  const { game, actor, other } = setup(["red_army", "北京"], ["taiwan_green", "臺北"]);
  actor.organizations.承德 = 1;
  other.organizations.天津 = 1;
  const support = game._make_support_card("北國奧援");
  actor.hand = [support];
  const state = () => ({
    players: game.players, turn: game.turn_log, progress: game.event_progress, phase: game.turn_phase,
    current: game.current_player_index, supply: game.static_purchase_supply, market: game.purchase_area,
    deck: game.purchase_deck, choice: game.pending_choice,
  });
  const before = structuredClone(state());
  for (const step of ["sacrifice_town", "target"]) {
    expect(play(game)).toMatchObject({ pending_choice: true, tier: 1 });
    if (step === "target") choose(game, 0);
    expect(game.pending_choice).toMatchObject({ step, cancellable: true });
    const choice = game.project("a").pending_choice;
    expect(choice.cancellable).toBe(true);
    expect(actor.hand).toEqual([]);
    expect(actor.deck.discard_pile).toEqual([support]);
    expect(actor.organizations).toEqual({ 北京: 1, 承德: 1 });
    expect(other.organizations).toEqual({ 臺北: 1, 天津: 1 });
    expect(apply(game, "a", { action: "cancel_choice", choice_id: choice.choice_id })).toMatchObject({ success: true });
    expect(state()).toEqual(before);
    expect(actor.hand[0]).toBe(support);
  }
});

test("317: two queued 宣傳家 grant one move per completed build", () => {
  const { game, actor, other } = setup(["red_army", "北京"], ["taiwan_green", "臺北"]);
  actor.organizations = { 臺北: 1 };
  other.organizations = {};
  actor.hand = [card(game, "宣傳家"), card(game, "宣傳家")];
  for (const remaining_builds of [1, 2]) {
    expect(play(game).pending_choice).toBe(true);
    expect(game.project("a").pending_choice).toMatchObject({ source_name: "宣傳家", remaining_builds });
  }
  expect(game.pending_choice!.remaining_builds).toBe(2);
  const first = game.pending_choice!.towns[0].town;
  expect(choose(game, 0)).toMatchObject({ pending_choice: true, remaining_builds: 1 });
  expect(actor.organizations[first]).toBe(1);
  expect(actor.moves_left).toBe(1);
  expect(game.pending_choice!.remaining_builds).toBe(1);
  const next = game.project("a").pending_choice.towns;
  expect(next).not.toContainEqual(expect.objectContaining({ town: first }));
  expect(choose(game, 0).remaining_builds).toBe(0);
  expect(game.pending_choice).toBeNull();
  expect(actor.organizations).toEqual({ 臺北: 1, [first]: 1, [next[0].town]: 1 });
  expect(actor.moves_left).toBe(2);
});

test("348: reversed Mongol insertion order still leaves the second affordable 北國奧援 III target", () => {
  const { game, actor, other } = setup(["liberals", "北京"], ["mongol", "太原"]);
  actor.organizations.莫斯科 = 1;
  actor.hand = [game._make_support_card("北國奧援"), game._starter_card("追隨者"), game._starter_card("樂捐者")];
  other.organizations = { 天津: 1, 石家莊: 1, 承德: 1 };
  expect(play(game)).toMatchObject({ pending_choice: true, tier: 3 });
  const offered = game.project("a").pending_choice.targets;
  expect(offered).toHaveLength(2);
  expect(choose(game, 0).selected_count).toBe(1);
  expect(game.project("a").pending_choice.targets).toEqual([offered[1]]);
});

test("391: confirming a single 內應間諜 keeps the money mission successful at exactly one play", () => {
  const { game, actor, other } = setup(["taiwan_green", "臺北"], ["red_army", "西安"], "香港抗暴之戰");
  actor.organizations = { 北京: 1 };
  other.organizations = { 天津: 1 };
  actor.hand = [card(game, "內應間諜")];
  expect(play(game).pending_choice).toBe(true);
  expect(game.event_progress.succeeded).toBe(true);
  expect(game.project("a").pending_choice.targets).toMatchObject([{ town: "天津" }]);
  choose(game, 0);
  expect(other.organizations).toEqual({});
  expect(game.event_progress).toMatchObject({ succeeded: true, player_progress: { a: { count: 1 } } });
});

const refill = ["補牌1", "補牌2", "補牌3", "補牌4", "補牌5"];

test.each([
  {
    id: 420, name: "行動預告", uses: 1, phase: "action", bought: ["宣傳家"], extra: "Filler", draw: refill,
    funds: { money: 0, propaganda: 3 }, balance: { money: 0, propaganda: 1 },
  },
  {
    id: 421, name: "行動募資", uses: 2, phase: "end", bought: ["宣傳家"], extra: "Filler", draw: refill,
    funds: { money: 0, propaganda: 3 }, balance: { money: 2, propaganda: 0 },
  },
  {
    id: 422, name: "行動預告", uses: 1, phase: "action", bought: ["宣傳家", "資助者"], extra: "手牌X", draw: ["自訂補牌"],
    funds: { money: 7, propaganda: 8 }, balance: { money: 5, propaganda: 5 },
  },
] as const)("$id: $name projects only purchased candidates and banked rights in $phase", row => {
  const { name, uses, phase, bought, extra, draw, funds, balance } = row;
  const { game, actor } = setup();
  const played = Array<string>(uses).fill(name);
  actor.hand = [...played.map(label => card(game, label)), new Card(extra, "command")];
  actor.deck.draw_pile = draw.map(label => new Card(label, "command"));
  actor.resources = { ...funds };
  for (let i = 0; i < uses; i++) play(game);
  const market = names(game.purchase_area);
  const indices = bought.map(label => market.indexOf(label));
  expect(game.buy_cards(indices)).toMatchObject({ success: true, purchased_cards: bought });
  // The original end-phase fixture starts just before the automatic topdeck drain.
  if (phase === "end") game.turn_phase = "end";
  const view = game.project("a");
  expect(view).toMatchObject({ turn_phase: phase, pending_topdeck_uses: uses, topdeck_candidates_count: bought.length });
  expect(view.players[0]).toMatchObject({ hand: [extra], resources: balance, discard_pile: [...played, ...bought] });
  expect(names(game.turn_log.purchased_cards_this_turn)).toEqual(bought);
  expect(names(actor.deck.draw_pile)).toEqual(draw);
  if (phase === "end") {
    expect(game.advance_turn_phase()).toEqual({ success: true });
    expect(names(actor.hand)).toEqual([extra, bought[0], "補牌5", "補牌4", "補牌3"]);
    expect(game.current_player().id).toBe("b");
  } else {
    expect(game.use_pending_topdeck_right()).toMatchObject({ success: true });
    if (bought.length > 1) {
      expect(game.project("a").pending_choice).toMatchObject({ choice_key: "topdeck_purchased_choice", cards: bought });
      choose(game, 1);
    }
    expect(names(actor.deck.draw_pile)).toEqual([...draw, bought.at(-1)]);
    expect(game.project("a").pending_topdeck_uses).toBe(0);
  }
});

test("1676: Tibet lets Red discard only the third card and keep the first two in order", () => {
  const { game, actor, other: red } = setup(["tibet", "拉薩"]);
  game.current_player_index = 1;
  actor.organizations = { 列城: 1 };
  const hand = [game._starter_card("樂捐者"), game._starter_card("追隨者"), game._starter_card("資助者")];
  red.hand = [...hand];
  game.era_engine.activate_era("tibet");
  game._apply_era_activation_effects(game.era_engine.get_definition("tibet"));
  expect(choose(game, [2], "b")).toMatchObject({
    choice_key: "era_red_discard_to_build_near_target", discarded_cards: ["資助者"], remaining_builds: 1,
  });
  expect(red.hand).toEqual(hand.slice(0, 2));
  expect(red.deck.discard_pile).toEqual([hand[2]]);
});

test("1690: 特別事件 names the source and both zones in its two-card removal prompt", () => {
  const { game, actor } = setup(["red_army", "北京"], ["hong_kong", "香港城"]);
  actor.hand = [card(game, "思想家"), card(game, "宣傳家")];
  actor.deck.discard_pile = [card(game, "資本家"), game._starter_card("樂捐者")];
  game.current_event = { name: "特別事件" };
  game._apply_event_effect({ type: "trash_from_hand_or_discard", count: 2 }, actor);
  expect(game.project("a").pending_choice).toMatchObject({
    type: "multi_card_choice", choice_key: "trash_from_hand_or_discard", count: 2, source_name: "特別事件",
    prompt: "特別事件：請從己方手牌或棄牌堆中移除 2 張牌。",
  });
  expect(choose(game, [1, 2])).toMatchObject({ chosen_cards: ["宣傳家", "資本家"], zones: ["手牌", "棄牌堆"] });
});

test.each([
  {
    id: 1694, reveal: ["宣傳家", "合作談判", "走漏風聲"], firstType: "propaganda",
    market: ["批鬥", "組織經驗甲", "組織經驗丙", "北國奧援", "模仿戰術"],
  },
  { id: 1695, reveal: ["不存在的牌", "思想家"], firstType: "command", market: ["批鬥"] },
])("$id: 地下黨 reveals the purchase deck in draw order without touching the market", ({ reveal, firstType, market }) => {
  const { game, actor } = setup();
  actor.hand = [card(game, "地下黨")];
  actor.resources = { money: 4, propaganda: 4 };
  actor.deck.draw_pile = [new Card("抽牌A", "command"), new Card("抽牌B", "command")];
  game.purchase_area = [...game._static_purchase_cards(), ...market.map(name => card(game, name))];
  game.purchase_deck.draw_pile = reveal.toReversed().map(name => card(game, name));
  game.purchase_deck.discard_pile = [];
  expect(play(game).pending_choice).toBe(true);
  const view = game.project("a");
  expect(view.pending_choice).toMatchObject({ choice_key: "underground_party", cards: reveal });
  expect(view.purchase_area).toHaveLength(6 + market.length);
  expect(view.purchase_area.slice(6)).toEqual(market);
  expect(choose(game, 0).chosen_card).toBe(reveal[0]);
  expect(actor.hand).toMatchObject([{ name: reveal[0], card_type: firstType }]);
  expect(names(actor.deck.draw_pile)).toEqual(["抽牌A", "抽牌B"]);
  expect(actor.resources).toEqual({ money: 4, propaganda: 4 });
});
