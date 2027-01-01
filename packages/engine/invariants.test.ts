import { expect, test } from "vitest";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card, type Player } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function start(mode = "sample_53") {
  const game = new Game(
    [
      ["a", "Actor"],
      ["b", "Ally"],
      ["r", "Red"],
    ],
    mode,
    { a: "liberals", b: "minyun", r: "red_army" },
    new GameRandom(42),
  );
  expect(apply(game, "a", { action: "set_base", town: "三亞", label: "任意牆內城鎮" }).success).toBe(true);
  expect(apply(game, "b", { action: "set_base", town: "巴黎", label: "巴黎" }).success).toBe(true);
  expect(game.game_phase).toBe("main");
  return game;
}

function card(game: Game, name: string): Card {
  const def = game.structured_cards.find((entry) => entry.name === name)!;
  return new Card(def.name, def.type, { ...def.resources });
}

function reload(game: Game) {
  return restore(JSON.parse(JSON.stringify(snapshot(game))));
}

function play(game: Game, index: number) {
  return apply(game, "a", { action: "play_card", mode: "action", index });
}

function answer(game: Game, player: string, index: number | number[]) {
  return apply(game, player, { action: "resolve_choice", choice_id: game.pending_choice!.choice_id, index });
}

function owned(player: Player) {
  return [...player.hand, ...player.deck.draw_pile, ...player.deck.discard_pile];
}

const ids = (cards: Card[]) => cards.map((c) => c.cardInstanceId);

test("only player projections add a turn ID to the replay state", () => {
  const game = start();
  expect(game.state()).not.toHaveProperty("current_player_id");
  for (const { id } of game.players) {
    expect(game.state(id)).not.toHaveProperty("current_player_id");
    expect(game.project(id)).toMatchObject({ current_player: "Actor", current_player_id: "a" });
  }
});

test("three-player settlement discards only the selected copy, then resumes the next player's choice", () => {
  let game = start("all_cards");
  expect(game.current_event.name).toBe("紅軍權貴出逃");
  for (const id of ["a", "b", "r"]) {
    expect(game.current_player().id).toBe(id);
    expect(apply(game, id, { action: "advance" }).success).toBe(true);
    if (id !== "r") expect(game.pending_choice).toBeNull();
  }
  const hand = game.players[0].hand;
  const first = hand.findIndex((c) => c.name === "樂捐者");
  const last = hand.findLastIndex((c) => c.name === "樂捐者");
  expect(first).toBeGreaterThanOrEqual(0);
  expect(last).toBeGreaterThan(first);
  expect(hand[last].cardInstanceId).not.toBe(hand[first].cardInstanceId);
  expect(game.pending_choice).toMatchObject({ choice_key: "event_discard_self", player_id: "a" });
  game = reload(game);
  expect(game.pending_choice!.cards[last]).toBe(game.players[0].hand[last]);
  expect(game.project("a").pending_choice.cards).toEqual(hand.map((c) => c.name));
  expect(game.project("b").pending_choice).toMatchObject({ cards: [], choice_id: null });
  expect(answer(game, "a", [last])).toMatchObject({ chosen_cards: ["樂捐者"], pending_choice: true });
  expect(game.pending_choice!.player_id).toBe("b");
  game = reload(game);
  expect(answer(game, "b", [0]).success).toBe(true);
  expect(game.pending_choice).toBeNull();
  expect(ids(game.players[0].deck.discard_pile)).toEqual([hand[last].cardInstanceId]);
  expect(ids(game.players[0].hand)).toEqual(ids(hand.toSpliced(last, 1)));
  expect(game.players[1].hand).toHaveLength(4);
  expect(game.turn).toBe(2);
  expect(game.current_player().id).toBe("a");
});

test.each([false, true])(
  "北國奧援 I rollback restores the exact card, hand slot and costs (borrowed: %s)",
  (borrowed) => {
    let game = start();
    const [actor, , owner] = game.players;
    actor.organizations["日內瓦"] = 1;
    owner.organizations["慕尼黑"] = 1;
    const support: Card = game._make_support_card("北國奧援", 1);
    actor.hand = [game._make_support_card("北國奧援", 0)];
    if (borrowed) {
      actor.hand.push(card(game, "模仿戰術"));
      owner.deck.draw_pile.push(support);
      expect(
        apply(game, "a", { action: "play_card", mode: "action", index: 1, target_player_id: "r" }).success,
      ).toBe(true);
      expect(actor.hand[1]).toBe(support);
      expect(support._return_to_owner_topdeck).toBe("r");
    } else {
      actor.hand.push(support);
      game.current_event = game._event_by_name("東突厥集中營");
      game.event_progress = game._new_event_progress(game.current_event);
      game.event_notification = game._event_display_payload();
    }
    const before = structuredClone({
      players: game.players,
      turn: game.turn_log,
      progress: game.event_progress,
    });
    expect(play(game, 1)).toMatchObject({ pending_choice: true, tier: 1 });
    expect(game.pending_choice).toMatchObject({ step: "sacrifice_town", cancellable: true });
    if (!borrowed) expect(game.event_progress.player_progress.a.met).toBe(true);
    const firstId = game.pending_choice!.choice_id;
    expect(firstId).toBeTruthy(); // Save before any player projection.
    game = reload(game);
    const zone = borrowed ? game.players[2].deck.draw_pile : game.players[0].deck.discard_pile;
    expect(game.pending_choice!.rollback_card).toBe(zone.at(-1));
    expect(game.pending_choice!.rollback_card.cardInstanceId).toBe(support.cardInstanceId);
    expect(game.project("a").pending_choice.choice_id).toBe(firstId);
    expect(answer(game, "a", 0)).toMatchObject({ town: "日內瓦", pending_choice: true });
    const targetId = game.pending_choice!.choice_id;
    expect(targetId).not.toBe(firstId);
    expect(game.project("a").pending_choice.targets).toMatchObject([{ town: "慕尼黑" }]);
    expect(game.project("r").pending_choice).toMatchObject({ targets: [], choice_id: null });
    game = reload(game);
    const pending = snapshot(game);
    expect(apply(game, "a", { action: "cancel_choice", choice_id: firstId })).toEqual({
      error: "Stale pending choice",
    });
    expect(snapshot(game)).toEqual(pending);
    expect(apply(game, "a", { action: "cancel_choice", choice_id: targetId })).toMatchObject({
      cancelled: true,
    });
    expect(game.pending_choice).toBeNull();
    expect(game.players).toEqual(before.players);
    expect(game.turn_log).toEqual(before.turn);
    expect(game.event_progress).toEqual(before.progress);
    expect(ids(game.players.flatMap(owned)).filter((id) => id === support.cardInstanceId)).toHaveLength(1);
    if (borrowed) {
      expect(play(game, 1).pending_choice).toBe(true);
      expect(answer(game, "a", 0).pending_choice).toBe(true);
      expect(answer(game, "a", 0)).toMatchObject({ success: true, town: "慕尼黑" });
      const returned = game.players[2].deck.draw_pile.at(-1)!;
      expect(returned.cardInstanceId).toBe(support.cardInstanceId);
      expect(returned._return_to_owner_topdeck).toBeUndefined();
    }
  },
);

test("a counter-reaction returning to the same player rejects the first choice ID after reload", () => {
  let game = start();
  game.players[0].hand = [card(game, "領導"), card(game, "爆料黑幕")];
  game.players[1].hand = [card(game, "情報網"), card(game, "產業滲透")];
  expect(play(game, 0).pending_choice).toBe(true);
  const original = game.pending_choice!.choice_id;
  expect(original).toBeTruthy();
  game = reload(game);
  expect(game.project("b").pending_choice).toMatchObject({
    choice_id: original,
    cards: [
      { name: "情報網", card_index: 0 },
      { name: "產業滲透", card_index: 1 },
    ],
  });
  for (const id of ["a", "r"]) {
    const view = game.project(id);
    expect(view.players[1].hand).toEqual(["未知手牌", "未知手牌"]);
    expect(view.pending_choice).toMatchObject({ source_name: "等待反應", cards: [], choice_id: null });
    expect(JSON.stringify(view.pending_choice)).not.toMatch(/情報網|產業滲透/);
  }
  expect(answer(game, "b", 1).opened_counter_layer).toBe(true);
  const counter = game.pending_choice!.choice_id;
  game = reload(game);
  expect(answer(game, "a", 1).opened_counter_layer).toBe(true);
  game = reload(game);
  expect(game.pending_choice!.player_id).toBe("b");
  expect(new Set([original, counter, game.pending_choice!.choice_id]).size).toBe(3);
  const before = snapshot(game);
  expect(apply(game, "b", { action: "resolve_choice", choice_id: original, index: 0 })).toEqual({
    error: "Stale pending choice",
  });
  expect(snapshot(game)).toEqual(before);
  expect(answer(game, "b", 0)).toMatchObject({ success: true, skipped_reaction: true });
  expect(game.pending_choice).toBeNull();
  expect(game.players[0].deck.discard_pile.map((c) => c.name)).toEqual(["爆料黑幕", "領導"]);
  expect(game.players[1].hand.map((c) => c.name)).toEqual(["產業滲透"]);
});

test("shared draws reveal each private hand and log only to its owner after reload", () => {
  let game = start();
  const [actor, ally] = game.players;
  actor.hand = [card(game, "合作談判")];
  actor.deck.draw_pile = [card(game, "內應間諜")];
  ally.deck.draw_pile = [card(game, "點燃熱情")];
  expect(
    apply(game, "a", { action: "play_card", mode: "action", index: 0, target_player_id: "b" }).success,
  ).toBe(true);
  game = reload(game);
  for (const { id } of game.players) {
    const view = game.project(id);
    const log = view.action_log.join("\n");
    expect(log).toContain("因合作談判各抽了 1 張牌");
    for (const [seat, name] of ["內應間諜", "點燃熱情"].entries()) {
      const mine = id === game.players[seat].id;
      expect(log.includes(name)).toBe(mine);
      expect(view.players[seat].hand.at(-1)).toBe(mine ? name : "未知手牌");
    }
    expect(JSON.stringify(view)).not.toContain("cardInstanceId");
  }
  expect(() => game.project("unknown")).toThrow("Unknown player");
});

test("confirming a build activates a queued 內應間諜 and resolves its refreshed target", () => {
  let game = start();
  const [actor, , enemy] = game.players;
  actor.base = "香港城";
  actor.organizations = { 香港城: 1 };
  enemy.organizations = { 北京: 1, 赤柱: 1, 赤臘角: 1 };
  actor.hand = [card(game, "組織經驗丙"), card(game, "內應間諜")];
  expect(play(game, 0).pending_choice).toBe(true);
  expect(
    apply(game, actor.id, { action: "play_card", mode: "action", index: 0, target_player_id: enemy.id }),
  ).toMatchObject({ pending_choice: true });
  expect(game.project(actor.id).pending_choice.interaction_kind).toBe("build_organization");
  expect(game._queued_card_build_choices[0].targets).toMatchObject([{ town: "赤柱" }]);

  game = reload(game);
  expect(answer(game, actor.id, 0)).toMatchObject({ town: "澳門", pending_choice: true });
  const choice = game.project(actor.id).pending_choice;
  expect(choice.interaction_kind).toBe("dissolve_organization");
  const target = choice.targets.findIndex(({ town }: { town: string }) => town === "赤臘角");
  expect(target).toBeGreaterThanOrEqual(0);
  expect(answer(game, actor.id, target).success).toBe(true);
  expect(game.pending_choice).toBeNull();
  expect(game.players[2].organizations).toEqual({ 北京: 1, 赤柱: 1 });
});

test("repeated projections recompute legal build towns without changing the saved choice or RNG", () => {
  const game = start();
  game.players[0].hand = game._take_static_purchase_cards("宣傳家");
  expect(play(game, 0).pending_choice).toBe(true);
  expect(game.pending_choice!.towns).toEqual([{ town: "海口" }]);
  expect(game.project("r").pending_choice.towns).toEqual([]);
  game.players[2].organizations["海口"] = 1;
  const before = snapshot(game);
  const view = game.project("a");
  expect(view.pending_choice.towns).toEqual([]);
  game.project("b");
  expect(game.project("a")).toEqual(view);
  expect(snapshot(game)).toEqual(before);
});

test("a rail move between builds cannot redirect a stale town or index to a new town", () => {
  let game = start();
  const actor = game.players[0];
  actor.faction_id = "taiwan_green";
  actor.base = "臺北";
  actor.organizations = { 臺北: 1, 桃園: 1 };
  actor.moves_left = 5;
  actor.hand = [card(game, "組織經驗乙")];
  expect(play(game, 0).pending_choice).toBe(true);
  const old = game.project("a").pending_choice;
  const index = old.towns.findIndex((entry: { town: string }) => entry.town === "宜蘭");
  expect(index).toBeGreaterThanOrEqual(0);
  expect(apply(game, "a", { action: "move", from: "桃園", to: "新竹", mode: "rail" })).toEqual({ success: true });
  game = reload(game);
  const before = snapshot(game);
  expect(apply(game, "a", { action: "build", town: "宜蘭" })).toEqual({ error: "請先完成目前的選擇" });
  expect(apply(game, "a", { action: "resolve_choice", choice_id: old.choice_id, index }))
    .toEqual({ error: "Stale pending choice" });
  expect(snapshot(game)).toEqual(before);
  expect(apply(game, "a", { action: "build", town: "苗栗" })).toMatchObject({ town: "苗栗", remaining_builds: 1 });
  expect(game.players[0].organizations).toEqual({ 臺北: 1, 新竹: 1, 苗栗: 1 });
});

function sharedBoardWithOnePieceLeft() {
  const game = start("all_cards");
  const [actor, ally] = game.players;
  actor.faction_id = "taiwan_green";
  actor.base = "臺北";
  actor.organizations = Object.fromEntries(game._towns_for_region_alias("taiwan").map((town) => [town, 1]));
  actor.moves_left = 1;
  ally.faction_id = "gender_revolution";
  ally.base = "三亞";
  ally.organizations = { 三亞: 1, 上海: 1 };
  expect(actor.total_organizations()).toBe(21);
  expect(game.current_event.name).toBe("紅軍權貴出逃");
  return game;
}

const sharedRailMove = { action: "move", from: "上海", to: "杭州", mode: "rail" } as const;

test("a shared rail move using the last piece ends 組織經驗丙 without counting as a build", () => {
  let game = sharedBoardWithOnePieceLeft();
  game.players[0].hand = [card(game, "組織經驗丙"), card(game, "組織經驗甲")];
  expect(play(game, 0).pending_choice).toBe(true);
  const before = game.project("a");
  expect(before.pending_choice).toMatchObject({ choice_key: "card_build_organization", cancellable: false });
  expect(before.pending_choice.towns).toContainEqual({ town: "杭州" });
  expect(before.map.shared_access.上海).toEqual(["taiwan_green"]);
  expect(before.map.legal_organization_moves.上海.rail).toContainEqual(
    expect.objectContaining({ town: "杭州", cost: 1 }),
  );
  expect(game.project("b").pending_choice).toMatchObject({ choice_id: null, towns: [] });

  game = reload(game);
  const result = apply(game, "a", sharedRailMove);
  expect(game.pending_choice).toBeNull();
  expect(result).toMatchObject({
    success: true, no_more_valid_towns: true, remaining_builds_unresolved: 1, remaining_builds: 0,
  });
  game = reload(game);
  const [actor, ally] = game.players;
  expect(actor.total_organizations()).toBe(22);
  expect(actor.organizations.杭州).toBe(1);
  expect(actor.moves_left).toBe(0);
  expect(ally.organizations).toEqual({ 三亞: 1 });
  expect(game._organization_occupancy_violations()).toEqual([]);
  expect(game.turn_log.built_towns).toEqual([]);
  expect(game.event_progress.player_progress).toMatchObject({ a: { count: 1 }, b: { count: 0 } });
  for (const { id } of game.players) {
    const view = game.project(id);
    expect(view.pending_choice).toBeNull();
    expect(view.map.towns.上海).toBeUndefined();
    expect(view.map.towns.杭州).toEqual([{ player: "Actor", faction: "taiwan_green", count: 1 }]);
    expect(view.map.shared_access.杭州).toEqual(["gender_revolution"]);
    expect(view.players[0].organization_counts).toEqual({ total: 22, inside_wall: 1, outside_wall: 21 });
    expect(view.players[0].hand_action_legality).toMatchObject([
      id === "a" ? { playable: false, no_legal_build_town: true } : null,
    ]);
  }
  expect(apply(game, "a", { action: "advance" }).success).toBe(true);
  expect(game.current_player().id).toBe("b");
  expect(actor.hand).toHaveLength(5); // Moving inside the wall does not trigger 本土社團.
});

test("an exhausted build still grants 思想家's moves and settles all queued build entitlements", () => {
  let game = sharedBoardWithOnePieceLeft();
  const actor = game.players[0];
  actor.hand = [...game._take_static_purchase_cards("思想家"), card(game, "組織經驗乙")];
  expect(play(game, 0).pending_choice).toBe(true);
  expect(play(game, 0).pending_choice).toBe(true);
  expect(game.project("a").pending_choice).toMatchObject({ source_name: "思想家", remaining_builds: 3 });
  game = reload(game);
  expect(apply(game, "a", sharedRailMove)).toMatchObject({
    success: true, no_more_valid_towns: true, remaining_builds_unresolved: 3, remaining_builds: 0,
  });
  expect(game.players[0].moves_left).toBe(3);
  expect(game.players[0].deck.discard_pile.map((c) => c.name)).toEqual(["組織經驗乙"]);
  expect(game.pending_choice).toBeNull();
  expect(game._queued_card_build_choices).toEqual([]);
  expect(game._deferred_build_choice).toBeNull();
  expect(apply(game, "a", { action: "advance" }).success).toBe(true);
  expect(game.current_player().id).toBe("b");
});

test("after supply runs out the next spy uses the moved piece, not the old build index", () => {
  let game = sharedBoardWithOnePieceLeft();
  game.players[0].hand = [card(game, "組織經驗乙"), card(game, "內應間諜")];
  game.players[2].organizations = { 北京: 1, 南京: 1, 溫州: 1 };
  expect(play(game, 0).pending_choice).toBe(true);
  const old = game.pending_choice!.choice_id;
  expect(apply(game, "a", { action: "play_card", mode: "action", index: 0, target_player_id: "r" }))
    .toMatchObject({ pending_choice: true });
  expect(game._queued_card_build_choices[0].targets).toMatchObject([{ town: "南京" }]);
  expect(apply(game, "a", sharedRailMove)).toMatchObject({ success: true, pending_choice: true });
  game = reload(game);
  const choice = game.project("a").pending_choice;
  expect(choice).toMatchObject({ source_name: "內應間諜", interaction_kind: "dissolve_organization" });
  expect(game.project("r").pending_choice).toMatchObject({ choice_id: null, targets: [] });
  const before = snapshot(game);
  expect(apply(game, "a", { action: "resolve_choice", choice_id: old, index: 0 }))
    .toEqual({ error: "Stale pending choice" });
  expect(snapshot(game)).toEqual(before);
  const index = choice.targets.findIndex(({ town }: { town: string }) => town === "溫州");
  expect(index).toBeGreaterThanOrEqual(0);
  expect(answer(game, "a", index).success).toBe(true);
  expect(game.players[2].organizations).toEqual({ 北京: 1, 南京: 1 });
  expect(game.pending_choice).toBeNull();
  expect(game._queued_card_build_choices).toEqual([]);
  expect(apply(game, "a", { action: "advance" }).success).toBe(true);
});

test("a move exhausting the entire build queue releases 展現實力 exactly once", () => {
  let game = start("all_cards");
  const [actor, ally] = game.players;
  ally.faction_id = "taiwan_blue";
  ally.base = "臺北";
  ally.organizations = { 臺北: 1, 上海: 1 };
  actor.faction_id = "dian";
  actor.base = "昆明";
  actor.organizations = { 昆明: 1 };
  const extras = game._card_build_town_choices(actor, { range: "ignore_distance" })
    .filter(({ town }) => town !== "杭州")
    .slice(0, 20);
  for (const { town } of extras) actor.organizations[town] = 1;
  actor.moves_left = 1;
  actor.hand = ["組織經驗丙", "組織經驗乙", "組織經驗甲"].map((name) => card(game, name));
  for (let i = 0; i < 3; i++) expect(play(game, 0).pending_choice).toBe(true);
  expect(game._pending_show_strength_players).toEqual(["a"]);
  expect(game.project("a").pending_choice.remaining_builds).toBe(4);
  game = reload(game);
  expect(apply(game, "a", sharedRailMove)).toMatchObject({ pending_choice: true, remaining_builds_unresolved: 4 });
  expect(game.pending_choice!.choice_key).toBe("show_strength_reward");
  expect(game._queued_card_build_choices).toEqual([]);
  expect(answer(game, "a", 0).reward).toEqual({ propaganda: 3, money: 0 });
  expect(game.players[0].resources.propaganda).toBe(3);
  expect(game.pending_choice).toBeNull();
  expect(apply(game, "a", { action: "advance" }).success).toBe(true);
  expect(game.current_player().id).toBe("b");
});

test("the saved random stream and deck order reproduce a refill across a reshuffle", () => {
  const game = start();
  const actor = game.players[0];
  actor.deck.discard_pile.push(...actor.hand.splice(0), ...actor.deck.draw_pile.splice(1));
  const inventory = ids(owned(actor)).sort();
  const before = snapshot(game).randomState;
  const copy = reload(game);
  for (const branch of [game, copy]) {
    expect(apply(branch, "a", { action: "advance" }).success).toBe(true);
    expect(branch.players[0].hand).toHaveLength(5);
    expect(ids(owned(branch.players[0])).sort()).toEqual(inventory);
    expect(snapshot(branch).randomState).not.toBe(before);
  }
  expect(snapshot(copy)).toEqual(snapshot(game));
});

test.each([
  ["sample_53", 53, 18],
  ["all_cards", 245, 64],
] as const)(
  "%s conserves market cards and support variants through purchase, restore and refill",
  (mode, size, supports) => {
    let game = start(mode);
    const pool = () => [
      ...game.purchase_area.slice(6),
      ...game.purchase_deck.draw_pile,
      ...game.purchase_deck.discard_pile,
    ];
    const contents = (cards: Card[]) => cards.map((c) => `${c.name}:${c.variant_index ?? ""}`).sort();
    const initial = contents(pool());
    expect(pool()).toHaveLength(size);
    expect(new Set(ids(pool())).size).toBe(size);
    expect(pool().filter((c) => c.card_type === "support")).toHaveLength(supports);
    expect(game.static_purchase_supply).toEqual({
      宣傳家: 15,
      思想家: 15,
      資助者: 14,
      資本家: 15,
      分神: 30,
      內鬥: 20,
    });
    expect(game.players.flatMap(owned).filter((c) => c.name === "資助者")).toHaveLength(1);

    const draw = game.purchase_deck.draw_pile;
    const variant = draw.findIndex((c) => c.variant_index === 1);
    expect(variant).toBeGreaterThanOrEqual(0);
    [game.purchase_area[6], draw[variant]] = [draw[variant], game.purchase_area[6]];
    const top = draw.at(-1)!.cardInstanceId;
    game.players[0].resources = { money: 10, propaganda: 10 };
    expect(apply(game, "a", { action: "buy_cards", indices: [0, 6] }).success).toBe(true);
    expect(game.purchase_area).toHaveLength(10);
    game = reload(game);
    const [fixed, purchased] = game.players[0].deck.discard_pile;
    expect(fixed.name).toBe("宣傳家");
    expect(game.static_purchase_supply.宣傳家).toBe(14);
    expect(purchased.variant_index).toBe(1);
    expect(game.turn_log.purchased_cards_this_turn[1]).toBe(purchased);
    expect(apply(game, "a", { action: "advance" }).success).toBe(true);
    expect(game.purchase_area).toHaveLength(11);
    expect(game.purchase_area.at(-1)!.cardInstanceId).toBe(top);
    expect(contents([...pool(), purchased])).toEqual(initial);
  },
);

test("企業人脈 borrows a static self-removing card without minting a supply copy", () => {
  let game = start();
  game.players[0].hand = [card(game, "企業人脈")];
  const supply = { ...game.static_purchase_supply };
  const slots = ids(game.purchase_area);
  expect(play(game, 0).pending_choice).toBe(true);
  game = reload(game);
  expect(game.pending_choice!.cards[2].card).toBe(game.purchase_area[2]);
  expect(answer(game, "a", 2)).toMatchObject({ success: true, chosen_card: "資助者" });
  expect(game.players[0].resources).toEqual({ money: 2, propaganda: 2 });
  expect(owned(game.players[0]).some((c) => c.name === "資助者")).toBe(false);
  expect(game.static_purchase_supply).toEqual(supply);
  expect(ids(game.purchase_area)).toEqual(slots);
});

test("returning one owned 資助者 to an exhausted supply replenishes exactly one", () => {
  const game = start();
  const actor = game.players[0];
  const available = game.static_purchase_supply.資助者;
  actor.resources = { money: 2 * available, propaganda: available };
  for (let n = 0; n < available; n++) {
    expect(apply(game, "a", { action: "buy_card", index: 2 }).success).toBe(true);
  }
  expect(game.static_purchase_supply.資助者).toBe(0);
  expect(apply(game, "a", { action: "buy_card", index: 2 }).error).toBe(
    "Static purchase card is out of supply",
  );
  actor.hand.push(actor.deck.discard_pile.pop()!);
  expect(play(game, actor.hand.length - 1).success).toBe(true);
  expect(game.static_purchase_supply.資助者).toBe(1);
  expect(game.players.flatMap(owned).filter((c) => c.name === "資助者")).toHaveLength(14);
});

test("event grants consume two 分神 for a missing 內鬥, then stop when both supplies run out", () => {
  const game = start();
  const actor = game.players[0];
  expect(game._gain_event_card(actor, "內鬥", 21)).toBe(22);
  expect(game.static_purchase_supply).toMatchObject({ 內鬥: 0, 分神: 28 });
  expect(game._gain_event_card(actor, "分神", 30)).toBe(28);
  expect(game._gain_event_card(actor, "內鬥")).toBe(0);
  expect(game.static_purchase_supply).toMatchObject({ 內鬥: 0, 分神: 0 });
  expect(actor.deck.discard_pile.filter((c) => c.name === "內鬥")).toHaveLength(20);
  expect(actor.deck.discard_pile.filter((c) => c.name === "分神")).toHaveLength(30);
  expect(new Set(ids(actor.deck.discard_pile)).size).toBe(50);
});

test("illegal turns and failed batch purchases leave the complete engine snapshot intact", () => {
  const game = start();
  game.players[0].resources.propaganda = 7;
  const before = snapshot(game);
  expect(apply(game, "b", { action: "advance" }).error).toBe("Not your turn");
  expect(snapshot(game)).toEqual(before);
  for (const indices of [
    [0, 0],
    [0, 99],
    [0, 4],
    [0, 5],
    [0, 1],
  ]) {
    expect(apply(game, "a", { action: "buy_cards", indices }).error).toBeTruthy();
    expect(snapshot(game)).toEqual(before);
  }
});

test("rejecting a targetless support card leaves the hand, costs and log untouched", () => {
  const game = start();
  game.players[0].hand = [game._make_support_card("北國奧援", 1)];
  const before = snapshot(game);
  expect(play(game, 0).error).toBe("No legal target for interactive support card");
  expect(snapshot(game)).toEqual(before);
});
