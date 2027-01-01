import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { LobbyService } from "../room/lobby.ts";
import { buildPresentation } from "../room/presentation.ts";
import { Session } from "../room/session.ts";
import { catalog } from "./catalog.ts";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

const bases: Record<string, string> = {
  hong_kong: "香港城", red_army: "北京", taiwan_green: "臺北", aomen: "澳門", hakka: "梅州",
  gender_revolution: "上海", liberals: "南京", tibet_dehradun: "德拉敦",
};

function pinEvent(game: Game, name: string) {
  game.pending_choice = null;
  game.event_modifiers = [];
  game.event_deck.draw_pile = [game._event_by_name("歲月靜好")!, game._event_by_name(name)!];
  game._start_event_phase();
}

function setup(factions: Record<string, string> = { h: "hong_kong", r: "red_army" }, event = "歲月靜好", mode = "sample_53") {
  const ids = Object.keys(factions);
  const game = new Game(ids.map(id => [id, id.toUpperCase()]), mode, factions, new GameRandom(42),
    Object.fromEntries(ids.map(id => [id, bases[factions[id]]])));
  game.current_player_index = game.round_start_player_index = 0;
  for (const p of game.players) {
    p.hand = [];
    p.deck.draw_pile = [];
    p.deck.discard_pile = [];
  }
  pinEvent(game, event);
  return game;
}

function card(name: string) {
  const cards: Game["structured_cards"] = catalog.structured_action.cards;
  const def = cards.find(c => c.name === name);
  return new Card(name, def?.type ?? "command", { ...def?.resources });
}

function choose(game: Game, id: string, index: number | number[]) {
  const choice_id = game.project(id).pending_choice.choice_id;
  const result = apply(game, id, { action: "resolve_choice", choice_id, index });
  expect(result).toMatchObject({ success: true });
  return result;
}

test("814–817, 819–820, 822, 826–829, 847: sharing grants access, not ownership or region credit", () => {
  const game = setup({ h: "hong_kong", m: "aomen", r: "red_army" });
  const [hk, macau] = game.players;
  for (const [town, owner, blocked] of [
    ["香港城", hk, false], ["澳門", macau, false], ["北京", null, true], ["天津", null, false],
  ] as const) {
    expect(game._shared_origin_owner(hk, town)).toBe(owner);
    expect(game._shared_org_count(hk, town)).toBe(owner ? 1 : 0);
    expect(game._town_has_shared_org_access(hk, town)).toBe(owner !== null);
    expect(game._town_blocks_movement_for_player(hk, town)).toBe(blocked);
  }
  expect(new Set(game._organization_towns_for_player(hk))).toEqual(new Set(["香港城", "澳門"]));
  const view = game.project("h");
  expect(view.map.towns).toEqual({
    香港城: [{ player: "H", count: 1, faction: "hong_kong" }], 澳門: [{ player: "M", count: 1, faction: "aomen" }],
    北京: [{ player: "R", count: 1, faction: "red_army" }],
  });
  expect(view.map.shared_access).toEqual({ 澳門: ["hong_kong"], 香港城: ["aomen"] });
  expect(view.players[0].organization_counts.total).toBe(1);
  hk.organizations.倫敦 = 1;
  expect(game._player_ruler_organization_counts(hk)).toEqual({ 紅軍: 2, 英美: 1 });
  expect(game._player_ruler_presence(hk)).toEqual(new Set(["紅軍", "英美"]));
  expect(game._player_region_org_count(hk, "china")).toBe(1);
  expect(game._player_requirement_org_count(hk, { region: "china" })).toBe(1);
  expect(game._player_requirement_org_count(hk, { ruler: "英美" })).toBe(1);
  expect(game._player_requirement_org_count(hk, {})).toBe(0);
});

test.each([[1, 0], [3, 2], [0, 8], [2, 3]])("966–967, 970–971: Taiwan owns %i inside and %i outside", (inside_wall, outside_wall) => {
  const game = setup({ t: "taiwan_green", r: "red_army" });
  const [tw, red] = game.players;
  const eligible = (region: string) => game._towns_for_region_alias(region).filter(t => game.can_faction_develop_in_town(tw.faction_id, t));
  const outside = eligible("taiwan");
  tw.base = outside[0];
  const towns = [...eligible("china").slice(0, inside_wall), ...outside.slice(0, outside_wall)];
  tw.organizations = Object.fromEntries(towns.map(t => [t, 1]));
  red.organizations = outside_wall ? {} : { 臺北: 1 };
  game._check_era_trigger();
  const view = game.project("t");
  const [owner, opponent] = view.players;
  expect(owner.base).toBe("南投");
  expect(Object.keys(owner.orgs)).toEqual([
    ...["上海", "北京", "南京"].slice(0, inside_wall),
    ...["南投", "嘉義", "基隆", "宜蘭", "屏東", "彰化", "新北", "新竹"].slice(0, outside_wall),
  ]);
  expect(owner.organization_counts).toEqual({ total: inside_wall + outside_wall, inside_wall, outside_wall });
  if (!outside_wall) expect(opponent.organization_counts).toEqual({ total: 1, inside_wall: 0, outside_wall: 1 });
  expect(view.active_eras).not.toContain("taiwan");
});

test.each([
  ["taiwan_green", "hakka", "taiwan", 0, 7], ["gender_revolution", "taiwan_green", "rebels", 3, 4],
] as const)("968–969: %s cannot count %s's shared towns toward %s", (faction, ally, era, own, threshold) => {
  const game = setup({ a: faction, b: ally, r: "red_army" });
  const [a, b] = game.players;
  const towns = ["上海", "南京", "天津", "南寧", "廣州", "武漢", "深圳"].slice(0, threshold);
  a.organizations = Object.fromEntries(towns.slice(0, own).map(t => [t, 1]));
  b.organizations = Object.fromEntries(towns.slice(own).map(t => [t, 1]));
  expect(game._organization_towns_for_player(a)).toHaveLength(threshold);
  expect(game.project("a").players[0].organization_counts).toEqual({ total: own, inside_wall: own, outside_wall: 0 });
  const trigger = game.era_engine.get_definition(era).trigger;
  expect(game._evaluate_era_trigger(trigger)).toBe(false);
  Object.assign(a.organizations, b.organizations);
  b.organizations = {};
  expect(game._evaluate_era_trigger(trigger)).toBe(true);
});

test("848–849, M1: ten pieces in one town trigger Hong Kong; only Red's turn ticks the era", () => {
  const game = setup({ r: "red_army", h: "hong_kong" });
  expect(game.project("r")).toMatchObject({ my_era_stage: null, active_era_details: [], era_notification: null });
  expect(game._towns_for_region_alias("hong_kong")[0]).toBe("三亞");
  game.players[1].organizations = { 三亞: 10 };
  game._check_era_trigger();
  for (const [seat, turn, remaining] of [["r", 1, 2], ["h", 1, 1], ["r", 2, 1]] as const) {
    const stage = { id: "hong_kong", remaining, duration: { type: "turns", value: 2 } };
    expect(game.project("h")).toMatchObject({ current_player_id: seat, turn, active_eras: ["hong_kong"],
      active_era_details: [stage], my_era_stage: { ...stage, active: true, achieved: true }, era_notification: stage });
    expect(game.project("r").my_era_stage).toBeNull();
    if (turn === 1) expect(game.advance_turn_phase()).toEqual({ success: true });
  }
});

test.each([
  ["road", 210, "0d9797ab5921989d0ec2da6a6fb5fd89049e2a62dbde8e9f6899b0dd612e4a05"],
  ["rail", 303, "12fb9dcb4755b700f003bea33cc386fabb93044de4a46c80187436532061d43e"],
] as const)("1175: every %s edge has an endpoint and a reverse edge", (mode, count, digest) => {
  const towns: Record<string, { road: string[]; rail: string[] }> = catalog.map.towns;
  const edges = new Set<string>();
  for (const [from, town] of Object.entries(towns)) for (const to of town[mode]) {
    expect(towns[to]?.[mode], `${from} → ${to}`).toContain(from);
    edges.add([from, to].sort().join("::"));
  }
  expect(edges.size).toBe(count);
  expect(createHash("sha256").update([...edges].sort().join("\n")).digest("hex")).toBe(digest);
});

test.each([
  ["red_army", "桂林", "廣州"], ["red_army", "南寧", "廣州"], ["red_army", "廈門", "金門"], ["taiwan_green", "廈門", "金門"],
])("1178: %s can build from %s to %s in one step", (faction, origin, town) => {
  const game = setup({ r: "red_army", t: "taiwan_green" });
  const actor = game.players.find(p => p.faction_id === faction)!;
  actor.organizations = { [origin]: 1 };
  expect(game.can_faction_develop_in_town(faction, town)).toBe(true);
  expect(game._towns_within_steps([origin], 1).has(town)).toBe(true);
  expect(game._card_build_town_choices(actor, { range: 1 })).toContainEqual({ town });
});

test.each(["sample_53", "all_cards"])("852, 932, 1320–1322: %s pool and eleven parallel market slots", mode => {
  const game = setup({ a: "tibet_dehradun", r: "red_army" }, "歲月靜好", mode);
  const fixed = ["宣傳家", "思想家", "資助者", "資本家", "分神", "內鬥"];
  expect(game.project("a").purchase_area.slice(0, 6)).toEqual(fixed);
  const pool = [...game.purchase_deck.draw_pile, ...game.purchase_area.slice(6)];
  const counts: Record<string, number> = {};
  for (const c of pool) counts[c.card_type] = (counts[c.card_type] ?? 0) + 1;
  if (mode === "sample_53") expect([pool.length, counts.support, pool.length - counts.support]).toEqual([53, 18, 35]);
  else expect(counts).toEqual({ support: 64, command: 68, spy: 24, money: 20, armed: 16, transport: 15, propaganda_special: 15, purge: 12, organization: 11 });

  game.players[0].resources = { money: 3, propaganda: 3 };
  game.purchase_deck.draw_pile = [card("extra"), card("B"), card("A"), card("不存在的牌"), card("思想家"), game._make_support_card("印度奧援")];
  game.purchase_area = game._initial_purchase_area();
  const costs = [
    [0, 3], [0, 5], [2, 1], [3, 2], [0, 0], [0, 0], [1, 2], [0, 5], [0, 0], [0, 0], [0, 0],
  ].map(([money, propaganda]) => ({ money, propaganda }));
  expect(game.project("a")).toMatchObject({ purchase_area: [...fixed, "印度奧援", "思想家", "不存在的牌", "A", "B"],
    purchase_area_costs: costs, purchase_area_payments: costs, purchase_area_affordable: costs.map(c => c.money <= 3 && c.propaganda <= 3) });
  expect(game.purchase_deck.draw_pile).toMatchObject([{ name: "extra" }]);
});

test("897: custom hand is private; both discards and public log entries agree", () => {
  const game = setup({ t: "taiwan_green", r: "red_army" });
  const [tw, red] = game.players;
  tw.organizations = { 臺北: 2 };
  tw.resources = { money: 8, propaganda: 6 };
  tw.hand = [card("宣傳家"), game._make_support_card("印度奧援"), card("未知牌")];
  tw.deck.discard_pile = [game._make_support_card("東洋奧援")];
  red.deck.discard_pile = [card("未知紅軍牌")];
  game.action_log = ["1", "記錄"];
  game._action_log_visibility = [null, null];
  for (const id of ["t", "r"]) {
    const view = game.project(id);
    expect(view.action_log).toEqual(["1", "記錄"]);
    expect(view.players[0]).toMatchObject({ orgs: { 臺北: 2 }, resources: { money: 8, propaganda: 6 } });
    expect(view.players.map(p => p.discard_pile)).toEqual([["東洋奧援"], ["未知紅軍牌"]]);
    expect(view.players[0].hand).toEqual(id === "t" ? ["宣傳家", "印度奧援", "未知牌"] : Array(3).fill("未知手牌"));
  }
  expect(game.project("t").players[0].hand_variants[1]).toMatchObject({ support_region: "印度" });
});

function relocation(game: Game, id: string | null, open = id !== null) {
  for (const p of game.players) expect(game.project(p.id)).toMatchObject({
    hk_free_base_relocation: open, hk_base_relocation_player_id: id,
  });
}

test.each([false, true])("905–906, 911, 916–918: finish all discards before relocation (Red in middle: %s)", middle => {
  let game = setup(middle ? { h: "hong_kong", r: "red_army", t: "taiwan_green" } : { h: "hong_kong", t: "taiwan_green", r: "red_army" }, "香港抗暴之戰");
  for (const p of game.players) p.hand = [card(p.name)];
  const last = game.players[2].id;
  relocation(game, null);
  for (const p of game.players) {
    expect(game.current_player()).toBe(p);
    expect(game.event_progress.settled).toBe(false);
    expect(game.advance_turn_phase()).toEqual(p.id === last ? { success: true, pending_choice: true } : { success: true });
  }
  for (const id of ["h", "t"]) {
    relocation(game, null);
    expect(game.project(id)).toMatchObject({ current_player_id: last, pending_choice: {
      choice_key: "event_discard_self", player_id: id, cards: [id.toUpperCase()],
    } });
    game = restore(snapshot(game));
    choose(game, id, [0]);
  }
  expect(game.pending_choice).toBeNull();
  expect(game.event_progress.settled).toBe(true);
  expect(game.current_player().id).toBe(last);
  for (const p of game.players) expect(p.deck.discard_pile.map(c => c.name)).toEqual(p.id === "r" ? [] : [p.name]);
  relocation(game, "h");
  expect(game.relocate_hong_kong_base("h", "臺北")).toEqual({ error: "Cannot relocate base into occupied town" });
  expect(game.keep_hong_kong_base("r")).toEqual({ error: "Only Hong Kong can decide its base relocation" });
  game = restore(snapshot(game));
  relocation(game, "h");
  if (middle) expect(game.keep_hong_kong_base("h")).toEqual({ success: true, kept: "香港城" });
  else {
    const hk = game.players[0];
    expect(game._player_has_ability(hk, "安全屋")).toBe(true);
    expect(game.relocate_hong_kong_base("h", "倫敦")).toEqual({ success: true, from: "香港城", to: "倫敦", free: true });
    expect(hk).toMatchObject({ base: "倫敦", moves_left: 0 });
    expect(hk.organizations).toEqual({ 倫敦: 1 });
    expect(game._player_has_ability(hk, "國際線")).toBe(true);
    expect(game._player_has_ability(hk, "安全屋")).toBe(false);
  }
  relocation(game, null);
  expect(game.project("h")).toMatchObject({ current_player_id: "h", turn_phase: "action", turn: 2 });
});

test.each([["香港抗暴之戰", true], ["香港抗爭之烈", false]] as const)("902, 917: %s success", (name, opens) => {
  const game = setup(undefined, "香港抗暴之戰");
  game.current_event.name = name;
  game._track_event_progress("play_card_with_money", 1, null, game.players[0]);
  expect(game.advance_turn_phase()).toEqual({ success: true });
  const progress = game.event_progress;
  expect(game.advance_turn_phase()).toEqual(opens ? { success: true, pending_hk_relocation: true } : { success: true });
  expect(progress.status).toBe("success");
  relocation(game, opens ? "h" : null);
  if (opens) {
    expect(game.keep_hong_kong_base("h")).toEqual({ success: true, kept: "香港城" });
    relocation(game, null);
  }
});

test("912, 917, 919: no paid airport relocation, no ambiguous actor or stale window", () => {
  const game = setup();
  const [hk, red] = game.players;
  hk.moves_left = 9;
  expect(game.relocate_hong_kong_base("h", "臺北")).toEqual({ error: "香港抗暴之戰尚未完成結算，沒有免費遷移根據地的機會" });
  expect(hk).toMatchObject({ base: "香港城", organizations: { 香港城: 1 }, moves_left: 9 });
  game._open_hong_kong_base_relocation_window();
  red.faction_id = "hong_kong";
  relocation(game, null, true);
  hk.faction_id = "taiwan_green";
  red.faction_id = "red_army";
  relocation(game, null, true);
  hk.faction_id = "hong_kong";
  relocation(game, "h");
  game._start_event_phase();
  relocation(game, null);
});

test("920: Red dissolves 天津, then Hong Kong alone chooses the era discard", () => {
  const game = setup();
  const [hk, red] = game.players;
  game.current_player_index = 1;
  hk.organizations = { 天津: 1 };
  hk.hand = [new Card("香港目標手牌", "money", { money: 1 }), new Card("香港保留手牌", "propaganda", { propaganda: 1 })];
  red.hand = [card("內應間諜")];
  game._pending_era_activations.push("hong_kong");
  game._continue_era_activation_queue();
  expect(game.project("r").era_notification).toMatchObject({ id: "hong_kong", runtime_effects: { red_suppression: { type: "bonus_discard_on_red_card" } } });
  expect(game.play_card(0, "action", "h").pending_choice).toBe(true);
  expect(game.project("r").pending_choice).toMatchObject({ player_id: "r", targets: [{ player_id: "h", town: "天津" }] });
  expect(choose(game, "r", 0)).toMatchObject({ town: "天津", pending_choice: true });
  expect(hk.organizations).toEqual({});
  expect(game.project("h").pending_choice).toMatchObject({ choice_key: "era_bonus_discard_on_red_card", player_id: "h", cards: ["香港目標手牌", "香港保留手牌"] });
  expect(game.project("r").pending_choice).toMatchObject({ choice_id: null, cards: [] });
  choose(game, "h", 0);
  expect(game.project("h").players[0]).toMatchObject({ hand: ["香港保留手牌"], discard_pile: ["香港目標手牌"] });
});

const presentation = buildPresentation({
  factions: JSON.stringify(catalog.factions), map: JSON.stringify(catalog.map),
  eras: "{}", eraCards: "[]", actionCsv: "", supportCsv: "",
});

test.each([
  ["RHT", "HTR"], ["HRT", "THR"], ["HTR", "HTR"], ["HRTU", "TUHR"], ["HT", "HTR"], ["HTU", "HTUR"], ["URT", "TUR"],
])("1111–1112, 1114: lobby %s opens and settles in order %s", (seats, order) => {
  let game!: Game;
  const lobby = new LobbyService(presentation, start => { game = Session.start(start, presentation, () => {}).game; });
  const post = lobby.handle.bind(lobby);
  const ai_red_army = !seats.includes("R");
  const { game_id, host_id: player_id, resume_token } = post("/create", { name: seats[0], ai_red_army });
  const host = { game_id, player_id, resume_token };
  const picks: Record<string, string> = { H: "hong_kong", T: "taiwan_green", R: "red_army", U: "uyghur_family" };
  for (const name of seats) {
    const seat = name === seats[0] ? host : { game_id, ...post("/join", { game_id, name }) };
    const faction_id = picks[name];
    expect(post("/choose-faction", { ...seat, faction_id, base_name: bases[faction_id] }).success).toBe(true);
    expect(post("/ready", { ...seat, ready: true }).success).toBe(true);
  }
  expect(post("/start", host).success).toBe(true);
  expect(game.players.map(p => p.name)).toEqual(ai_red_army ? [...seats, "AI 紅軍"] : [...seats]);
  if (ai_red_army) expect(game.ai_red_army_player_id).toBe(game.players.at(-1)!.id);
  const u = game.players.find(p => p.name === "U");
  if (u) expect(game.set_base_choice(u.id, "伊斯坦堡")).toEqual({ success: true });
  const start = seats.indexOf(order[0]);
  expect([game.current_player_index, game.round_start_player_index]).toEqual([start, start]);
  pinEvent(game, "重大災難");
  const progress = game.event_progress;
  for (const name of order) {
    const current = game.current_player();
    expect(current.name).toBe(ai_red_army && name === "R" ? "AI 紅軍" : name);
    expect(current.faction_id === "red_army").toBe(name === "R");
    if (current === u) expect(game.set_base_choice(u.id, "慕尼黑").error).toBeTruthy();
    expect([game.current_player(), game.round_start_player_index, game.turn]).toEqual([current, start, 1]);
    expect(progress.settlement_started || progress.settled).toBe(false);
    expect(game.advance_turn_phase().success).toBe(true);
  }
  expect(progress.settlement_started).toBe(true);
  expect(game.pending_choice).toMatchObject({ choice_key: "event_discard_self", player_id: game.players[start].id });
});

test("1263: repeated, absent and Red ability uses cannot stand in for another participant", () => {
  const game = setup({ t: "taiwan_green", h: "hong_kong", r: "red_army" }, "全國人大召開");
  const [tw, hk, red] = game.players;
  expect(game.project("t").current_event).toMatchObject({ trigger_text: "每位非紅軍玩家各自使用或觸發陣營特殊能力至少 1 次", progress: { required: 2, count: 0 } });
  for (const p of [tw, tw, red, null]) game._track_event_progress("use_faction_ability", 1, null, p);
  expect(game.event_progress).toMatchObject({ count: 1, completed_player_ids: ["t"], succeeded: false });
  game._track_event_progress("use_faction_ability", 1, null, hk);
  expect(game.event_progress).toMatchObject({ count: 2, completed_player_ids: ["t", "h"], succeeded: true });
});

test("1281, 1295: build resolves matching choices twice without earning a premature congress reward", () => {
  const game = setup({ t: "taiwan_green", r: "red_army" }, "全國人大召開");
  const tw = game.players[0];
  tw.hand = [game._starter_card("追隨者")];
  tw.deck.draw_pile = [card("reward")];
  for (const town of ["南寧", "廣州"]) {
    game.effect_engine.execute({ type: "build", range: "ignore_distance", count: 1 }, tw, game, { card_name: "思想家" });
    expect(game.project("t").pending_choice).toMatchObject({ choice_key: "card_build_organization", towns: expect.arrayContaining([{ town }]) });
    expect(apply(game, "t", { action: "build", town })).toMatchObject({ success: true, town });
    expect(game.pending_choice).toBeNull();
    expect(tw.organizations[town]).toBe(1);
  }
  expect(game.turn_log.built_towns).toEqual(["南寧", "廣州"]);
  expect(game.project("t").current_event).toMatchObject({ progress: { count: 0, required: 1, succeeded: false, settled: false, status: "active" } });
  expect(game.project("t").players[0]).toMatchObject({ hand: ["追隨者"], deck_count: 1 });
});

function negotiation() {
  const game = setup({ actor: "liberals", ally: "hong_kong", enemy: "red_army", observer: "taiwan_green" });
  game.players[0].hand = [card("合作談判")];
  for (const p of game.players) p.deck.draw_pile = [card(p.id + "Draw")];
  return game;
}

test.each([null, "actor", "missing"])("1266: reject negotiation with %s before any mutation", target => {
  const game = negotiation();
  const before = snapshot(game);
  expect(game.play_card(0, "action", target)).toEqual({ error: "合作談判必須指定任意一名其他玩家" });
  expect(snapshot(game)).toEqual(before);
});

test("1265, 1267–1268: only the actor and selected enemy draw at a four-seat table", () => {
  const game = negotiation();
  const initial = game.project("actor");
  expect(initial).toMatchObject({ game_phase: "main", turn_phase: "action", current_event: { name: "歲月靜好", status: "idle" }, pending_choice: null });
  expect(initial.players.map(p => p.hand)).toEqual([["合作談判"], [], [], []]);
  expect(game.play_card(0, "action", "enemy")).toEqual({ success: true });
  expect(game.players.map(p => p.hand.map(c => c.name))).toEqual([["actorDraw"], [], ["enemyDraw"], []]);
  expect(game.players.map(p => p.deck.draw_pile.map(c => c.name))).toEqual([[], ["allyDraw"], [], ["observerDraw"]]);
  expect(game.players.map(p => p.resources)).toEqual([2, 0, 0, 0].map(propaganda => ({ money: 0, propaganda })));
  expect(game.project("enemy").players[0].discard_pile).toEqual(["合作談判"]);
});

test("1272: each seat sees only its own card names, variants and legality", () => {
  const game = negotiation();
  const regions = ["印度", "東洋", "英美"];
  for (const [i, region] of regions.entries()) game.players[i + 1].hand = [game._make_support_card(region + "奧援")];
  for (const viewer of game.players) {
    const view = game.project(viewer.id);
    for (const [i, p] of game.players.entries()) {
      const projected = view.players[i];
      if (p === viewer) {
        expect(projected.hand).toEqual([p.hand[0].name]);
        if (i) expect(projected.hand_variants[0]).toMatchObject({ support_region: regions[i - 1] });
        expect(projected.hand_action_legality[0]).toHaveProperty("playable");
      } else {
        expect(projected).toMatchObject({ hand: ["未知手牌"], hand_variants: [null], hand_action_legality: [null] });
      }
    }
  }
});

test.each([
  ["武裝小隊", ["情報網", "領導", "謀劃"], "武裝小隊：從所有手牌中棄掉任1張牌。"],
  ["自訂事件", ["不存在的牌"], "自訂事件：從所有手牌中棄掉任 1 張牌。"],
] as const)("1289–1290: %s asks only the target to discard", (source_name, names, prompt) => {
  const armed = source_name === "武裝小隊";
  const game = setup(armed ? { a: "red_army", b: "liberals" } : { a: "liberals", b: "hong_kong" });
  const [actor, target] = game.players;
  target.hand = names.map(card);
  if (armed) {
    game.effect_engine.execute({ type: "force_discard", count: 1 }, actor, game, { card_name: source_name, target_player_id: "b" });
    expect(game.action_log.at(-1)).toBe("[Turn 1] A used 武裝小隊 to ask B to choose 1 discard(s)");
    expect(game.pending_choice).toMatchObject({ initiator_player_id: "a", initiator_player_name: "A", target_player_name: "B" });
  } else {
    game._set_pending_card_choice(target, "armed_target_discard", target.hand, `${source_name}：從所有手牌中棄掉任 1 張牌。`, { source_name });
  }
  expect(game.project("b").pending_choice).toMatchObject({
    choice_key: "armed_target_discard", player_id: "b", source_name, prompt, cards: names,
  });
  expect(game.project("a").pending_choice).toMatchObject({ choice_id: null, cards: [] });
  choose(game, "b", names.length - 1);
  expect(game.project("b").players[1]).toMatchObject({ hand: names.slice(0, -1), discard_pile: names.slice(-1) });
});

const privateHand = ["PRIVATE-DISCARD-1", "PRIVATE-KEPT", "PRIVATE-DISCARD-2"];

/** Red plays `name` and B is left choosing `count` cards to discard; C only watches. */
function forcedDiscard(name: string, key: string, count: number) {
  const game = setup({ a: "red_army", b: "hong_kong", c: "liberals" });
  const [actor, owner] = game.players;
  owner.organizations = { 天津: 1 };
  owner.hand = privateHand.map(card);
  actor.hand = [name.endsWith("奧援") ? game._make_support_card(name) : card(name)];
  if (key.startsWith("era_")) game.era_engine.activate_era("hong_kong");
  expect(apply(game, "a", { action: "play_card", index: 0, mode: "action", target_player_id: "b" }).error).toBeUndefined();
  // Optional costs and target menus come first.
  for (let step = 0; step < 3 && game.pending_choice?.player_id === "a"; step++) {
    const targets: { id?: string; player_id?: string }[] = game.pending_choice.targets ?? [];
    choose(game, "a", Math.max(0, targets.findIndex(t => (t.player_id ?? t.id) === "b")));
  }
  expect(game.pending_choice).toMatchObject({ type: count > 1 ? "multi_card_choice" : "card_choice", choice_key: key, player_id: "b" });
  return game;
}

/** state(viewer) hides only the candidates; project() also keeps its generic prompt and null ID. */
function expectPrivateDiscard(game: Game, source_name: string) {
  const own = game.state("b").pending_choice!;
  expect(own).toMatchObject({ player_id: "b", source_name, cards: privateHand,
    choice_id: expect.stringMatching(/./), prompt: expect.stringContaining(source_name) });
  for (const id of ["a", "c", "not-a-seat"]) {
    const view = game.state(id);
    expect(view.pending_choice).toEqual({ ...own, cards: [] });
    expect(JSON.stringify(view)).not.toContain("PRIVATE-");
  }
  for (const id of ["a", "c"]) {
    const view = game.project(id);
    expect(view.pending_choice).toEqual({ ...own, cards: [], choice_id: null, prompt: "等待其他玩家完成選擇。" });
    expect(JSON.stringify(view)).not.toContain("PRIVATE-");
  }
  expect(game.project("b").pending_choice).toEqual(own);
  // Redaction never reaches the diagnostic view or the authoritative choice.
  expect(game.state(null).pending_choice).toEqual(own);
  expect(game.pending_choice?.cards).toEqual(game.players[1].hand);
}

test.each([
  ["武裝者", "armed_target_discard", 1],
  ["武裝小隊", "armed_target_discard", 2],
  ["武裝集團", "armed_target_discard", 2],
  ["誘導虛耗", "bait_exhaustion_target_discard", 1],
  ["天方奧援", "tianfang_support_target_discard", 1],
  ["內應間諜", "era_bonus_discard_on_red_card", 1],
] as const)("%s (%s ×%i): candidate hand cards stay private until discarded", (name, key, count) => {
  const game = forcedDiscard(name, key, count);
  expectPrivateDiscard(game, key.startsWith("era_") ? game.era_engine.get_active_era_details()[0].name : name);
  choose(game, "b", count > 1 ? [0, 2] : 0);
  const discarded = [privateHand[0], privateHand[2]].slice(0, count);
  for (const id of ["a", "c"]) for (const view of [game.state(id), game.project(id)]) {
    expect(view.players[1].discard_pile).toEqual(discarded);
    expect(view.players[1].hand).toEqual(Array(3 - count).fill("未知手牌"));
    expect(JSON.stringify(view)).not.toContain("PRIVATE-KEPT");
  }
});

test("a multi-card era discard is private too", () => {
  const game = setup({ a: "red_army", b: "hong_kong", c: "liberals" });
  game.players[1].hand = privateHand.map(card);
  game._start_era_followup_discard_choice({
    era_id: "hong_kong", era_name: "時代", card_name: "內應間諜", discard_count: 2, target_player_id: "b", initiator_player_id: "a",
  });
  expect(game.pending_choice).toMatchObject({ type: "multi_card_choice", choice_key: "era_bonus_discard_on_red_card", count: 2 });
  expectPrivateDiscard(game, "時代");
});

test("state(viewer) still shows an unrelated public card choice to everyone", () => {
  const game = setup({ a: "red_army", b: "hong_kong", c: "liberals" });
  game._set_pending_card_choice(game.players[0], "use_purchase_area_card", [...game.purchase_area], "請從購買區選 1 張牌。", { source_name: "企業人脈" });
  const cards = game.purchase_area.map(c => c.name);
  expect(cards).not.toEqual([]);
  for (const id of ["a", "b", "c", null]) expect(game.state(id).pending_choice).toMatchObject({ cards });
});

test("1294, 1296: recruiting blocks even the otherwise legal 桃園 → 宜蘭 move and all unrelated board actions", () => {
  const game = setup({ t: "taiwan_green", r: "red_army" });
  const [tw, red] = game.players;
  tw.organizations.桃園 = red.organizations.上海 = 1;
  tw.moves_left = 3;
  tw.hand = [card("網羅人才")];
  tw.deck.draw_pile = [card("候選牌")];
  expect(game.project("t").map.legal_organization_moves.桃園.road).toContainEqual({ town: "宜蘭", cost: 1 });
  expect(game.play_card(0, "action").pending_choice).toBe(true);
  const view = game.project("t");
  expect(view.pending_choice).toMatchObject({ type: "card_choice", choice_key: "recruit_talent", player_id: "t",
    prompt: "網羅人才：從己方牌庫任選1張加入手牌，而後將牌庫洗牌。", cards: [{ name: "候選牌" }] });
  expect(view.map.legal_organization_moves).toEqual({});
  const before = snapshot(game);
  const results = [game.build_organization("臺北"), game.build_organization_with_support("臺北", "桃園"),
    game.move_organization("桃園", "宜蘭"), game.dissolve_organization(tw, red, "上海", "faction_action")];
  tw.faction_id = "hong_kong";
  results.push(game.relocate_hong_kong_base("t", "倫敦"));
  tw.faction_id = "taiwan_green";
  for (const result of results) expect(result).toEqual({ error: "請先完成目前的選擇" });
  expect(snapshot(game)).toEqual(before);
  choose(game, "t", 0);
  expect(game.move_organization("桃園", "宜蘭")).toEqual({ success: true });
});

test.each(["僅自己有手牌", "不指定", "不移除", "R", "無手牌"])("誘導虛耗：%s", path => {
  const game = setup();
  const [actor, other] = game.players;
  const bait = card("誘導虛耗");
  actor.hand = [bait];
  if (path !== "無手牌") actor.deck.draw_pile = [card("思想家")];
  if (path === "R" || path === "不指定") other.hand = [card("宣傳家")];
  expect(game.play_card(0, "action").pending_choice).toBe(true);
  expect(game.pending_choice?.choice_key).toBe("optional_trash");
  choose(game, "h", path === "不移除" ? 1 : 0);
  if (path !== "不移除") expect(game.purchase_deck.discard_pile.at(-1)).toBe(bait);
  if (path === "R" || path === "不指定") {
    const targets = game.project("h").pending_choice.targets;
    const labels = targets.map((t: { label: string }) => t.label);
    expect(labels).toEqual(["R", "不指定"]);
    if (path === "不指定") {
      game.pending_choice!.targets.push({ id: actor.id, label: "自己" });
      expect(game.resolve_pending_choice(actor.id, 2)).toMatchObject({ error: "Invalid target choice" });
    }
    choose(game, "h", labels.indexOf(path));
    if (path !== "不指定") {
      const id = "r";
      expect(game.pending_choice).toMatchObject({ choice_key: "bait_exhaustion_target_discard", player_id: id });
      choose(game, id, 0);
    }
  }
  expect(game.pending_choice).toBeNull();
  expect(actor.hand.map(c => c.name)).toEqual(path === "無手牌" ? [] : ["思想家"]);
  expect(actor.deck.discard_pile.map(c => c.name)).toEqual(path === "不移除" ? ["誘導虛耗"] : []);
  expect(other.hand.length).toBe(path === "不指定" ? 1 : 0);
  expect(other.deck.discard_pile.length).toBe(path === "R" ? 1 : 0);
});

test("1350: the reactor sees the intended target, not the actor", () => {
  const game = setup({ a: "hong_kong", b: "taiwan_green", r: "red_army" });
  game.players[0].hand = [card("誘導虛耗")];
  game.players[2].hand = [card("爆料黑幕")];
  expect(game.play_card(0, "action", "b").pending_choice).toBe(true);
  expect(game.project("r").pending_choice).toMatchObject({ type: "reaction_choice", target_player_id: "b", target_player_name: "B" });
});

for (const path of ["領導", "統戰部"]) {
  test.each(["爆料黑幕", "產業滲透", "情報網"])(`1354: private %s reaction to ${path}, decline or cancel`, reaction => {
    for (const index of [0, 1]) {
      const ability = path === "統戰部";
      const game = setup({ a: ability ? "red_army" : "hong_kong", b: "taiwan_green", c: ability ? "hong_kong" : "red_army" });
      const [actor, reactor] = game.players;
      actor.hand = ability ? [] : [card(path)];
      actor.deck.draw_pile = [card("領導")];
      reactor.hand = [card(reaction)];
      const result = ability ? game._activated_faction_action(actor, path) : game.play_card(0, "action");
      expect(result.pending_choice).toBe(true);
      expect(game.project("b").pending_choice).toMatchObject({ type: "reaction_choice", player_id: "b", cards: [{ name: reaction, card_index: 0 }] });
      for (const id of ["a", "c"]) {
        const view = game.project(id);
        expect(view.pending_choice).toMatchObject({ type: "reaction_choice", player_id: "b", cards: [], choice_id: null });
        expect(JSON.stringify(view.pending_choice)).not.toContain(reaction);
        expect(view.players[1].hand).toEqual(["未知手牌"]);
      }
      choose(game, "b", index);
      expect(game.pending_choice?.type).not.toBe("reaction_choice");
      const log = game.action_log.join("\n");
      if (index) expect(log).toContain(`reacted with ${reaction} to cancel`);
      else expect(log).not.toContain("reacted with");
    }
  });
}
