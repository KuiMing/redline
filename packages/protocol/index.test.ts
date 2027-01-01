import { describe, expect, it } from "vitest";
import { parseAction, type GameAction } from "./index.ts";

const valid: GameAction[] = [
  { action: "set_base", town: "北京" },
  { action: "set_base", label: "臺灣", town: "臺北" },
  { action: "ai_public_hold", enabled: false },
  { action: "ack_ai_red_army" },
  { action: "advance" },
  { action: "use_topdeck_right" },
  { action: "play_card", index: 0, mode: "resource" },
  { action: "play_card", index: 1, mode: "action", target_player_id: "p2" },
  { action: "play_card", index: 2, mode: "action", target_player_ids: ["p2", "p4", "p3"] },
  { action: "buy_card", index: 10 },
  { action: "buy_cards", indices: [6, 2, 0] },
  { action: "build", town: "上海" },
  { action: "move", from: "北京", to: "天津" },
  { action: "move", from: "北京", to: "天津", mode: "rail" },
  { action: "dissolve", town: "天津", defender: "Green" },
  { action: "faction_action", name: "統戰部" },
  { action: "faction_action", name: "政工部" },
  { action: "faction_action", name: "國安部", target_player_id: "p2" },
  { action: "faction_action", name: "中紀委" },
  { action: "faction_action", name: "民主陣線" },
  { action: "faction_action", name: "立場試探" },
  { action: "faction_action", name: "紅軍派系" },
  { action: "faction_action", name: "民族祭儀", guess: "odd" },
  { action: "faction_action", name: "賭徒耳語", guess: "even" },
  { action: "relocate_base", town: "倫敦" },
  { action: "keep_hong_kong_base" },
  { action: "resolve_choice", choice_id: "c", index: 288 },
  { action: "resolve_choice", choice_id: "c", index: [] },
  { action: "resolve_choice", choice_id: "c", index: [2, 0, 1] },
  { action: "resolve_choice", choice_id: "c", index: null, target_player_ids: ["p2", "p3"] },
  { action: "resolve_choice", choice_id: "c", target_player_ids: ["p2"] },
  { action: "resolve_choice", choice_id: "c", index: 0, target_player_ids: ["p3"] },
  { action: "cancel_choice", choice_id: "c" },
];

it.each(valid)("accepts the $action wire shape without changing order or defaults (#$#)", (action) => {
  expect(parseAction(JSON.parse(JSON.stringify(action)))).toStrictEqual(action);
});

describe("reject malformed or unsupported messages", () => {
  const play = { action: "play_card", index: 0, mode: "action" };
  const choice = { action: "resolve_choice", choice_id: "c" };
  const invalid: unknown[] = [
    null,
    false,
    0,
    "advance",
    [],
    {},
    { action: 1 },
    { action: "advance_turn" },
    { action: "chat", text: "socket event, not a game action" },
    { action: "__proto__" },
    { action: "constructor" },
    { action: "advance", player_id: "p2" },
    JSON.parse('{"action":"advance","__proto__":{"debug":true}}'),
    Object.create({ action: "advance" }),
    {
      get action() {
        throw new Error("not a JSON field");
      },
    },
    { action: "set_base", town: "" },
    { action: "set_base", town: "北京", label: 1 },
    { action: "ai_public_hold" },
    { action: "ai_public_hold", enabled: "false" },
    { action: "ack_ai_red_army", enabled: true },
    { action: "move", from: "北京", to: "天津", mode: "air" },
    { action: "move", from: "北京" },
    { action: "build", town: "天津", from: "北京" },
    { action: "dissolve", town: "天津", defender: {} },
    { action: "relocate_base", town: "x".repeat(129) },
    { action: "play_card", index: 0 },
    { ...play, mode: "build" },
    { ...play, reaction: true },
    { ...play, target_player_id: "p2", target_player_ids: ["p3"] },
    { ...play, target_player_id: 3 },
    { ...play, target_player_ids: ["p2", "p2"] },
    { action: "buy_card", index: 11 },
    { action: "buy_cards", indices: [] },
    { action: "buy_cards", indices: [1, 1] },
    { action: "buy_cards", indices: [false] },
    { action: "faction_action", name: "安全屋" },
    { action: "faction_action", name: "民族祭儀" },
    { action: "faction_action", name: "賭徒耳語", guess: "high" },
    { action: "faction_action", name: "統戰部", _skip_reaction_prompt: true },
    { action: "resolve_choice", index: 0 },
    choice,
    { ...choice, index: null },
    { ...choice, indices: [0] },
    { ...choice, index: [0], target_player_ids: ["p2"] },
    { ...choice, index: [1, 1] },
    { ...choice, index: [0, "1"] },
    { ...choice, index: Array(2) },
    { ...choice, index: Array.from({ length: 129 }, (_, i) => i) },
    { action: "cancel_choice", choice_id: "  " },
    { action: "cancel_choice", choice_id: "c\0" },
  ];
  it.each(invalid.map((value) => ({ value })))("rejects invalid payload #$#", ({ value }) => {
    expect(parseAction(value)).toBeNull();
  });

  it("requires bounded, nonnegative integral indices without coercion", () => {
    for (const index of [false, "0", undefined, -1, 0.5, NaN, Infinity, 1024, Number.MAX_SAFE_INTEGER]) {
      expect(parseAction({ ...play, index })).toBeNull();
      expect(parseAction({ ...choice, index })).toBeNull();
      expect(parseAction({ action: "buy_cards", indices: [index] })).toBeNull();
    }
  });

  it("accepts one to three distinct target IDs only", () => {
    for (const target_player_ids of [[], ["a", "a"], ["a", "b", "c", "d"], [" "], [1], "a", null]) {
      expect(parseAction({ ...play, target_player_ids })).toBeNull();
      expect(parseAction({ ...choice, target_player_ids })).toBeNull();
    }
  });
});
