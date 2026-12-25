import { expect, test } from "vitest";
import { catalog } from "./catalog.ts";
import { apply } from "./dispatch.ts";
import { DISRUPTION_ONLY_CARD_NAMES, Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function start(faction = "liberals", base = "上海", third = false) {
  const seats: [string, string][] = [["a", "Actor"], ["r", "Red"]];
  if (third) seats.splice(1, 0, ["b", "Other"]);
  const game = new Game(
    seats, "sample_53", { a: faction, b: "taiwan_green", r: "red_army" },
    new GameRandom(42), { a: base, b: "臺北", r: "北京" },
  );
  for (const player of game.players) player.hand = [];
  game.pending_choice = null;
  game.event_modifiers = [];
  game.event_deck.draw_pile.push(game._event_by_name("歲月靜好")!, game._event_by_name("歲月靜好")!);
  game._start_event_phase();
  return game;
}

function card(game: Game, name: string) {
  if (name.endsWith("奧援")) return game._make_support_card(name);
  const def = game.structured_cards.find((c) => c.name === name)!;
  return new Card(name, def.type, { ...def.resources });
}

function play(game: Game) {
  const result = apply(game, "a", { action: "play_card", index: 0, mode: "action" });
  expect(result.success).toBe(true);
  return result;
}

function choose(game: Game, index: number) {
  const result = apply(game, "a", { action: "resolve_choice", index, choice_id: game.pending_choice!.choice_id });
  expect(result.success).toBe(true);
  return result;
}

function advance(game: Game) {
  expect(apply(game, game.current_player().id, { action: "advance" })).toEqual({ success: true });
}

const resources = (money: number, propaganda: number) => ({ money, propaganda });

function market(faction: string, base: string, funds: ReturnType<typeof resources>) {
  const game = start(faction, base);
  game.players[0].resources = { ...funds };
  game.turn_phase = "end";
  game.current_event = game._event_by_name("全國人大召開");
  game.event_progress = game._new_event_progress(game.current_event);
  return game;
}

test.each([
  ["hong_kong", "倫敦", "國際線", resources(3, 2), resources(3, 2)],
  ["falun_gong", "紐約", "華文傳媒", resources(3, 2), resources(3, 2)],
  ["hong_kong", "倫敦", "國際線", resources(9, 5), resources(0, 5)],
  ["liberals", "上海", null, resources(9, 9), resources(0, 5)],
] as const)("%s in %s: 思想家 payment and credit with %s and %j", (faction, base, ability, funds, payment) => {
  const game = market(faction, base, funds);
  const view = game.project("a");
  expect(view.purchase_payment_policy).toEqual({
    type: "propaganda_then_money_shortfall", active: !!ability, ability_name: ability,
    eligible_cost: "propaganda", allocation_scope: "batch",
  });
  expect(view.purchase_area_costs[1]).toEqual(resources(0, 5));
  expect(view.purchase_area_payments[1]).toEqual(payment);
  expect(view.purchase_area_affordable[1]).toBe(true);
  expect(apply(game, "a", { action: "buy_card", index: 1 })).toEqual({ success: true, purchased_cards: ["思想家"], payment });
  expect(game.players[0].resources).toEqual(resources(funds.money - payment.money, funds.propaganda - payment.propaganda));
  const triggers = Number(payment.money > 0);
  expect(game.action_log.filter((line) => line.includes(`triggered ${ability}`))).toHaveLength(triggers);
  expect(game.event_progress.player_progress.a.count).toBe(triggers);
});

test.each([
  ["倫敦", resources(2, 2), [1]],
  ["倫敦", resources(5, 2), [0, 1]],
  ["香港城", resources(5, 0), [1]],
  ["臺北", resources(5, 0), [1]],
] as const)("%s: insufficient payment with %j for slots %j changes nothing", (base, funds, indices) => {
  const game = market("hong_kong", base === "臺北" ? "倫敦" : base, funds);
  if (base === "臺北") {
    expect(game.project("a").purchase_payment_policy.active).toBe(true);
    game._open_hong_kong_base_relocation_window();
    expect(apply(game, "a", { action: "relocate_base", town: base }).success).toBe(true);
  }
  const view = game.project("a");
  expect(view.purchase_payment_policy.active).toBe(base === "倫敦");
  if (indices.length === 1) expect(view.purchase_area_affordable[1]).toBe(false);
  else expect(view.purchase_area_affordable.slice(0, 2)).toEqual([true, true]);
  const before = snapshot(game);
  expect(apply(game, "a", { action: "buy_cards", indices: [...indices] })).toEqual({ error: "Not enough resources" });
  expect(snapshot(game)).toEqual(before);
});

test("華文傳媒 with no propaganda: batch debit equals both projected payments; exhausted supply survives restore", () => {
  let game = market("falun_gong", "紐約", resources(9, 0));
  game.static_purchase_supply.宣傳家 = 1;
  const view = game.project("a");
  expect(view.purchase_area_costs[0]).toEqual(resources(0, 3));
  expect(view.purchase_area_payments.slice(0, 2)).toEqual([resources(3, 0), resources(5, 0)]);
  expect(view.purchase_area_affordable.slice(0, 2)).toEqual([true, true]);
  const [first, second] = view.purchase_area_payments;
  expect(apply(game, "a", { action: "buy_cards", indices: [0, 1] })).toEqual({
    success: true, purchased_cards: ["宣傳家", "思想家"],
    payment: resources(first.money + second.money, first.propaganda + second.propaganda),
  });
  game = restore(snapshot(game));
  expect(game.players[0].resources).toEqual(resources(1, 0));
  expect(game.static_purchase_supply.宣傳家).toBe(0);
  const before = snapshot(game);
  expect(game.buy_cards([1, 0])).toEqual({ error: "Static purchase card is out of supply" });
  expect(snapshot(game)).toEqual(before);
});

test.each([
  ["宣傳家", 1, 3, 3], ["思想建設", 6, 2, 1],
] as const)("國際線 allocates three propaganda only once across 宣傳家 and %s", (name, slot, money, extra) => {
  const payment = resources(money, 3);
  const game = market("hong_kong", "倫敦", payment);
  game.purchase_area[slot] = card(game, name);
  const actor = game.players[0];
  expect(game._allocate_purchase_payments(actor, [game.purchase_area[0], game.purchase_area[slot]])).toMatchObject({
    payments: [resources(0, 3), resources(money, 0)], substitution_money: [0, extra],
  });
  expect(game.buy_cards([0, slot])).toEqual({ success: true, purchased_cards: ["宣傳家", name], payment });
  expect(actor.resources).toEqual(resources(0, 0));
  expect(game.action_log.filter((line) => line.includes("triggered 國際線"))).toHaveLength(1);
  expect(game.event_progress.player_progress.a.count).toBe(1);
});

test.each([
  ["混合費用宣傳牌", "propaganda", resources(2, 3), resources(4, 1), 2],
  ["思想建設", "command", resources(1, 1), resources(2, 0), 1],
] as const)("%s keeps its original money cost and substitutes only missing propaganda", (name, type, cost, payment, extra) => {
  const game = market("hong_kong", "倫敦", payment);
  if (name === "混合費用宣傳牌") game.structured_cards = [...game.structured_cards, { name, type, cost }];
  game.purchase_area[6] = card(game, name);
  const actor = game.players[0];
  expect(game.project("a").purchase_area_costs[6]).toEqual(cost);
  expect(game._allocate_purchase_payments(actor, [game.purchase_area[6]])).toMatchObject({
    success: true, payments: [payment], payment, substitution_money: [extra],
  });
  expect(game.buy_card(6)).toEqual({ success: true, purchased_cards: [name], payment });
  expect(actor.resources).toEqual(resources(0, 0));
});

test("only 分神 and 內鬥 are disruption-only and both have permanent supply slots", () => {
  const game = start();
  expect(DISRUPTION_ONLY_CARD_NAMES).toEqual(new Set(["分神", "內鬥"]));
  expect(game.purchase_area.slice(4, 6).map((c) => c.name)).toEqual(["分神", "內鬥"]);
  for (const name of DISRUPTION_ONLY_CARD_NAMES) expect(game.static_purchase_supply[name]).toBeGreaterThan(0);
});

// The original proof route offers only five random slots. The printed card includes all six static slots too.
test.each(["printed card", "random slots only"])("企業人脈: %s preserves slot order, labels and existing moves", (mode) => {
  const game = start("tibet_dehradun", "德拉敦");
  const actor = game.players[0];
  actor.moves_left = 4;
  const random = ["合作談判", "交通經驗乙", "模仿戰術", "資本家"];
  game.purchase_area.splice(6, 5, ...random.map((name) => card(game, name)), new Card("填充D", "command"));
  const names = ["宣傳家", "思想家", "資助者", "資本家", "分神", "內鬥", ...random, "填充D"];
  const startIndex = mode === "printed card" ? 0 : 6;
  if (startIndex === 0) {
    actor.hand = [card(game, "企業人脈")];
    expect(play(game).pending_choice).toBe(true);
  } else {
    game.effect_engine.execute({ type: "use_purchase_area_card", prefer_random_market: true }, actor, game);
  }
  const view = game.project("a");
  expect(view.players[0]).toMatchObject({ moves_left: 4, hand: [], resources: resources(0, 0) });
  expect(view.purchase_area).toEqual(names);
  expect(view.pending_choice).toMatchObject({
    type: "card_choice", choice_key: "use_purchase_area_card", player_id: "a", source_name: "企業人脈",
    prompt: "企業人脈：選擇購買區正面朝上的 1 張牌，視同打出該牌。",
    cards: names.slice(startIndex).map((name, i) => ({ name, zone: "purchase_area", zone_label: `購買區槽位 ${i + 1}` })),
  });
  expect(game.pending_choice!.cards.map((c: { purchase_index: number }) => c.purchase_index))
    .toEqual(names.slice(startIndex).map((_, i) => i + startIndex));
  expect(choose(game, 7 - startIndex)).toMatchObject({ chosen_card: "交通經驗乙", purchase_index: 7 });
  expect(actor.moves_left).toBe(8);
  expect(game.purchase_area.map((c) => c.name)).toEqual(names);
});

test("任意牆內 bases follow map rulers, not every town where Red can develop", () => {
  const game = start();
  const expected = Object.entries(catalog.map.towns)
    .filter(([, data]) => data.ruler.includes("紅軍") && data.camp.some((camp) => camp === "紅軍"))
    .map(([name]) => name).sort();
  const towns = game._base_option_to_towns({ id: "red_army", bases: ["任意牆內"] }, "任意牆內");
  expect(towns).toEqual(expected);
  expect(towns).toEqual(expect.arrayContaining(["北京", "香港城"]));
  expect(towns).not.toContain("沖繩");
});

test("two hits remove only the Beijing piece: Mongolia can enter now, Red can rebuild next turn", () => {
  const game = start("mongol", "烏蘭巴托");
  const [actor, red] = game.players;
  actor.organizations.張家口 = 1;
  actor.moves_left = 3;
  const hit = () => game.dissolve_organization(actor, red, "北京");
  const first = { success: true, actual_owner: red.name, shared_target: false, red_base_hit: true, red_base_destroyed: false };
  const intact = game.project("a");
  expect(intact.red_army_base_build_blocks).toEqual([]);
  expect(intact.players[1].orgs).toEqual({ 北京: 1 });
  expect(hit()).toEqual(first);
  expect(red.organizations).toEqual({ 北京: 1 });
  expect(game.turn_log.red_army_base_build_blocks).toEqual([]);
  expect(hit()).toEqual({ ...first, red_base_destroyed: true });
  const destroyed = game.project("a");
  expect(destroyed.red_army_base_build_blocks).toEqual(["北京"]);
  expect(destroyed.players[0]).toMatchObject({ moves_left: 3, orgs: { 烏蘭巴托: 1, 張家口: 1 } });
  expect(destroyed.players[1].base).toBe("北京");
  expect(destroyed.players[1].orgs).toEqual({});
  expect(game.can_faction_develop_in_town("red_army", "北京")).toBe(false);
  expect(game._place_organization(red, "北京", true, false)).toBe(false);

  const moved = restore(snapshot(game));
  expect(apply(moved, "a", { action: "move", from: "張家口", to: "北京", mode: "rail" })).toEqual({ success: true });
  expect(moved.players[0].organizations).toEqual({ 烏蘭巴托: 1, 北京: 1 });
  expect(moved.players[0].moves_left).toBe(2);

  advance(game);
  expect(game.current_player()).toBe(red);
  expect(game.project("r").red_army_base_build_blocks).toEqual([]);
  expect(game.can_faction_develop_in_town("red_army", "北京")).toBe(true);
  expect(game._place_organization(red, "北京")).toBe(true);
  expect(red).toMatchObject({ base: "北京", organizations: { 北京: 1 } });
});

test.each(["different attackers", "different turns"])("Beijing hits do not stack across %s", (split) => {
  const game = start("liberals", "上海", true);
  const [actor, other, red] = game.players;
  const singleHit = { success: true, red_base_hit: true, red_base_destroyed: false };
  expect(game.dissolve_organization(actor, red, "北京")).toMatchObject(singleHit);
  if (split === "different turns") {
    for (const _ of game.players) advance(game);
    expect(game.current_player()).toBe(actor);
  }
  const attacker = split === "different turns" ? actor : other;
  expect(game.dissolve_organization(attacker, red, "北京")).toMatchObject(singleHit);
  expect(red.organizations).toEqual({ 北京: 1 });
  expect(game.turn_log.red_army_base_build_blocks).toEqual([]);
  expect(game.can_faction_develop_in_town("red_army", "北京")).toBe(true);
});

test("北國 I excludes an adjacent base and rejects a forged sacrifice", () => {
  const game = start("liberals", "香港城");
  const [actor, red] = game.players;
  actor.organizations.承德 = 1;
  red.organizations = { 天津: 1, 九龍城: 1 };
  actor.hand = [card(game, "北國奧援")];
  expect(play(game).tier).toBe(1);
  const choice = game.pending_choice!;
  expect(choice).toMatchObject({ step: "sacrifice_town", towns: [{ town: "承德" }] });
  expect(game._resolve_support_interaction_result(actor, { town: "香港城" }, choice))
    .toEqual({ error: "Base organization cannot be sacrificed" });
  expect(actor.organizations).toEqual({ 香港城: 1, 承德: 1 });
});

test("legacy dissolve pays no sacrifice when only a protected non-Red base is in range", () => {
  const game = start("liberals", "香港城", true);
  const [actor, other] = game.players;
  actor.organizations.承德 = 1;
  other.base = "天津";
  other.organizations = { 天津: 1 };
  const result = game.effect_engine.execute(
    { type: "dissolve", range: 1, requires_self_sacrifice: true }, actor, game, { target_player_id: other.id },
  );
  expect(result).toEqual({ no_target: true });
  expect(actor.organizations).toEqual({ 香港城: 1, 承德: 1 });
  expect(other.organizations).toEqual({ 天津: 1 });
});

test("one 北國 III can select Beijing twice, even after restoring the first pick", () => {
  let game = start("mongol", "烏蘭巴托");
  game.players[0].organizations.天津 = 1;
  game.players[0].hand = [card(game, "北國奧援")];
  expect(play(game)).toMatchObject({ tier: 3, pending_choice: true });
  const beijing = [{ player_id: "r", town: "北京" }];
  expect(game.project("a").pending_choice.targets).toMatchObject(beijing);
  expect(choose(game, 0).pending_choice).toBe(true);
  game = restore(snapshot(game));
  expect(game.players[1].organizations).toEqual({ 北京: 1 });
  expect(game.turn_log.red_army_base_dissolves).toEqual({});
  expect(game.project("a").pending_choice.targets).toMatchObject(beijing);
  expect(choose(game, 0).target_count).toBe(2);
  expect(game.pending_choice).toBeNull();
  expect(game.players[1].base).toBe("北京");
  expect(game.players[1].organizations).toEqual({});
  expect(game.turn_log.red_army_base_build_blocks).toEqual(["北京"]);
  expect(game.action_log.filter((line) => line.includes("成功瓦解北京紅軍根據地"))).toHaveLength(2);
});

test("structured actions retain effects and both ignore-distance builds print the inner fallback", () => {
  const definitions = new Map(catalog.structured_action.cards.map((c) => [c.name, c.effect]));
  for (const name of ["企業人脈", "產業滲透", "企畫遊說", "行動募資", "點燃熱情", "樹立信心", "凝聚共識", "擴大戰果", "爆料黑幕", "乘勝追擊"]) {
    expect(definitions.get(name)?.length, name).toBeGreaterThan(0);
  }
  for (const name of ["思想家", "組織經驗甲"]) {
    expect(definitions.get(name), name).toContainEqual(expect.objectContaining({ type: "build", inner_fallback_range: 1 }));
  }
});

test("a build ban projects the reason on each build card but not 資助者", () => {
  const game = start();
  game.players[0].hand = ["宣傳家", "思想家", "組織經驗丙", "組織經驗乙", "組織經驗甲", "資助者"].map((name) => card(game, name));
  game.event_modifiers = [{ type: "restrict_build", remaining_turns: 1 }];
  const blocked = { playable: false, reason: "目前沒有城鎮可以建立組織。", no_legal_build_town: true };
  expect(game.project("a").players[0].hand_action_legality).toEqual([...Array(5).fill(blocked), { playable: true }]);
});

function towns(game: Game): string[] {
  return game.project("a").pending_choice.towns.map((entry: { town: string }) => entry.town);
}

test("moving 桃園 → 新竹 between builds refreshes both projected towns and the accepted index", () => {
  let game = start("taiwan_green", "臺北");
  const actor = game.players[0];
  actor.hand = [card(game, "組織經驗丙"), card(game, "組織經驗乙")];
  actor.moves_left = 10;
  play(game);
  play(game);
  expect(game.project("a").pending_choice).toMatchObject({ choice_key: "card_build_organization", remaining_builds: 3 });
  expect(towns(game)).toEqual(["基隆", "新北", "桃園"]);
  choose(game, towns(game).indexOf("桃園"));
  expect(actor.organizations).toEqual({ 臺北: 1, 桃園: 1 });
  expect(towns(game)).toContain("宜蘭");
  expect(apply(game, "a", { action: "move", from: "桃園", to: "新竹", mode: "rail" })).toEqual({ success: true });
  expect(actor.organizations).toEqual({ 臺北: 1, 新竹: 1 });
  const live = towns(game);
  expect(live).toEqual(["基隆", "新北", "桃園", "苗栗"]);
  game = restore(snapshot(game));
  choose(game, live.indexOf("苗栗"));
  expect(game.players[0].organizations).toEqual({ 臺北: 1, 新竹: 1, 苗栗: 1 });
  expect(game.project("a").pending_choice.remaining_builds).toBe(1);
});

test("an enemy in 新竹 blocks movement with a point available and is omitted from 桃園 builds", () => {
  const game = start("taiwan_green", "臺北");
  const [actor, red] = game.players;
  actor.organizations = { 桃園: 1 };
  actor.moves_left = 1;
  actor.hand = [card(game, "宣傳家")];
  red.organizations = { 新竹: 1 };
  const before = snapshot(game);
  expect(apply(game, "a", { action: "move", from: "桃園", to: "新竹", mode: "rail" }))
    .toEqual({ error: "Cannot move into occupied town" });
  expect(snapshot(game)).toEqual(before);
  play(game);
  expect(towns(game)).toEqual(["宜蘭", "新北", "臺北"]);
});

test.each([
  [0, "東沙", "觀塘", { success: true }, { 臺北: 1, 觀塘: 1 }, 3],
  [1, "沖繩", "福岡", { error: "Red Army organization cannot leave Red Army development space" }, { 北京: 1, 沖繩: 1 }, 5],
] as const)("seat %i road move %s → %s: only Red is bound by development space", (seat, from, to, result, orgs, left) => {
  const game = start("taiwan_green", "臺北");
  game.current_player_index = seat;
  const actor = game.current_player();
  actor.organizations[from] = 1;
  actor.moves_left = 5;
  expect(game.can_faction_develop_in_town(actor.faction_id, to)).toBe(false);
  expect(apply(game, actor.id, { action: "move", from, to, mode: "road" })).toEqual(result);
  expect(actor.organizations).toEqual(orgs);
  expect(actor.moves_left).toBe(left);
});

test.each([
  ["思想家", "liberals", true, true],
  ["思想家", "liberals", true, false],
  ["東洋奧援", "liberals", true, false],
  ["東洋奧援", "liberals", false, false],
  ["思想家", "kazakh", true, false],
  ["東洋奧援", "kazakh", true, false],
] as const)("%s for %s: rebels era %s, 思想建設 bonus %s", (name, faction, active, bonus) => {
  const game = start(faction, faction === "liberals" ? "上海" : "烏魯木齊");
  const actor = game.players[0];
  if (active) expect(game.era_engine.activate_era("rebels")).toBe(true);
  if (name === "東洋奧援") actor.organizations.東京 = 1;
  actor.hand = [card(game, name)];
  if (bonus) {
    actor.hand.unshift(card(game, "思想建設"));
    play(game);
    expect(actor.build_range_bonus).toBe(1);
  }
  const result = play(game);
  if (name === "東洋奧援") expect(result.tier).toBe(3);
  const offered = towns(game);
  const inner = offered.filter((town) => catalog.townsByRuler.紅軍.includes(town));
  if (name === "東洋奧援") expect(offered).toEqual(inner);
  if (faction === "kazakh") expect(inner).toContain("伊寧");
  else if (!active) expect(inner).toContain("南昌");
  else expect(inner).toEqual(bonus ? ["南京", "南昌", "合肥", "徐州", "杭州", "溫州", "青島"] : ["南京", "杭州"]);
});

test("after the Red handoff both seats see the rebels notification and complete pinned explanation", () => {
  const game = start();
  game.players[0].organizations = { 上海: 1, 南京: 1, 杭州: 1, 南昌: 1 };
  advance(game);
  advance(game);
  for (const { id } of game.players) {
    const view = game.project(id);
    expect(view.era_notification).toMatchObject({ id: "rebels" });
    expect(view.active_era_details).toContainEqual(expect.objectContaining({
      id: "rebels", name: "[反賊]公知世代的終結", duration_text: "持續至遊戲結束",
      trigger_text: expect.stringContaining("至少4個有效組織"),
      success_text: expect.stringContaining("無法再無視距離建立牆內組織"),
      fail_text: expect.stringContaining("至少3個組織，則當回合可再抽1張牌"),
    }));
  }
});
