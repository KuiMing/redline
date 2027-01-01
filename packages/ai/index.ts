import { assess, type Assessment, type PublicThreat } from "./targets.ts";

type Data = Record<string, any>;
type WireAction = Data & { action: string };
type ScoredAction = { score: number } & (
  | { action: "play_card"; index: number; mode: "action" | "resource"; target_player_id?: string }
  | { action: "move"; from: string; to: string; mode: string }
  | { action: "buy_card"; index: number }
  | { action: "faction_action"; name: string; target_player_id?: string }
  | { action: "use_topdeck_right" | "advance" }
);

type Player = PublicThreat & {
  name: string;
  faction?: string;
  base?: string;
  hand?: string[];
  hand_action_legality?: ({ playable?: boolean; target_ids?: string[] } | null)[];
};

type Moves = Record<string, Record<string, { town: string; cost: number }[]>>;

const targetedCards = new Set([
  "合作談判",
  "武裝者",
  "武裝小隊",
  "武裝集團",
  "走漏風聲",
  "派遣間諜",
  "內應間諜",
]);
const dispatchable = new Set([
  "統戰部",
  "政工部",
  "國安部",
  "中紀委",
  "民主陣線",
  "紅軍派系",
  "立場試探",
  "賭徒耳語",
  "民族祭儀",
]);
const excludedPurchases = new Set(["分神", "內鬥", "印度奧援"]);

// Default programmed-red-army-v1 weights. A printed action beats any generic purchase.
const efficiency = 2.5;
const buyBase = 3;
const actionFloor = efficiency * (buyBase + 0.5);
const growth = Math.max(4 * 3, actionFloor);
const blocking = 10;

function playScore(effect: string, opponents: Assessment): number {
  if (!effect) return efficiency * 0.4;
  // 瓦解1個組織 contains 組織 too, but is not a growth effect.
  if (effect.includes("瓦解")) {
    const base = opponents.hasOrganizations ? growth + 0.5 : actionFloor;
    return base + blocking * 0.5 * opponents.maxProgress;
  }
  return effect.includes("建立") || effect.includes("組織") ? growth : actionFloor;
}

function abilities(catalog: Data, me: Player): Data[] {
  if (!me.faction) return [];
  for (const category of catalog.categories ?? []) {
    for (const option of category.options ?? []) {
      const variants: Data[] = Object.values(option.variant_details ?? {});
      const detail = option.id === me.faction ? option : variants.find((v) => v?.id === me.faction);
      if (detail) {
        const variant = me.base && detail.variant_details?.[me.base];
        return (variant || detail).abilities ?? [];
      }
    }
  }
  return [];
}

function factionActions(state: Data, me: Player, catalog: Data, opponents: Assessment): ScoredAction[] {
  const red = me.faction === "red_army";
  if (
    red &&
    state.red_army_action_limit != null &&
    (state.red_army_action_count ?? 0) >= state.red_army_action_limit
  )
    return [];
  if (!red && state.faction_action_used) return [];

  const actions: ScoredAction[] = [];
  for (const ability of abilities(catalog, me)) {
    const name = ability?.name;
    if (!dispatchable.has(name) || (ability.type != null && ability.type !== "activated")) continue;
    let score = 1;
    let target: string | undefined;
    if (name === "國安部") {
      // An omitted projection permits a speculative attempt; an empty projection does not.
      if (red && "red_army_state_security_targets" in state) {
        const targets = state.red_army_state_security_targets;
        if (!targets?.length) continue;
        const best = opponents.bestDissolveTarget(targets);
        target = best.id;
        score = growth + 1 + blocking * best.progress;
      } else {
        score = 2.5 + blocking * opponents.maxProgress;
      }
      if (opponents.maxProgress >= 0.5) score = Infinity;
    } else if (name === "政工部") {
      score = 2 + blocking * 0.2 * opponents.maxProgress;
      if (red) target = opponents.leader;
    } else if (name === "統戰部") {
      score = 1.5;
    }
    actions.push({
      action: "faction_action",
      name,
      score,
      ...(target != null && { target_player_id: target }),
    });
  }
  return actions;
}

/**
 * Ranked alternatives for one projected view. The dispatcher tries at most three
 * per decision and recomputes on state change. Only the AI view needs
 * purchased_cards_this_turn_count, not the public state.
 */
export function candidates(
  state: Data,
  playerId: string,
  factionCatalog: Data,
  cardCatalog: Data,
): WireAction[] {
  if (state.winner || state.game_phase === "finished") return [];
  const players: Player[] = state.players ?? [];
  const opponents = assess(players.filter((player) => player.id !== playerId));
  const pending = state.pending_choice;
  if (pending && Object.keys(pending).length) {
    if (pending.player_id !== playerId || !pending.choice_id) return [];
    const liveTargets =
      pending.choice_key === "red_army_state_security_target" ? state.red_army_state_security_targets : undefined;
    const index = opponents.choiceIndex(pending, liveTargets);
    if (index === null) {
      return pending.cancellable ? [{ action: "cancel_choice", choice_id: pending.choice_id }] : [];
    }
    // The browser sends both single and multi-select answers under `index`.
    return [{ action: "resolve_choice", choice_id: pending.choice_id, index }];
  }

  const me = players.find((player) => player.id === playerId);
  if (!me) return [];
  if (state.hk_free_base_relocation) {
    if (state.hk_base_relocation_player_id !== playerId || me.faction !== "hong_kong") return [];
    return [{ action: "keep_hong_kong_base" }];
  }
  if (state.game_phase === "base_selection") {
    const resolved: Record<string, string[]> = state.pending_base_choices?.[playerId]?.resolved ?? {};
    for (const [label, towns] of Object.entries(resolved)) {
      if (towns.length) return [{ action: "set_base", label, town: towns[0] }];
    }
    return [];
  }

  const byId = "current_player_id" in state;
  const current = byId ? state.current_player_id : state.current_player;
  if (typeof current !== "string" || !current) return [];
  const matches = players.filter((player) => (byId ? player.id : player.name) === current);
  if (matches.length !== 1 || matches[0] !== me) return [];
  if (state.turn_phase === "event") return [{ action: "advance" }];

  const actions: ScoredAction[] = [];
  for (const [index, name] of (me.hand ?? []).entries()) {
    const playable = name !== "未知手牌" && me.hand_action_legality?.[index]?.playable !== false;
    const text = playable ? cardCatalog[name]?.effect_text?.trim() : "";
    const effect = text && !text.startsWith("無效果") ? text : "";
    const eligible = me.hand_action_legality?.[index]?.target_ids;
    const target = eligible?.length ? opponents.bestTarget(eligible) : targetedCards.has(name) ? opponents.leader : undefined;
    actions.push({
      action: "play_card",
      index,
      mode: effect ? "action" : "resource",
      score: playScore(effect, opponents),
      ...(target != null && { target_player_id: target }),
    });
  }

  const moves: Moves = state.map?.legal_organization_moves ?? {};
  for (const [from, modes] of Object.entries(moves)) {
    for (const [mode, destinations] of Object.entries(modes ?? {})) {
      for (const { town, cost } of destinations ?? []) {
        actions.push({ action: "move", from, to: town, mode, score: Math.max(0.1, 2 - 0.5 * (cost || 1)) });
      }
    }
  }

  const buyScore = efficiency * (buyBase - 0.9 * (state.purchased_cards_this_turn_count ?? 0));
  for (const [index, name] of (state.purchase_area ?? []).entries()) {
    if (excludedPurchases.has(name) || state.purchase_area_affordable?.[index] === false) continue;
    actions.push({ action: "buy_card", index, score: buyScore });
  }
  actions.push(...factionActions(state, me, factionCatalog, opponents));
  if (state.pending_topdeck_uses) actions.push({ action: "use_topdeck_right", score: efficiency * 0.5 });
  actions.push({ action: "advance", score: 0 });

  // Stable ties follow legal_actions order. Rejecting a submission excludes its exact signature.
  const seen = new Set<string>();
  const ranked: WireAction[] = [];
  for (const { score, ...wire } of actions.sort((a, b) => b.score - a.score)) {
    const signature = JSON.stringify(wire);
    if (seen.has(signature)) continue;
    seen.add(signature);
    ranked.push(wire);
  }
  return ranked;
}
