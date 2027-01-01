import { describe, expect, it, vi } from "vitest";
import { parseAction, type GameAction } from "../protocol/index.ts";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { GameRandom } from "./random.ts";

function createGame() {
  const game = new Game(
    [
      ["p1", "Red"],
      ["p2", "Green"],
    ],
    "sample_53",
    { p1: "red_army", p2: "taiwan_green" },
    new GameRandom(12),
  );
  game.current_player_index = 0;
  game.turn_phase = "action";
  game.pending_choice = null;
  return game;
}

const calls = [
  { action: { action: "advance" }, method: "advance_turn_phase", args: [] },
  { action: { action: "use_topdeck_right" }, method: "use_pending_topdeck_right", args: [] },
  {
    action: { action: "play_card", index: 2, mode: "resource" },
    method: "play_card",
    args: [2, "resource", null, null],
  },
  {
    action: { action: "play_card", index: 1, mode: "action", target_player_id: "p2" },
    method: "play_card",
    args: [1, "action", "p2", null],
  },
  {
    action: { action: "play_card", index: 0, mode: "action", target_player_ids: ["p2"] },
    method: "play_card",
    args: [0, "action", null, ["p2"]],
  },
  { action: { action: "buy_card", index: 0 }, method: "buy_card", args: [0] },
  { action: { action: "buy_cards", indices: [2, 0] }, method: "buy_cards", args: [[2, 0]] },
  { action: { action: "build", town: "天津" }, method: "build_organization", args: ["天津"] },
  {
    action: { action: "move", from: "北京", to: "天津" },
    method: "move_organization",
    args: ["北京", "天津", "road"],
  },
  {
    action: { action: "move", from: "北京", to: "天津", mode: "rail" },
    method: "move_organization",
    args: ["北京", "天津", "rail"],
  },
  {
    action: { action: "resolve_choice", choice_id: "c", index: [2, 1] },
    method: "resolve_pending_choice",
    args: ["p1", [2, 1], null, "c"],
  },
  {
    action: { action: "resolve_choice", choice_id: "c", index: 0, target_player_ids: ["p2"] },
    method: "resolve_pending_choice",
    args: ["p1", 0, ["p2"], "c"],
  },
  {
    action: { action: "resolve_choice", choice_id: "c", target_player_ids: ["p2"] },
    method: "resolve_pending_choice",
    args: ["p1", null, ["p2"], "c"],
  },
  { action: { action: "cancel_choice", choice_id: "c" }, method: "cancel_pending_choice", args: ["p1", "c"] },
  {
    action: { action: "set_base", town: "臺北", label: "臺灣" },
    method: "set_base_choice",
    args: ["p2", "臺北", "臺灣"],
  },
  {
    action: { action: "relocate_base", town: "倫敦" },
    method: "relocate_hong_kong_base",
    args: ["p2", "倫敦"],
  },
  { action: { action: "keep_hong_kong_base" }, method: "keep_hong_kong_base", args: ["p2"] },
] satisfies { action: GameAction; method: keyof Game; args: unknown[] }[];

it.each(calls)(
  "routes $action.action to $method with positional arguments (#$#)",
  ({ action, method, args }) => {
    const game = createGame();
    const raw = { success: true, result: { name: "result" }, pending_choice: true };
    const spy = vi.spyOn(game, method).mockReturnValue(raw);
    const wire = parseAction(action)!;
    const offTurn = ["set_base", "relocate_base", "keep_hong_kong_base"].includes(action.action);
    if (!offTurn) {
      expect(apply(game, "p2", wire)).toStrictEqual({ error: "Not your turn" });
      expect(spy).not.toHaveBeenCalled();
    }
    expect(apply(game, offTurn ? "p2" : "p1", wire)).toBe(raw);
    expect(spy).toHaveBeenCalledExactlyOnceWith(...args);
  },
);

describe("pending choices", () => {
  it("only bypasses the turn gate for the owner resolving their choice, not for cancellation", () => {
    const game = createGame();
    game.pending_choice = { player_id: "p2", choice_id: "live" };
    const resolve = vi.spyOn(game, "resolve_pending_choice").mockReturnValue({ success: true });
    expect(apply(game, "p2", { action: "resolve_choice", index: 0, choice_id: "live" })).toEqual({
      success: true,
    });
    expect(resolve).toHaveBeenCalledExactlyOnceWith("p2", 0, null, "live");
    expect(apply(game, "p2", { action: "cancel_choice", choice_id: "live" })).toStrictEqual({
      error: "Not your turn",
    });
  });

  it("passes the expected choice ID to Game and never substitutes the latest one", () => {
    const game = createGame();
    game.pending_choice = { player_id: "p1", choice_id: "live", cancellable: true };
    expect(apply(game, "p1", { action: "resolve_choice", choice_id: "old", index: 0 })).toStrictEqual({
      error: "Stale pending choice",
    });
    expect(apply(game, "p1", { action: "cancel_choice", choice_id: "old" })).toStrictEqual({
      error: "Stale pending choice",
    });
    expect(game.pending_choice?.choice_id).toBe("live");
  });
});

it("resolves a defender by ID or name and sets the direct dissolve source", () => {
  const game = createGame();
  const spy = vi.spyOn(game, "dissolve_organization").mockReturnValue({ success: true });
  for (const defender of ["p2", "Green"]) {
    apply(game, "p1", { action: "dissolve", defender, town: "天津" });
    expect(spy).toHaveBeenLastCalledWith(game.players[0], game.players[1], "天津", "faction_action");
  }
  expect(apply(game, "p1", { action: "dissolve", defender: "missing", town: "天津" })).toStrictEqual({
    error: "Defender not found",
  });
  expect(spy).toHaveBeenCalledTimes(2);
});

it("temporarily enables action phase for Red Army and forwards only the faction kwargs", () => {
  const game = createGame();
  game.turn_phase = "event";
  const spy = vi.spyOn(game, "_activated_faction_action").mockImplementation(() => {
    expect(game.turn_phase).toBe("action");
    return { success: true };
  });
  apply(game, "p1", { action: "faction_action", name: "國安部", target_player_id: "p2" });
  expect(spy).toHaveBeenCalledExactlyOnceWith(game.players[0], "國安部", {
    guess: null,
    target_player_id: "p2",
  });
  expect(game.turn_phase).toBe("event");

  game.current_player_index = 1;
  spy.mockImplementation(() => {
    expect(game.turn_phase).toBe("event");
    return { success: true };
  });
  apply(game, "p2", { action: "faction_action", name: "賭徒耳語", guess: "odd" });
  expect(spy).toHaveBeenLastCalledWith(game.players[1], "賭徒耳語", { guess: "odd", target_player_id: null });
});

it("preserves a real ability result but surfaces unavailable abilities as plain errors", () => {
  const game = createGame();
  expect(apply(game, "p1", { action: "faction_action", name: "國安部" })).toStrictEqual({
    error: expect.stringContaining("沒有可以瓦解的組織"),
  });
  expect(apply(game, "p1", { action: "faction_action", name: "統戰部" })).toStrictEqual({
    success: true,
    result: { name: "統戰部", drawn: 1 },
  });
});

it("prioritizes explicit errors and omits other fields on failures", () => {
  const game = createGame();
  vi.spyOn(game, "advance_turn_phase")
    .mockReturnValueOnce({ error: "blocked", success: false, result: { message: "other" } })
    .mockReturnValueOnce({ success: false, result: { name: "unknown" } });
  expect(apply(game, "p1", { action: "advance" })).toStrictEqual({ error: "blocked" });
  expect(apply(game, "p1", { action: "advance" })).toStrictEqual({ error: "Action unavailable" });
});

it("does not run session controls or arbitrary method names", () => {
  const game = createGame();
  const spy = vi.spyOn(game, "advance_turn_phase");
  expect(apply(game, "p1", { action: "ai_public_hold", enabled: true })).toHaveProperty("error");
  expect(apply(game, "p1", { action: "ack_ai_red_army" })).toHaveProperty("error");
  // @ts-expect-error Unknown runtime action cannot be dispatched even if validation was bypassed.
  expect(apply(game, "p1", { action: "advance_turn_phase" })).toHaveProperty("error");
  expect(spy).not.toHaveBeenCalled();
  expect(game.ai_red_army_public_hold).toBe(false);
});
