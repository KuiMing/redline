type CardTargets =
  | { target_player_id?: string; target_player_ids?: never }
  | { target_player_id?: never; target_player_ids: string[] };

type FactionAbility =
  | { name: "政工部" | "國安部"; target_player_id?: string; guess?: never }
  | { name: "賭徒耳語" | "民族祭儀"; guess: "odd" | "even"; target_player_id?: never }
  | {
      name: "統戰部" | "中紀委" | "民主陣線" | "紅軍派系" | "立場試探";
      guess?: never;
      target_player_id?: never;
    };

// 情報網 accepts IDs instead of indices. Borrowing 離間 uses a card index AND IDs.
type ChoiceAnswer =
  | { index: number | number[]; target_player_ids?: never }
  | { index?: number | null; target_player_ids: string[] };

export type GameAction =
  | { action: "set_base"; town: string; label?: string }
  | { action: "ai_public_hold"; enabled: boolean }
  | { action: "ack_ai_red_army" }
  | { action: "advance" }
  | { action: "use_topdeck_right" }
  | ({ action: "play_card"; index: number; mode: "resource" | "action" } & CardTargets)
  | { action: "buy_card"; index: number }
  | { action: "buy_cards"; indices: number[] }
  | { action: "build"; town: string }
  | { action: "move"; from: string; to: string; mode?: "road" | "rail" }
  | { action: "dissolve"; defender: string; town: string }
  | ({ action: "faction_action" } & FactionAbility)
  | { action: "relocate_base"; town: string }
  | { action: "keep_hong_kong_base" }
  | ({ action: "resolve_choice"; choice_id: string } & ChoiceAnswer)
  | { action: "cancel_choice"; choice_id: string };

// Wire ceilings bound work before dispatch. Game checks the actual offered slots and choices.
const marketSlots = 6 + 5;
const maxSelections = 128;

function text(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    value.trim().length > 0 &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function index(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < 1024;
}

function marketIndex(value: unknown): value is number {
  return index(value) && value < marketSlots;
}

function uniqueList(value: unknown, min: number, max: number, valid: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value) || value.length < min || value.length > max) return false;
  const seen = new Set<unknown>();
  for (const item of value) {
    if (!valid(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function isAction(data: Record<string, unknown>): data is GameAction {
  const keys = Object.keys(data);
  const only = (...allowed: string[]) => keys.every((key) => key === "action" || allowed.includes(key));
  const { mode, target_player_id, target_player_ids, choice_id } = data;
  switch (data.action) {
    case "advance":
    case "use_topdeck_right":
    case "keep_hong_kong_base":
    case "ack_ai_red_army":
      return only();
    case "ai_public_hold":
      return only("enabled") && typeof data.enabled === "boolean";
    case "set_base":
      return only("town", "label") && text(data.town) && (data.label === undefined || text(data.label));
    case "build":
    case "relocate_base":
      return only("town") && text(data.town);
    case "move":
      return (
        only("from", "to", "mode") &&
        text(data.from) &&
        text(data.to) &&
        (mode === undefined || mode === "road" || mode === "rail")
      );
    case "dissolve":
      return only("defender", "town") && text(data.defender) && text(data.town);
    case "play_card":
      if (!index(data.index) || (mode !== "resource" && mode !== "action")) return false;
      if (target_player_ids !== undefined) {
        return only("index", "mode", "target_player_ids") && uniqueList(target_player_ids, 1, 3, text);
      }
      return (
        only("index", "mode", "target_player_id") && (target_player_id === undefined || text(target_player_id))
      );
    case "buy_card":
      return only("index") && marketIndex(data.index);
    case "buy_cards":
      return only("indices") && uniqueList(data.indices, 1, marketSlots, marketIndex);
    case "faction_action":
      switch (data.name) {
        case "賭徒耳語":
        case "民族祭儀":
          return only("name", "guess") && (data.guess === "odd" || data.guess === "even");
        case "政工部":
        case "國安部":
          return only("name", "target_player_id") && (target_player_id === undefined || text(target_player_id));
        case "統戰部":
        case "中紀委":
        case "民主陣線":
        case "紅軍派系":
        case "立場試探":
          return only("name");
        default:
          return false;
      }
    case "resolve_choice":
      if (!only("choice_id", "index", "target_player_ids") || !text(choice_id)) return false;
      if (target_player_ids !== undefined) {
        return (data.index == null || index(data.index)) && uniqueList(target_player_ids, 1, 3, text);
      }
      return index(data.index) || uniqueList(data.index, 0, maxSelections, index);
    case "cancel_choice":
      return only("choice_id") && text(choice_id);
    default:
      return false;
  }
}

// The first WebSocket protocol remains the seat token. Older clients treat every frame as state.
export function offersRoomChat(protocols: string | null | undefined) {
  return protocols?.split(",").slice(1).some(value => value.trim() === "redline.chat.v1") ?? false;
}

// Keep malformed chat out of the gameplay error/response path as well.
type Chat = { action: "chat"; text: string | null };

export function parseSocketMessage(value: unknown): GameAction | Chat | null {
  if (value === null || typeof value !== "object" || !Object.hasOwn(value, "action")) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  // Only plain JSON fields, never accessors or inherited command data.
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !field?.enumerable || field.value === undefined) return null;
  }
  const data = value as Record<string, unknown>;
  if (data.action === "chat") {
    const text = typeof data.text === "string" ? data.text.trim() : "";
    // Count Unicode code points, not UTF-16 units. Reject unpaired surrogates.
    const valid = text && [...text].length <= 240 && !/[\ud800-\udfff]/u.test(text);
    return { action: "chat", text: valid ? text : null };
  }
  return isAction(data) ? data : null;
}

export function parseAction(value: unknown): GameAction | null {
  const message = parseSocketMessage(value);
  return message?.action === "chat" ? null : message;
}
