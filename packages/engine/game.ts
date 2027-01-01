import type { GameState } from "../protocol/state.ts";
import { ActionCardEngine } from "./action-engine.ts";
import {
  base_option_to_towns,
  candidate_base_names,
  classify_base_options,
  resolve_starting_base,
} from "./base-setup.ts";
import {
  active_era_effects,
  camp_token_for_player,
  can_faction_develop_in_town,
  era_restricts_ignore_distance_build,
  faction_restricts_ignore_distance_build,
  ignore_distance_build_restricted,
  org_supply_limit,
  organization_entries_at,
  organization_occupancy_violations,
  player_is_distance_restricted,
  player_is_nonviolent,
  rail_reachable_within_three,
  rail_route_edges,
  red_army_base_build_blocked,
  restricted_build_fallback_towns,
  town_has_physical_organization,
} from "./build-eligibility-rules.ts";
import { CANCELLABLE_CHOICE_KEYS, CardPlayMixin } from "./card-play.ts";
import {
  active_event_modifiers,
  card_build_effects,
  card_can_queue_build,
  card_dissolve_effects,
  card_matches_types,
  event_modifier_active,
} from "./card-rules.ts";
import { catalog } from "./catalog.ts";
import { PRIVATE_FORCED_DISCARD_CHOICE_KEYS, choice_is_card_map_interaction } from "./choice-rules.ts";
import {
  contains,
  entries as pairs,
  indexed,
  integer,
  intersection,
  isRecord,
  listOf,
  lookup,
  present,
  range,
  removeItem,
  size,
  sum,
  takeField,
  type Data,
  zip,
} from "./collections.ts";
import { EffectEngine } from "./effect-engine.ts";
import { EraEngine } from "./era-engine.ts";
import { era_notification_payload, era_stage_for_player, evaluate_era_trigger } from "./era-rules.ts";
import { event_display_payload } from "./event-display.ts";
import {
  event_purchase_trigger_matches,
  event_state_condition_met,
  event_trigger_actor_allowed,
  event_trigger_matches_scope,
} from "./event-triggers.ts";
import {
  camp_token_for_faction_id,
  canonical_faction_name_to_id,
  factions_sharing_with,
  player_base_data,
  player_camp,
  player_effective_abilities,
  player_has_ability,
  player_matches_camp,
  players_matching_camp,
  resolve_ability_ref,
  resolve_ability_text,
  resolve_faction_abilities,
} from "./faction-rules.ts";
import { project_action_log } from "./log-rules.ts";
import {
  is_inside_wall_town,
  town_matches_region_alias,
  town_neighbors,
  towns_for_region_alias,
  towns_within_steps,
} from "./map-rules.ts";
import {
  armory_purchase_cost_reduction,
  card_purchase_cost,
  era_purchase_cost_reduction,
  event_reduce_cost_amount,
  purchase_area_card_cost_money,
  purchase_area_card_cost_total,
  support_card_cost,
  top_card_cost_total,
} from "./market-cost-rules.ts";
import { allocate_purchase_payments, purchase_payment_policy } from "./market-transactions.ts";
import { Card, Deck, EventDeck, GamePhase, Player, TurnPhase } from "./models.ts";
import {
  organization_towns_for_player,
  player_organization_scope_counts,
  player_region_org_count,
  player_requirement_org_count,
  player_ruler_leadership,
  player_ruler_organization_counts,
  player_ruler_presence,
  shared_org_count,
  shared_origin_owner,
  town_blocks_movement_for_player,
  town_has_shared_org_access,
} from "./organization-scope-rules.ts";
import { GameRandom, type RandomSource } from "./random.ts";
import {
  is_india_flag_card,
  is_starter_support_card,
  is_support_card,
  make_support_card,
  resolve_support_card_effect,
  support_card_effect_text,
  support_card_runtime_type,
  support_card_tier,
  support_card_variant_info,
  support_taxonomy_entry,
} from "./support-rules.ts";
import {
  can_dissolve_base_target,
  find_target_town_within_steps_of_player,
  interactive_support_discard_targets_near,
  interactive_support_dissolve_targets,
  interactive_support_dissolve_targets_near_town,
  interactive_support_sacrifice_towns,
  player_has_org_within_steps_of_player,
  target_players_for_interaction,
} from "./support-target-rules.ts";
import { VictoryEngine } from "./victory.ts";

export const STATIC_PURCHASE_CARD_SUPPLY: Data = {
  宣傳家: 15,
  思想家: 15,
  資助者: 15,
  資本家: 15,
  分神: 30,
  內鬥: 20,
};

export const STATIC_PURCHASE_CARD_NAMES = listOf(STATIC_PURCHASE_CARD_SUPPLY);

export const DISRUPTION_ONLY_CARD_NAMES = new Set(["分神", "內鬥"]);

export const EVENT_DECK_SIZE = 20;

export class Game extends CardPlayMixin {
  random: RandomSource;
  private activeChoice: Data | null = null;
  get pending_choice() {
    return this.activeChoice;
  }
  set pending_choice(choice: Data | null) {
    if (choice) choice.choice_id ??= crypto.randomUUID().replaceAll("-", "");
    this.activeChoice = choice;
  }
  _action_log_visibility!: (Data | null)[];
  _deferred_auto_event!: boolean;
  _deferred_build_choice!: any;
  _era_turn_preincremented!: boolean;
  _log_seq!: number;
  _pending_era_activations!: string[];
  _pending_guerrilla_players!: string[];
  _pending_show_strength_players!: string[];
  _queued_card_build_choices!: Data[];
  _turn_end_after_settlement!: any;
  ability_templates!: Data;
  action_engine!: ActionCardEngine;
  action_log!: string[];
  ai_red_army_ack!: { turn: number; timeout_seconds: number; deadline: number; released: boolean } | null;
  ai_red_army_player_id!: string | null;
  ai_red_army_public_hold!: boolean;
  ai_red_army_public_report!: { turn: number; actor_name: string; next_seq: number; steps: Data[] } | null;
  ai_red_army_status!: Data & { state: string };
  co_winners!: string[];
  current_event!: any;
  current_player_index!: number;
  effect_engine!: EffectEngine;
  era_blocks_turn_handoff!: boolean;
  era_engine!: EraEngine;
  era_notification!: any;
  event_deck!: EventDeck;
  event_modifiers!: Data[];
  event_notification!: any;
  event_progress!: any;
  faction_by_id!: Data;
  factions!: Data[];
  factions_data!: Data;
  game_phase!: (typeof GamePhase)[keyof typeof GamePhase];
  hk_free_base_relocation!: boolean;
  hk_relocation_blocks_turn_handoff!: boolean;
  id!: string;
  map!: Data;
  market_mode!: string;
  pending_base_choices!: Data;
  players!: Player[];
  purchase_area!: Card[];
  purchase_deck!: Deck;
  round_start_player_index!: number;
  static_purchase_supply!: Record<string, number>;
  structured_cards!: (Data & { name: string })[];
  structured_eras!: Data[];
  structured_events!: Data[];
  support_cards!: Data;
  support_taxonomy!: Data[];
  towns_by_ruler!: Record<string, string[]>;
  turn!: number;
  turn_log!: Data;
  turn_phase!: (typeof TurnPhase)[keyof typeof TurnPhase];
  victory_engine!: VictoryEngine;
  winner!: string | null;
  constructor(
    players_data: [string, string][],
    market_mode = "sample_53",
    factions: Record<string, string> | null = null,
    random: RandomSource = new GameRandom(),
    bases?: Record<string, string>,
  ) {
    super();
    this.random = random;
    if (size(players_data) < 2 || size(players_data) > 4) {
      throw new Error("Game requires 2–4 players");
    }
    this.id = String(crypto.randomUUID());
    this.turn = 1;
    this.current_player_index = 0;
    this.round_start_player_index = 0;
    this.game_phase = GamePhase.SETUP;
    this.turn_phase = TurnPhase.ACTION;
    this.winner = null;
    this.co_winners = [];
    this.ai_red_army_player_id = null;
    this.ai_red_army_status = { state: "idle" };
    this.ai_red_army_public_report = null;
    this.ai_red_army_public_hold = false;
    this.ai_red_army_ack = null;
    this.hk_free_base_relocation = false;
    this.hk_relocation_blocks_turn_handoff = false;
    this.era_blocks_turn_handoff = false;
    this._turn_end_after_settlement = null;
    this._era_turn_preincremented = false;
    this._pending_guerrilla_players = [];
    this._pending_show_strength_players = [];
    this.market_mode = market_mode || "sample_53";
    this.map = catalog.map;
    this.factions_data = catalog.factions;
    this.factions = this.factions_data.factions;
    this.ability_templates = this.factions_data.ability_templates ?? {};
    this.towns_by_ruler = catalog.townsByRuler;
    this.structured_cards = catalog.structured_action.cards;
    this.support_cards = catalog.support_cards;
    this.support_taxonomy = catalog.support_taxonomy.cards ?? [];
    this.structured_eras = catalog.era_structured.eras;
    this.structured_events = catalog.event_structured.events ?? [];
    this.players = [];
    this._assign_factions(players_data, factions);
    this.faction_by_id = Object.fromEntries(listOf(this.factions).map((f) => [f.id, f]));
    Object.assign(this.faction_by_id, {
      uyghur_family: {
        id: "uyghur_family",
        name: "維吾爾",
        camp: "uyghur",
        bases: [
          { name: "伊斯坦堡", variant_faction: "uyghur_istanbul" },
          { name: "慕尼黑", variant_faction: "uyghur_munich" },
          { name: "華盛頓", variant_faction: "uyghur_washington" },
          { name: "阿拉木圖", variant_faction: "uyghur_almaty" },
        ],
      },
      tibet_family: {
        id: "tibet_family",
        name: "西藏",
        camp: "tibet",
        bases: [
          { name: "達蘭薩拉", variant_faction: "tibet_dharamsala" },
          { name: "德拉敦", variant_faction: "tibet_dehradun" },
          { name: "哲古宗", variant_faction: "tibet_chogu" },
        ],
      },
    });
    this._init_decks();
    if (bases) {
      for (const player of this.players) {
        const base = bases[player.id];
        if (base) {
          player.base = base;
          player.organizations = { [base]: 1 };
        }
      }
      this.open_round_after_red();
    }
    this.pending_base_choices = this._compute_pending_base_choices();
    if (present(this.pending_base_choices)) {
      this.game_phase = GamePhase.BASE_SELECTION;
    } else {
      this._assign_starting_bases();
      this.game_phase = GamePhase.MAIN;
    }
    this.static_purchase_supply = { ...STATIC_PURCHASE_CARD_SUPPLY };
    for (const p of this.players) {
      this._apply_setup_abilities(p);
    }
    this.action_engine = new ActionCardEngine(this.structured_cards);
    this.effect_engine = new EffectEngine();
    this.era_engine = new EraEngine(this.structured_eras);
    this.victory_engine = new VictoryEngine(this.factions);
    this.turn_log = this._new_turn_log();
    this.action_log = [];
    this._action_log_visibility = [];
    this._log_seq = 0;
    this.purchase_deck = this._initial_purchase_deck();
    this.purchase_area = this._initial_purchase_area();
    this.event_deck = new EventDeck(this._draw_event_deck_cards(), this.random);
    this.current_event = null;
    this.event_progress = null;
    this.event_modifiers = [];
    this.event_notification = null;
    this.pending_choice = null;
    this._deferred_build_choice = null;
    this._queued_card_build_choices = [];
    this._pending_era_activations = [];
    this._deferred_auto_event = false;
    this.era_notification = null;
    if (this.game_phase === GamePhase.MAIN) {
      this._start_event_phase();
    }
  }

  _event_card_counts() {
    let count;
    const counts: Data = {};

    const rows = catalog.event_card_counts;
    for (const row of rows) {
      if (!Array.isArray(row) || size(row) < 6) {
        continue;
      }
      const name = row[0];
      if (!present(name) || ["事件卡名稱", "時代關卡名稱"].includes(name)) {
        continue;
      }
      try {
        count = integer(row[5]);
      } catch {
        continue;
      }
      counts[name] = count;
    }
    return counts;
  }

  _initial_event_cards() {
    const counts = this._event_card_counts();
    const cards: any[] = [];
    for (const event of this.structured_events) {
      const name = event.name ?? null;
      if (present(name) && contains(name, "（副本）")) {
        continue;
      }
      const copies = integer(lookup(counts, name, 1) || 1);
      for (const _ of range(Math.max(1, copies))) {
        cards.push({ ...event });
      }
    }
    return cards;
  }

  _draw_event_deck_cards(deck_size: number = EVENT_DECK_SIZE) {
    const pool = this._initial_event_cards();
    if (size(pool) <= deck_size) {
      return pool;
    }
    return this.random.sample(pool, deck_size);
  }

  _event_by_name(name: string) {
    for (const event of this.structured_events) {
      if ((event.name ?? null) === name || (event.id ?? null) === name) {
        return { ...event };
      }
    }
    return null;
  }

  _event_display_payload(event: Data | null = null) {
    event = event || this.current_event;
    return event_display_payload(event, this.event_progress);
  }

  _start_event_phase(): void {
    let result;
    if (present(this.hk_free_base_relocation ?? false)) {
      this.hk_free_base_relocation = false;
      this.log("香港免費根據地遷移窗口已隨新回合開始關閉");
    }
    const event = present(this.event_deck ?? null) ? this.event_deck.draw() : null;
    this.current_event = present(event) ? { ...event } : null;
    this.event_modifiers = this._active_event_modifiers();
    if (!present(this.current_event)) {
      this.event_progress = null;
      this.event_notification = null;
      return;
    }
    const event_type = this.current_event.type ?? null;
    this.event_progress = this._new_event_progress(this.current_event);
    if (event_type === "idle") {
      Object.assign(this.event_progress, { succeeded: true, settled: true, status: "idle" });
      this.log(`Event drawn: ${this.current_event.name ?? null} (no-op)`);
    } else if (event_type === "auto") {
      result = this._apply_auto_event_if_ready();
      if (present(result) && present(result.pending_choice ?? null)) {
        this.log(`Event drawn: ${this.current_event.name ?? null} (auto pending choice)`);
      } else if (present(result) && present(result.deferred ?? null)) {
        this.log(`Event drawn: ${this.current_event.name ?? null} (auto deferred)`);
      } else {
        this.log(`Event drawn: ${this.current_event.name ?? null} (auto)`);
      }
    } else {
      this.log(`Event drawn: ${this.current_event.name ?? null}`);
    }
    this.event_notification = this._event_display_payload();
  }

  _new_event_progress(event: Data) {
    const trigger = (event ?? {}).trigger ?? {};
    const progress: Data = {
      count: 0,
      required: integer(trigger.count ?? 0),
      succeeded: false,
      settled: false,
      status: "active",
    };
    if (((event ?? {}).type ?? null) === "mission") {
      const per_player_required = Math.max(1, integer(trigger.count ?? 1));
      const players = this._non_red_players();
      progress.required = size(players);
      progress.completed_player_ids = [];
      progress.player_progress = Object.fromEntries(
        listOf(players).map((p) => [
          p.id,
          {
            player_id: p.id,
            player_name: p.name,
            count: 0,
            required: per_player_required,
            met: false,
            result: null,
          },
        ]),
      );
    }
    return progress;
  }

  _ensure_event_player_progress(): void {
    let entries, changed, player_id, entry;

    const progress = this.event_progress;
    if (!isRecord(progress)) {
      return;
    }
    if (isRecord(progress.player_progress ?? null)) {
      entries = progress.player_progress;
      const fresh_entries = this._new_event_progress(this.current_event).player_progress ?? {};
      changed = false;
      for (player_id of listOf(entries).filter((pid) => !contains(fresh_entries, pid))) {
        delete entries[player_id];
        changed = true;
      }
      for ([player_id, entry] of pairs(fresh_entries)) {
        if (!contains(entries, player_id)) {
          entries[player_id] = entry;
          changed = true;
        }
      }
      if (present(changed)) {
        this._refresh_event_progress_summary();
      }
      return;
    }
    const fresh = this._new_event_progress(this.current_event);
    entries = fresh.player_progress ?? {};
    let met_ids = new Set([
      ...new Set(listOf(progress.completed_player_ids ?? [])),
      ...new Set(listOf(progress.qualified_player_ids ?? [])),
    ]);
    if (present(progress.succeeded ?? null) && !present(met_ids)) {
      const actor_id = progress.last_actor_id || (progress.settlement_target_player_id ?? null);
      met_ids = contains(entries, actor_id) ? new Set([actor_id]) : new Set(listOf(entries));
    }
    for (player_id of met_ids) {
      if (contains(entries, player_id)) {
        entries[player_id].met = true;
        entries[player_id].count = entries[player_id].required;
      }
    }
    progress.player_progress = entries;
    progress.completed_player_ids ??= [];
    this._refresh_event_progress_summary();
  }

  _refresh_event_progress_summary(): void {
    const progress = this.event_progress;
    const entries = (progress ?? {}).player_progress ?? null;
    if (!isRecord(entries)) {
      return;
    }
    const met_ids = listOf(this._event_progress_player_order(entries)).filter((pid) =>
      present(entries[pid].met ?? null),
    );
    progress.completed_player_ids = met_ids;
    progress.count = size(met_ids);
    progress.required = size(entries);
    const all_met = present(entries) && size(met_ids) === size(entries);
    progress.succeeded = all_met;
    if (!present(progress.settled ?? null) && !present(progress.settlement_started ?? null)) {
      progress.status = present(all_met) ? "success_pending" : "active";
    }
  }

  _event_progress_player_order(entries: any = null) {
    entries = entries != null ? entries : ((this.event_progress ?? {}).player_progress ?? {});
    const count = size(this.players);
    const start = this.round_start_player_index ?? 0;
    const ordered = present(count)
      ? range(count).map((offset) => this.players[(start + offset) % count].id)
      : [];
    return listOf(ordered).filter((pid) => contains(entries, pid));
  }

  _track_event_progress(
    trigger_type: string,
    amount = 1,
    town: string | null = null,
    player: Player | null = null,
  ) {
    const event = this.current_event ?? {};
    const progress = this.event_progress;
    if (
      (event.type ?? null) !== "mission" ||
      !present(progress) ||
      present(progress.settled ?? null) ||
      present(progress.settlement_started ?? null)
    ) {
      return null;
    }
    const trigger = event.trigger ?? {};
    if ((trigger.type ?? null) !== trigger_type) {
      return null;
    }
    if (player == null || !present(event_trigger_actor_allowed(player))) {
      return null;
    }
    if (!present(event_trigger_matches_scope(this.map, this.towns_by_ruler, trigger, town))) {
      return null;
    }
    this._ensure_event_player_progress();
    const entry = lookup(progress.player_progress ?? {}, player?.id ?? null);
    if (entry == null) {
      return null;
    }
    entry.count = integer(entry.count ?? 0) + integer(amount || 1);
    entry.met = entry.count >= integer(entry.required ?? 1);
    this._refresh_event_progress_summary();
    const token = crypto.randomUUID().replaceAll("-", "");
    const stack = (progress._actor_contributions ??= []);
    stack.push({ token, actor_id: player?.id ?? null, actor_name: player?.name ?? null });
    progress.last_actor_id = stack.at(-1).actor_id;
    progress.last_actor_name = stack.at(-1).actor_name;
    progress.last_actor_token = token;
    this.event_notification = this._event_display_payload();
    return { success: true };
  }

  _track_event_purchase(card: Card, original_cost: any = null, player: Player | null = null): Data {
    const event = this.current_event ?? {};
    if (
      (event.type ?? null) !== "mission" ||
      !present(this.event_progress) ||
      present(this.event_progress.settled ?? null)
    ) {
      return { success: true };
    }
    const trigger = event.trigger ?? {};
    if (
      !present(
        event_purchase_trigger_matches(
          this.structured_cards,
          this.support_taxonomy,
          trigger,
          card,
          original_cost,
        ),
      )
    ) {
      return { success: true };
    }
    return this._track_event_progress("buy_card", undefined, undefined, player) || { success: true };
  }

  _event_build_towns_near_own(player: Player, max_steps = 1) {
    let frontier, seen, town, dist;
    const origins = this._organization_towns_for_player(player);
    if (!present(origins)) {
      return [];
    }
    const candidates = new Set<any>();
    for (const origin of origins) {
      frontier = [[origin, 0]];
      seen = new Set([origin]);
      while (present(frontier)) {
        [town, dist] = frontier.shift()!;
        if (dist >= integer(max_steps || 1)) {
          continue;
        }
        for (const nxt of listOf(this._town_neighbors(town)).sort()) {
          if (contains(seen, nxt)) {
            continue;
          }
          seen.add(nxt);
          candidates.add(nxt);
          frontier.push([nxt, dist + 1]);
        }
      }
    }
    return listOf(candidates)
      .sort()
      .filter((town) => this._can_player_build_in_town(player, town))
      .map((town) => ({ town }));
  }

  _draw_player_cards(player: Player, count = 1, source = "effect", trigger_name: any = null) {
    const drawn = player.deck.draw(integer(count || 1));
    player.hand.push(...drawn);
    if (!["refill", "era"].includes(source) && present(drawn)) {
      this._track_event_progress("draw", size(drawn), undefined, player);
    }
    if (present(drawn)) {
      this.log_private_draw(player, drawn, source, trigger_name);
    }
    return drawn;
  }

  _active_event_modifiers() {
    return active_event_modifiers(this.event_modifiers ?? []);
  }

  _event_modifier_active(modifier_type: string) {
    return event_modifier_active(this.event_modifiers ?? [], modifier_type);
  }

  _event_reduce_cost_amount() {
    return event_reduce_cost_amount(this._active_event_modifiers());
  }

  _event_modifier_from_effect(effect: Data) {
    const modifier = { ...(effect ?? {}) };
    const duration = integer(modifier.duration ?? 1);
    modifier.duration = Math.max(1, duration);
    modifier.remaining_turns = integer(modifier.remaining_turns ?? modifier.duration);
    modifier.event_id = (this.current_event ?? {}).id ?? null;
    modifier.event_name = (this.current_event ?? {}).name ?? null;
    return modifier;
  }

  _tick_event_modifiers_at_turn_end(): void {
    let remaining;
    const active: any[] = [];
    for (const modifier of this._active_event_modifiers()) {
      remaining = integer((modifier ?? {}).remaining_turns ?? 1) - 1;
      if (remaining > 0) {
        const next_modifier = { ...modifier };
        next_modifier.remaining_turns = remaining;
        active.push(next_modifier);
      }
    }
    this.event_modifiers = active;
  }

  _town_matches_region_alias(town: string, region: string) {
    return town_matches_region_alias(this.map, this.towns_by_ruler, town, region);
  }

  _event_scoped_card_range(player: Player, card_type: any, target_region: string | null = null) {
    let best: any = null;
    for (const modifier of this._active_event_modifiers()) {
      if (((modifier ?? {}).type ?? null) !== "scoped_card_range") {
        continue;
      }
      const faction = modifier.player_faction ?? null;
      if (present(faction) && (player?.faction_id ?? null) !== faction) {
        continue;
      }
      const allowed_types = new Set(listOf(modifier.card_types ?? []));
      if (present(allowed_types) && !contains(allowed_types, card_type)) {
        continue;
      }
      const mod_region = modifier.target_region ?? null;
      if (present(target_region) && present(mod_region) && target_region !== mod_region) {
        continue;
      }
      const rng = integer(modifier.range ?? 1);
      best = best == null ? rng : Math.max(best, rng);
    }
    return best;
  }

  _event_card_range_context(player: Player, card: Card) {
    const card_type = card?.card_type ?? null;
    let target_region: any = null;
    const scoped_range = this._event_scoped_card_range(player, card_type);
    if (scoped_range != null) {
      for (const modifier of this._active_event_modifiers()) {
        if (
          ((modifier ?? {}).type ?? null) === "scoped_card_range" &&
          contains(new Set(listOf(modifier.card_types ?? [])), card_type)
        ) {
          const faction = modifier.player_faction ?? null;
          if (!present(faction) || (player?.faction_id ?? null) === faction) {
            target_region = modifier.target_region ?? null;
            break;
          }
        }
      }
    }
    return { range_limit: scoped_range || 1, target_region };
  }

  _take_internal_conflict_cards(count: number, reason = "") {
    let ic, placed, suffix;

    const cards: any[] = [];
    for (const _ of range(integer(count || 1))) {
      ic = integer(this.static_purchase_supply.內鬥 ?? 0);
      if (ic > 0) {
        this.static_purchase_supply.內鬥 = ic - 1;
        cards.push(this._starter_card("內鬥"));
        continue;
      }
      placed = 0;
      for (const _ of range(2)) {
        const ds = integer(this.static_purchase_supply.分神 ?? 0);
        if (ds <= 0) {
          break;
        }
        this.static_purchase_supply.分神 = ds - 1;
        cards.push(this._starter_card("分神"));
        placed += 1;
      }
      suffix = present(reason) ? `（${reason}）` : "";
      if (present(placed)) {
        this.log(`內鬥供應已空：以 ${placed} 張分神替代${suffix}`);
      } else {
        this.log(`內鬥與分神供應皆空，無法放置${suffix}`);
      }
    }
    return cards;
  }

  _take_static_purchase_cards(card_name: string, count = 1, reason = "") {
    const cards: any[] = [];
    for (const _ of range(integer(count || 1))) {
      if (contains(STATIC_PURCHASE_CARD_NAMES, card_name)) {
        const supply = integer(lookup(this.static_purchase_supply, card_name, 0) || 0);
        if (supply <= 0) {
          const prefix = present(reason) ? `${reason}：` : "";
          this.log(`${prefix}${card_name}供應已空，無法再放置`);
          break;
        }
        this.static_purchase_supply[card_name] = supply - 1;
      }
      cards.push(this._starter_card(card_name));
    }
    return cards;
  }

  _gain_event_card(player: Player, card_name: string, count = 1) {
    let cards;
    if (card_name === "內鬥") {
      cards = this._take_internal_conflict_cards(count, "event");
      if (present(cards)) {
        player.deck.discard(cards);
        this.log(
          `${player.name} gained ${size(cards)} card(s) (${listOf(cards)
            .map((c) => c?.name ?? String(c))
            .join("、")}) from event`,
        );
      }
      return size(cards);
    }
    cards = this._take_static_purchase_cards(card_name, count, "Event");
    if (present(cards)) {
      player.deck.discard(cards);
      this.log(`${player.name} gained ${size(cards)} ${card_name} from event`);
    }
    return size(cards);
  }

  _topdeck_static_purchase_card(target_player: Player, card_name: string, source_name: any) {
    if (card_name === "內鬥") {
      const cards = this._take_internal_conflict_cards(1, source_name);
      if (!present(cards)) {
        this.log(
          `${source_name}: could not place ${card_name} on ${target_player.name}'s deck because static supply was empty`,
        );
        return [];
      }
      for (const card of cards) {
        target_player.deck.draw_pile.push(card);
      }
      return listOf(cards).map((c) => c?.name ?? String(c));
    }
    if (contains(STATIC_PURCHASE_CARD_NAMES, card_name)) {
      const supply = integer(lookup(this.static_purchase_supply, card_name, 0) || 0);
      if (supply <= 0) {
        this.log(
          `${source_name}: could not place ${card_name} on ${target_player.name}'s deck because static supply was empty`,
        );
        return [];
      }
      this.static_purchase_supply[card_name] = supply - 1;
    }
    target_player.deck.draw_pile.push(this._starter_card(card_name));
    return [card_name];
  }

  _red_player() {
    return listOf(this.players).find((p) => p.faction_id === "red_army") ?? null;
  }

  _event_effect_player(default_player: any, effect: Data) {
    const faction = (effect ?? {}).player_faction ?? null;
    if (!present(faction)) {
      return default_player;
    }
    return listOf(this.players).find((p) => (p?.faction_id ?? null) === faction) ?? default_player;
  }

  _auto_event_target_player(event: Data | null = null) {
    event = event || this.current_event || {};
    return this._event_effect_player(this.current_player(), event?.effect ?? {});
  }

  _apply_auto_event_if_ready() {
    const event = this.current_event ?? {};
    if ((event.type ?? null) !== "auto") {
      return { success: true, skipped: true };
    }
    if (present(this.event_progress) && present(this.event_progress.settled ?? null)) {
      return { success: true, skipped: true };
    }
    if (this.pending_choice != null || present(this._pending_era_activations ?? [])) {
      this._deferred_auto_event = true;
      this.event_progress = this.event_progress || {
        count: 0,
        required: 0,
        succeeded: false,
        settled: false,
      };
      this.event_progress.status = "auto_deferred";
      this.event_notification = this._event_display_payload();
      return { success: true, deferred: true };
    }
    this._deferred_auto_event = false;
    const effect = event.effect ?? {};
    const target_player = this._auto_event_target_player(event);
    const current = this.current_player();
    const target_faction = effect.player_faction ?? null;
    if (
      present(target_faction) &&
      present(target_player) &&
      present(current) &&
      target_player.id !== current.id
    ) {
      this.event_progress = this.event_progress || {
        count: 0,
        required: 0,
        succeeded: false,
        settled: false,
      };
      Object.assign(this.event_progress, {
        succeeded: false,
        settled: false,
        status: "auto_pending",
        auto_target_player_id: target_player.id,
        auto_target_player_name: target_player.name,
        auto_target_faction: target_faction,
      });
      this.event_notification = this._event_display_payload();
      return { success: true, deferred: true, target_player_id: target_player.id };
    }
    const result = this._apply_event_effect(effect, current, "auto") || { success: true };
    this.event_progress = this.event_progress || { count: 0, required: 0 };
    Object.assign(this.event_progress, {
      succeeded: true,
      settled: true,
      status: "auto",
      auto_target_player_id: target_player?.id ?? null,
      auto_target_player_name: target_player?.name ?? null,
      auto_target_faction: target_faction,
    });
    this.event_notification = this._event_display_payload();
    if (present(result.pending_choice ?? null)) {
      return { success: true, pending_choice: true, target_player_id: target_player?.id ?? null };
    }
    return { success: true, applied: true, target_player_id: target_player?.id ?? null };
  }

  _player_camp(player: Player) {
    return player_camp(this.faction_by_id, player);
  }

  _player_matches_camp(player: Player, camp: string) {
    return player_matches_camp(this.faction_by_id, player, camp);
  }

  _players_matching_camp(camp: string) {
    return players_matching_camp(this.faction_by_id, this.players, camp);
  }

  _card_matches_types(card: Card, card_types: any) {
    return card_matches_types(card, card_types);
  }

  _event_build_towns_in_region(player: Player, region: string) {
    const region_towns = new Set(listOf(this._towns_for_region_alias(region)));
    return listOf(region_towns)
      .sort()
      .filter((town) => this._can_player_build_in_town(player, town))
      .map((town) => ({ town, region }));
  }

  _apply_event_effect(effect: Data, player: Player, outcome = "success") {
    effect = effect || { type: "none" };
    const t = effect.type ?? null;
    const count = integer(effect.count ?? 1);
    player = this._event_effect_player(player, effect);
    if ([null, "none"].includes(t)) {
      this.log(`Event ${outcome}: no effect for ${player?.name ?? "player"}`);
      return { success: true, effect: t || "none" };
    }
    let pending_result: any = null;
    if (t === "draw") {
      this._apply_event_effect_draw(player, count);
    } else if (t === "gain_card") {
      this._apply_event_effect_gain_card(player, effect, count);
    } else if (t === "discard_self") {
      pending_result = this._apply_event_effect_discard_self(player, count, outcome);
    } else if (t === "discard_random") {
      this._apply_event_effect_discard_random(player, effect, count, outcome);
    } else if (t === "red_dissolve") {
      pending_result = this._apply_event_effect_red_dissolve(effect, player);
    } else if (t === "add_internal_conflict") {
      this._apply_event_effect_add_internal_conflict(player, count);
    } else if (t === "move") {
      this._apply_event_effect_move(player, count);
    } else if (["reduce_cost", "restrict_build", "ignore_distance", "scoped_card_range"].includes(t)) {
      this._apply_event_effect_modifier(effect);
    } else if (t === "build_organization") {
      pending_result = this._apply_event_effect_build_organization(player);
    } else if (t === "build_organization_in_region") {
      pending_result = this._apply_event_effect_build_organization_in_region(player, effect, count);
    } else if (t === "build_organization_near_own") {
      pending_result = this._apply_event_effect_build_organization_near_own(player, effect, count);
    } else if (t === "topdeck_from_discard") {
      pending_result = this._apply_event_effect_topdeck_from_discard(player, count, outcome);
    } else if (t === "trash_from_hand_or_discard") {
      pending_result = this._apply_event_effect_trash_from_hand_or_discard(player, count, outcome);
    }
    if (pending_result != null) {
      return pending_result;
    }
    this.log(`Event ${outcome} resolved: ${this.current_event.name ?? null} / ${t} for ${player.name}`);
    return { success: true, effect: t };
  }

  _apply_event_effect_draw(player: Player, count: number): void {
    this._draw_player_cards(player, count);
  }

  _apply_event_effect_gain_card(player: Player, effect: Data, count: number): void {
    this._gain_event_card(player, effect.card ?? null, count);
  }

  _apply_event_effect_discard_self(player: Player, count: number, outcome: string) {
    const cards = listOf(player.hand);
    if (!present(cards)) {
      this.log(`Event ${outcome}: ${player.name} has no hand card to discard`);
      return null;
    }
    const choice_count = Math.min(count, size(cards));
    this.log(`Event ${outcome}: ${player.name} must discard ${choice_count} hand card(s)`);
    this._set_pending_multi_card_choice(
      player,
      "event_discard_self",
      cards,
      `${this.current_event.name ?? null}：請選擇 ${choice_count} 張手牌棄掉。`,
      choice_count,
      {
        source_name: this.current_event.name ?? null,
        context: { event_discard_self_count: count, event_discard_self_outcome: outcome },
      },
    );
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_discard_random(player: Player, effect: Data, count: number, outcome: string): void {
    let discarded = 0;
    for (const _ of range(Math.min(count, size(player.hand)))) {
      const card = this.random.choice(player.hand);
      removeItem(player.hand, card);
      player.deck.discard([card]);
      discarded += 1;
    }
    if (present(discarded)) {
      this.log(`Event ${outcome}: ${player.name} discarded ${discarded} random hand card(s)`);
    } else {
      this.log(`Event ${outcome}: no eligible hand cards to discard for ${player.name}`);
    }
  }

  _event_red_dissolve_targets(owner: Player, scope: any) {
    let town, n;

    const red = this._red_player();
    const targets: any[] = [];
    for ([town, n] of pairs(owner.organizations ?? {})) {
      if (n <= 0) {
        continue;
      }
      if (!present(event_trigger_matches_scope(this.map, this.towns_by_ruler, { scope }, town))) {
        continue;
      }
      if (!present(this._can_dissolve_base_target(owner, town)[0])) {
        continue;
      }
      if (!present(red?.hand) && this._requires_dissolve_discard(red, owner)) {
        continue;
      }
      targets.push({ id: `${owner.id}:${town}`, player_id: owner.id, town, label: `${owner.name}｜${town}` });
    }
    return targets;
  }

  _apply_event_effect_red_dissolve(effect: Data, player: Player) {
    const red = this._red_player();
    if (!present(red) || player == null || player === red) {
      return null;
    }
    const targets = this._event_red_dissolve_targets(player, effect.scope ?? null);
    if (!present(targets)) {
      this.log(`Event failure: no legal organization to dissolve for ${player.name}`);
      return null;
    }
    this._set_pending_target_choice(
      red,
      "event_red_dissolve",
      targets,
      `${this.current_event.name ?? null}：紅軍選擇要瓦解 ${player.name} 的組織。`,
      {
        source_name: this.current_event.name ?? null,
        context: { event_red_dissolve_target_player_id: player.id },
      },
    );
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_add_internal_conflict(player: Player, count: number): void {
    this._gain_event_card(player, "內鬥", count);
  }

  _apply_event_effect_move(player: Player, count: number): void {
    player.moves_left += count;
  }

  _apply_event_effect_modifier(effect: Data): void {
    this.event_modifiers.push(this._event_modifier_from_effect(effect));
  }

  _apply_event_effect_build_organization(player: Player) {
    const towns = listOf(this.map.towns ?? {})
      .sort()
      .filter((town) => this._can_player_build_in_town(player, town))
      .map((town) => ({ town }));
    if (!present(towns)) {
      return null;
    }
    this._set_pending_town_choice(
      player,
      "event_build_organization",
      towns,
      `${this.current_event.name ?? null}：選擇要建立組織的城鎮。`,
      { source_name: this.current_event.name ?? null },
    );
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_build_organization_in_region(player: Player, effect: Data, count: number) {
    const region = effect.region ?? null;
    const towns = this._event_build_towns_in_region(player, region);
    if (!present(towns)) {
      this.log(`${this.current_event.name ?? null}：${player.name} 在指定區域內沒有合法的城鎮可以建立組織`);
      return null;
    }
    this._set_pending_town_choice(
      player,
      "event_build_organization",
      towns,
      `${this.current_event.name ?? null}：在指定區域免費建立 ${Math.min(count, size(towns))} 個組織。`,
      {
        source_name: this.current_event.name ?? null,
        count: Math.min(count, size(towns)),
        region: region,
        free: present(effect.free ?? true),
        ignore_distance: present(effect.ignore_distance ?? true),
      },
    );
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_build_organization_near_own(player: Player, effect: Data, count: number) {
    const max_steps = integer(effect.max_steps ?? 1);
    const source_name = (this.current_event ?? {}).name ?? null;
    const towns = this._event_build_towns_near_own(player, max_steps);
    if (!present(towns)) {
      this.log(`${source_name}：${player.name} 在己方組織附近沒有合法的城鎮可以建立組織`);
      return null;
    }
    this._set_pending_town_choice(
      player,
      "event_build_organization",
      towns,
      `${source_name}：在己方組織 ${max_steps} 格內免費建立 ${Math.min(count, size(towns))} 個組織。`,
      { source_name: source_name, count: Math.min(count, size(towns)) },
    );
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_topdeck_from_discard(player: Player, count: number, outcome: string) {
    const cards = listOf(player.deck.discard_pile);
    if (!present(cards)) {
      this.log(`Event ${outcome}: ${player.name} has no discard card to topdeck`);
      return null;
    }
    const choice_count = Math.min(count, size(cards));
    if (choice_count === 1) {
      this._set_pending_card_choice(
        player,
        "event_topdeck_from_discard",
        cards,
        `${this.current_event.name ?? null}：從棄牌堆選 1 張牌置於牌庫頂。`,
        { source_name: this.current_event.name ?? null },
      );
    } else {
      this._set_pending_multi_card_choice(
        player,
        "event_topdeck_from_discard",
        cards,
        `${this.current_event.name ?? null}：從棄牌堆選 ${choice_count} 張牌置於牌庫頂。`,
        choice_count,
        { source_name: this.current_event.name ?? null },
      );
    }
    return { success: true, pending_choice: true };
  }

  _apply_event_effect_trash_from_hand_or_discard(player: Player, count: number, outcome: string) {
    const cards = [
      ...listOf(player.hand).map((card) => ({ card, zone: "hand", zone_label: "手牌" })),
      ...listOf(player.deck.discard_pile).map((card) => ({ card, zone: "discard", zone_label: "棄牌堆" })),
    ];
    if (!present(cards)) {
      this.log(`Event ${outcome}: ${player.name} has no hand/discard card to remove`);
      return null;
    }
    const choice_count = Math.min(count, size(cards));
    const prompt = `${this.current_event.name ?? null}：請從己方手牌或棄牌堆中移除 ${choice_count} 張牌。`;
    if (choice_count === 1) {
      this._set_pending_card_choice(player, "trash_from_hand_or_discard", cards, prompt, {
        source_name: this.current_event.name ?? null,
        count: 1,
      });
    } else {
      this._set_pending_multi_card_choice(player, "trash_from_hand_or_discard", cards, prompt, choice_count, {
        source_name: this.current_event.name ?? null,
      });
    }
    return { success: true, pending_choice: true };
  }

  _is_event_settlement_boundary(): boolean {
    const event = this.current_event ?? {};
    const progress = this.event_progress;
    if (
      (event.type ?? null) !== "mission" ||
      !present(progress) ||
      present(progress.settled ?? null) ||
      present(progress.settlement_started ?? null)
    ) {
      return false;
    }
    if (!present(this.players)) {
      return false;
    }
    const next_index = (this.current_player_index + 1) % size(this.players);
    return next_index === (this.round_start_player_index ?? 0);
  }

  _begin_event_settlement(): boolean {
    let entry, met, count;
    const event = this.current_event ?? {};
    const progress = this.event_progress;
    if (
      (event.type ?? null) !== "mission" ||
      !present(progress) ||
      present(progress.settled ?? null) ||
      present(progress.settlement_started ?? null)
    ) {
      return false;
    }
    this._ensure_event_player_progress();
    const entries = progress.player_progress ?? {};
    const trigger = event.trigger ?? {};
    if ((trigger.type ?? null) === "end_turn_state") {
      for (const candidate of this._non_red_players()) {
        entry = lookup(entries, candidate.id);
        if (entry == null) {
          continue;
        }
        [met, count] = event_state_condition_met(this.map, this.towns_by_ruler, trigger, candidate);
        entry.count = integer(count || 0);
        entry.met = present(met);
      }
    }
    const queue: any[] = [];
    const succeeded_names: any[] = [];
    const failed_names: any[] = [];
    for (const player_id of this._event_progress_player_order(entries)) {
      entry = entries[player_id];
      const outcome = present(entry.met ?? null) ? "success" : "failure";
      entry.result = outcome;
      queue.push({ player_id, outcome });
      (outcome === "success" ? succeeded_names : failed_names).push(entry.player_name || player_id);
    }
    progress.settlement_started = true;
    progress.settlement_queue = queue;
    progress.qualified_player_ids = listOf(queue)
      .filter((item) => item.outcome === "success")
      .map((item) => item.player_id);
    progress.status = "settling";
    this._refresh_event_progress_summary();
    this.log(
      `事件結算（整輪結束）：${event.name ?? null}｜成功：${succeeded_names.join("、") || "無"}｜失敗：${failed_names.join("、") || "無"}`,
    );
    this.event_notification = this._event_display_payload();
    return true;
  }

  _continue_event_settlement() {
    const progress = this.event_progress;
    if (
      !present(progress) ||
      !present(progress.settlement_started ?? null) ||
      present(progress.settled ?? null)
    ) {
      return null;
    }
    const event = this.current_event ?? {};
    while (!(this.pending_choice != null)) {
      const queue = progress.settlement_queue ?? [];
      if (!present(queue)) {
        return this._finalize_event_settlement();
      }
      const item = queue.shift();
      const player = listOf(this.players).find((p) => p.id === (item.player_id ?? null)) ?? null;
      if (player == null) {
        continue;
      }
      const outcome = item.outcome ?? null;
      const effect = outcome === "success" ? (event.success ?? null) : (event.failure ?? null);
      this._apply_event_effect(effect || { type: "none" }, player, outcome);
    }
    this.event_notification = this._event_display_payload();
    return { success: true, pending_choice: true };
  }

  _finalize_event_settlement() {
    const event = this.current_event ?? {};
    const progress = this.event_progress;
    const results = listOf(Object.values(progress.player_progress ?? {})).map((entry) => entry.result ?? null);
    progress.settlement_queue = [];
    progress.settled = true;
    if (present(results) && listOf(results).every((result) => result === "success")) {
      progress.status = "success";
    } else if (listOf(results).some((result) => result === "success")) {
      progress.status = "mixed";
    } else {
      progress.status = "failure";
    }
    progress.succeeded = present(results) && listOf(results).every((result) => result === "success");
    if (
      (event.name ?? null) === "香港抗暴之戰" &&
      listOf(this.players).some((pl) => (pl?.faction_id ?? null) === "hong_kong")
    ) {
      this._open_hong_kong_base_relocation_window();
    }
    this.event_notification = this._event_display_payload();
    return { success: true, settled: true };
  }

  _settle_current_event() {
    this._begin_event_settlement();
    return this._continue_event_settlement() || { success: true };
  }

  _is_inside_wall_town(town: string) {
    return is_inside_wall_town(this.map, town);
  }

  _player_organization_scope_counts(player: Player, include_shared = false) {
    return player_organization_scope_counts(this.map, this.faction_by_id, this.players, player, include_shared);
  }

  _towns_for_region_alias(region: string) {
    return towns_for_region_alias(this.map, this.towns_by_ruler, region);
  }

  _assign_factions(players_data: [string, string][], factions: any = null): void {
    let player_id, name, p, faction;
    if (present(factions)) {
      for ([player_id, name] of players_data) {
        const faction_id = lookup(factions, player_id);
        p = new Player(name, faction_id);
        p.id = player_id;
        this.players.push(p);
      }
      return;
    }
    const red = listOf(this.factions).find((f) => f.id === "red_army") ?? null;
    const others = listOf(this.factions).filter((f) => f.id !== "red_army");
    this.random.shuffle(others);
    const selected = [...[red], ...others.slice(0, size(players_data) - 1)];
    this.random.shuffle(selected);
    for ([[player_id, name], faction] of zip(players_data, selected)) {
      p = new Player(name, faction.id);
      p.id = player_id;
      this.players.push(p);
    }
  }

  _is_starter_support_card(support_name: string) {
    return is_starter_support_card(this.support_taxonomy, support_name);
  }

  _init_decks(): void {
    let starter;
    for (const p of this.players) {
      starter = [];
      for (const _ of range(7)) {
        starter.push(new Card("追隨者", "propaganda", { propaganda: 1 }));
      }
      for (const _ of range(3)) {
        starter.push(new Card("樂捐者", "money", { money: 1 }));
      }
      if (p.faction_id === "red_army") {
        starter.push(this._make_support_card("紅軍奧援"));
      }
      p.deck = new Deck(starter, this.random);
      p.hand = p.deck.draw(5);
    }
  }

  _support_card_runtime_type(name: string) {
    return support_card_runtime_type(name);
  }

  _support_card_cost(support_name: string) {
    return support_card_cost(this.support_taxonomy, support_name);
  }

  _make_support_card(support_name: string, variant_index = 0) {
    return make_support_card(this.support_taxonomy, support_name, variant_index);
  }

  _static_purchase_cards() {
    const cards: any[] = [];
    for (const name of STATIC_PURCHASE_CARD_NAMES) {
      for (const c of this.structured_cards) {
        if ((c.name ?? null) === name) {
          cards.push(new Card(c.name, c.type, c.resources ?? {}));
          break;
        }
      }
    }
    return cards;
  }

  _initial_purchase_area() {
    const cards = this._static_purchase_cards();
    cards.push(...this._draw_purchase_cards(5));
    return cards;
  }

  _initial_purchase_deck() {
    let variant_index: number, region, copies, deck_cards;
    const support_pool: any[] = [];
    for (const entry of this.support_taxonomy) {
      const name = entry.name ?? null;
      if (!present(name) || this._is_starter_support_card(name)) {
        continue;
      }
      for ([variant_index, region] of indexed(entry.regions ?? [])) {
        copies = integer(region.copies || 0);
        if (copies <= 0) {
          continue;
        }
        support_pool.push(...range(copies).map((_) => this._make_support_card(name, variant_index)));
      }
    }
    const general_pool: any[] = [];
    const excluded = new Set([
      ...new Set(listOf(STATIC_PURCHASE_CARD_NAMES)),
      ...new Set(["追隨者", "樂捐者"]),
    ]);
    for (const card of this.structured_cards) {
      if (contains(excluded, card.name ?? null)) {
        continue;
      }
      copies = integer(card.copies || card.count || 1);
      for (const _ of range(Math.max(1, copies))) {
        general_pool.push(new Card(card.name, card.type, card.resources ?? {}));
      }
    }
    if (this.market_mode === "all_cards") {
      deck_cards = [...support_pool, ...general_pool];
    } else {
      this.random.shuffle(support_pool);
      const support_sample = support_pool.slice(0, 18);
      this.random.shuffle(general_pool);
      const general_sample = general_pool.slice(0, 35);
      deck_cards = [...support_sample, ...general_sample];
    }
    this.random.shuffle(deck_cards);
    return new Deck(deck_cards, this.random);
  }

  _draw_purchase_cards(count: number) {
    if (!present(this.purchase_deck ?? null)) {
      return [];
    }
    const drawn = this.purchase_deck.draw(count);
    if (size(drawn) < count) {
      if (!present(this.purchase_deck.draw_pile) && !present(this.purchase_deck.discard_pile)) {
        this.purchase_deck = this._initial_purchase_deck();
        drawn.push(...this.purchase_deck.draw(count - size(drawn)));
      }
    }
    return drawn;
  }

  _return_removed_card_to_purchase_supply(card: Card) {
    const card_name = card?.name ?? String(card);
    const static_names = new Set(listOf(this._static_purchase_cards()).map((c) => c?.name ?? String(c)));
    if (contains(static_names, card_name)) {
      // Zero is a real supply count. Returning the final owned copy must not mint a second card.
      this.static_purchase_supply[card_name] = (this.static_purchase_supply[card_name] ?? 0) + 1;
      this.log(`${card_name} returned to static purchase supply`);
      return { zone: "static_supply", name: card_name, count: this.static_purchase_supply[card_name] };
    }
    if (present(this.purchase_deck ?? null)) {
      this.purchase_deck.discard([card]);
      this.log(`${card_name} returned to purchase deck discard`);
      return { zone: "deck_discard", name: card_name };
    }
    return null;
  }

  _remove_card_from_game(card: Card) {
    const card_name = card?.name ?? String(card);
    this.log(`${card_name} was removed from game`);
    return { zone: "removed", name: card_name };
  }

  _town_neighbors(town: string) {
    return town_neighbors(this.map, town);
  }

  _towns_within_steps(origins: any, max_steps = 1) {
    return towns_within_steps(this.map, origins, max_steps);
  }

  _card_build_town_choices(player: Player, effect: Data) {
    let candidates, source_towns, max_steps;
    if (present(this._event_modifier_active("restrict_build"))) {
      return [];
    }
    if (!present(player)) {
      return [];
    }
    const build_range = (effect ?? {}).range ?? 1;
    const all_towns = new Set(listOf(this.map.towns ?? {}));
    if (build_range === "ignore_distance") {
      candidates = all_towns;
    } else {
      source_towns = this._organization_towns_for_player(player);
      if (!present(source_towns)) {
        return [];
      }
      max_steps = integer(build_range || 1) + integer(player?.build_range_bonus ?? 0);
      candidates = this._towns_within_steps(source_towns, max_steps);
      if (present(this._player_has_ability(player, "安全屋"))) {
        const inner_towns = new Set(listOf(this._towns_for_region_alias("china")));
        for (const town of intersection(this._towns_within_steps(source_towns, max_steps + 1), inner_towns))
          candidates.add(town);
      }
    }
    let fallback_towns: any = null;
    if (build_range === "ignore_distance") {
      fallback_towns = this._restricted_build_fallback_towns(player, (effect ?? {}).inner_fallback_range ?? 0);
    }
    const choices: any[] = [];
    for (const town of listOf(candidates).sort()) {
      if (present(this._red_army_base_build_blocked(player?.faction_id ?? null, town))) {
        continue;
      }
      if (!this._can_player_build_in_town(player, town)) {
        continue;
      }
      if (build_range === "ignore_distance" && present(this._ignore_distance_build_restricted(player, town))) {
        if (!contains(fallback_towns, town)) {
          continue;
        }
      }
      choices.push({ town });
    }
    return choices;
  }

  _player_has_org_within_steps_of_player(
    source_player: Player,
    target_player: Player,
    max_steps = 1,
    target_region: string | null = null,
    include_shared_source = true,
  ) {
    return player_has_org_within_steps_of_player(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      source_player,
      target_player,
      max_steps,
      target_region,
      include_shared_source,
    );
  }

  _find_target_town_within_steps_of_player(
    source_player: Player,
    target_player: Player,
    max_steps = 1,
    target_region: string | null = null,
  ) {
    return find_target_town_within_steps_of_player(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      source_player,
      target_player,
      max_steps,
      target_region,
    );
  }

  _action_engine_cards() {
    const engine = this.action_engine ?? null;
    return engine != null ? (engine?.cards ?? {}) : {};
  }

  _card_build_effects(card: Card) {
    return card_build_effects(this._action_engine_cards(), card);
  }

  _card_dissolve_effects(card: Card) {
    return card_dissolve_effects(this._action_engine_cards(), card);
  }

  _card_can_queue_map_action(player: Player, card: Card) {
    let tier, region_index, effect_type;
    if (present(this._card_build_effects(card)) || present(this._card_dissolve_effects(card))) {
      return true;
    }
    if ((card?.card_type ?? null) !== "support") {
      return false;
    }
    [tier, region_index] = this._support_card_tier(player, card);
    [effect_type] = this._resolve_support_card_effect(card?.name ?? String(card), tier, region_index);
    return (
      [
        "interactive_build_anywhere_inner",
        "interactive_build_near_inner",
        "interactive_dissolve_many_near",
        "interactive_dissolve_and_build",
        "interactive_dissolve_self_and_enemy",
      ].includes(effect_type ?? "") && this._support_card_has_legal_target(player, card, 1)
    );
  }

  _choice_is_card_map_interaction(choice: Data | null) {
    return choice_is_card_map_interaction(choice);
  }

  _card_action_legality(player: Player, card: Card) {
    const build_effects = this._card_build_effects(card);
    if (present(build_effects) && !present(this._card_build_town_choices(player, build_effects[0]))) {
      return { playable: false, reason: "目前沒有城鎮可以建立組織。", no_legal_build_town: true };
    }
    if (
      (card?.card_type ?? null) === "support" &&
      !present(this._support_card_has_legal_target(player, card, 1))
    ) {
      return { playable: false, reason: "這張奧援卡目前沒有合法目標。", no_legal_target: true };
    }
    return { playable: true };
  }

  _project_card_legality(player: Player, card: Card) {
    const legality = this._card_action_legality(player, card);
    if (player.id !== this.ai_red_army_player_id || !legality.playable) return legality;
    if (["爆料黑幕", "產業滲透"].includes(card.name)) return { playable: false };
    if (!["武裝者", "武裝小隊", "武裝集團", "派遣間諜", "內應間諜", "離間"].includes(card.name)) return legality;
    // Limit targeting to public board information and hand counts, never other hands' contents.
    const target_ids = this.players.filter(p => p !== player &&
      (card.name === "離間" || !this._ranged_card_error(player, card, p))).map(p => p.id);
    return { playable: target_ids.length > 0, target_ids };
  }

  _card_can_queue_build(card: Card) {
    return card_can_queue_build(this._action_engine_cards(), card);
  }

  _remaining_card_build_entitlements() {
    let total = this._build_choice_entitlement_count(this.pending_choice);
    total += sum(
      listOf(this._queued_card_build_choices).map((choice) => this._build_choice_entitlement_count(choice)),
    );
    return total;
  }

  _activate_next_queued_card_build(player: Player) {
    let choice, remaining, response: Data;
    let unresolved = 0;
    while (present(this._queued_card_build_choices)) {
      choice = this._queued_card_build_choices.shift()!;
      unresolved += this._build_choice_entitlement_count(choice);
      if (!present(this._refresh_queued_card_map_choice(player, choice))) {
        this.log(
          `${player.name} 有排隊中的地圖卡牌效果（來自${choice.source_name || "卡牌"}），但目前沒有合法目標`,
        );
        choice.is_final_confirmation = true;
        this._settle_deferred_card_play_triggers(player, choice);
        if (this.pending_choice != null) {
          return { success: true, pending_choice: true };
        }
        continue;
      }
      this.pending_choice = choice;
      unresolved -= this._build_choice_entitlement_count(choice);
      remaining = this._refresh_card_build_choice_projection();
      response = { success: true, pending_choice: true };
      if (present(remaining)) {
        response.remaining_builds = remaining;
      }
      return response;
    }
    if (present(unresolved)) {
      return {
        success: true,
        no_more_valid_towns: true,
        remaining_builds_unresolved: unresolved,
        remaining_builds: 0,
      };
    }
    return { success: true, remaining_builds: 0 };
  }

  _resume_card_build_queue_if_idle(player: Player) {
    let remaining, response: Data;
    if (this.pending_choice != null) {
      return null;
    }
    if (isRecord(this._deferred_build_choice)) {
      const deferred_player_id = this._deferred_build_choice.player_id ?? null;
      const current_player_id = this.current_player()?.id ?? null;
      if (deferred_player_id != null && deferred_player_id !== current_player_id) {
        this._deferred_build_choice = null;
        return null;
      }
      this.pending_choice = this._deferred_build_choice;
      this._deferred_build_choice = null;
      remaining = this._refresh_card_build_choice_projection();
      response = { success: true, pending_choice: true };
      if (present(remaining)) {
        response.remaining_builds = remaining;
      }
      return response;
    }
    if (present(this._queued_card_build_choices)) {
      return this._activate_next_queued_card_build(player);
    }
    return null;
  }

  _resolve_underground_party(player: Player, count = 3) {
    if (!present(this.purchase_deck ?? null)) {
      return { error: "Purchase deck unavailable" };
    }
    const choices = this.purchase_deck.draw(count);
    if (!present(choices)) {
      return { error: "Purchase deck empty" };
    }
    this._set_pending_card_choice(
      player,
      "underground_party",
      choices,
      "地下黨：從購買區牌庫頂拿取3張牌，任選其中1張加入手牌，其餘移除。",
    );
    this.log(`${player.name} revealed 3 cards for 地下黨`);
    return { pending_choice: true };
  }

  _org_exp_repeat_qualifying_cards(player: Player, min_cost: any) {
    const cards: any[] = [];
    for (const card of listOf(player.hand)) {
      const cost = this._card_purchase_cost(card) ?? {};
      const total = integer(cost.money ?? 0) + integer(cost.propaganda ?? 0);
      if (total >= min_cost) {
        cards.push(card);
      }
    }
    return cards;
  }

  _maybe_prompt_org_exp_repeat_build(player: Player, context: any) {
    const effect = isRecord(context) ? ((context ?? {}).effect ?? null) : null;
    const min_cost = integer((effect ?? {}).repeat_on_discard_min_cost || 0);
    if (!present(min_cost)) {
      return null;
    }
    const qualifying = this._org_exp_repeat_qualifying_cards(player, min_cost);
    if (!present(qualifying)) {
      return null;
    }
    if (!present(this._card_build_town_choices(player, effect))) {
      return null;
    }
    const card_name = context.card_name || context.source_name || "組織經驗甲";
    this._set_pending_option_choice(
      player,
      "org_exp_repeat_prompt",
      [{ label: "不再建立" }, { label: `棄1張購買費用${min_cost}點以上的牌，再建立1次` }],
      `${card_name}：是否要從手上棄掉1張購買費用${min_cost}點以上的牌，再建立1個組織？`,
      { source_name: card_name, context: { ...context } },
    );
    return { pending_choice: true };
  }

  _continue_era_and_event_flows(): Data | null {
    if (this.pending_choice != null) {
      return null;
    }
    const show_strength_result = this._continue_show_strength_choice_queue();
    if (this.pending_choice != null) {
      return show_strength_result;
    }
    const guerrilla_result = this._continue_guerrilla_choice_queue();
    if (this.pending_choice != null) {
      return guerrilla_result;
    }
    const era_result = this._continue_era_activation_queue();
    if (this.pending_choice != null) {
      return { success: true, pending_choice: true, source: "era" };
    }
    if (present(era_result) && present(era_result.error ?? null)) {
      return era_result;
    }
    const settlement_result = this._continue_pending_turn_end();
    if (this.pending_choice != null) {
      return { success: true, pending_choice: true, source: "event" };
    }
    const event_result = this._continue_deferred_auto_event() || settlement_result;
    if (this.pending_choice != null) {
      return { success: true, pending_choice: true, source: "event" };
    }
    if (present(this.era_blocks_turn_handoff ?? false)) {
      this.era_blocks_turn_handoff = false;
      this._hand_off_after_turn_end();
      if (this.pending_choice != null) {
        return { success: true, pending_choice: true, source: "turn_handoff" };
      }
      return event_result || { success: true, turn_handoff: true };
    }
    return event_result;
  }

  _continue_deferred_auto_event() {
    if (!present(this._deferred_auto_event ?? false) || this.pending_choice != null) {
      return null;
    }
    return this._apply_auto_event_if_ready();
  }

  _support_card_effect_text(card_name: string, tier: any, region_index: number | null) {
    return support_card_effect_text(this.support_taxonomy, card_name, tier, region_index);
  }

  _resolve_support_card_effect(card_name: string, tier: any, region_index: number | null) {
    return resolve_support_card_effect(this.support_taxonomy, card_name, tier, region_index);
  }

  _interactive_support_build_towns(player: Player, near_only = false) {
    let reachable;
    const inner_towns = new Set(listOf(this._towns_for_region_alias("china")));
    const near_towns = this._restricted_build_fallback_towns(player, 1, true);
    if (present(near_only)) {
      reachable = intersection(near_towns, inner_towns);
    } else {
      reachable = new Set(
        listOf(inner_towns).filter(
          (town) =>
            contains(near_towns, town) || !present(this._ignore_distance_build_restricted(player, town)),
        ),
      );
    }
    return listOf(reachable)
      .sort()
      .filter((town) => this._can_player_build_in_town(player, town))
      .map((town) => ({ town }));
  }

  _target_players_for_interaction(player: Player, target_player_id: string | null = null) {
    return target_players_for_interaction(this.players, player, target_player_id);
  }

  _interactive_support_dissolve_targets(
    player: Player,
    require_self_sacrifice = false,
    max_steps = 1,
    target_players: any = null,
    target_region: string | null = null,
    include_shared_source = false,
    pre_reserved_shield_discards = 0,
    exclude_target_keys: any = null,
  ) {
    return interactive_support_dissolve_targets(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      require_self_sacrifice,
      max_steps,
      target_players,
      target_region,
      include_shared_source,
      this.ability_templates,
      pre_reserved_shield_discards,
      exclude_target_keys,
    );
  }

  _interactive_support_dissolve_targets_near_town(
    player: Player,
    origin_town: any,
    max_steps = 1,
    target_players: any = null,
    target_region: string | null = null,
    excluded_target: any = null,
    pre_reserved_shield_discards = 0,
    exclude_target_keys: any = null,
  ) {
    return interactive_support_dissolve_targets_near_town(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      origin_town,
      max_steps,
      target_players,
      target_region,
      excluded_target,
      this.ability_templates,
      pre_reserved_shield_discards,
      exclude_target_keys,
    );
  }

  _interactive_support_discard_targets_near(
    player: Player,
    max_steps = 1,
    target_players: any = null,
    target_region: string | null = null,
    include_shared_source = false,
  ) {
    return interactive_support_discard_targets_near(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      max_steps,
      target_players,
      target_region,
      include_shared_source,
    );
  }

  _can_replace_dissolved_org_with_own(player: Player, target_player: Player, town: string) {
    if (!present(player) || !present(target_player) || !present(town) || !this._has_org_supply(player)) {
      return false;
    }
    if (!contains(target_player.organizations, town)) {
      return false;
    }
    if (!present(this._can_dissolve_base_target(target_player, town)[0])) {
      return false;
    }
    const original_count = target_player.organizations[town];
    try {
      if (original_count <= 1) {
        delete target_player.organizations[town];
      } else {
        target_player.organizations[town] = original_count - 1;
      }
      return this._can_player_build_in_town(player, town);
    } finally {
      target_player.organizations[town] = original_count;
    }
  }

  _interactive_support_sacrifice_towns(
    player: Player,
    max_steps = 1,
    target_players: any = null,
    target_region: string | null = null,
    include_shared_source = false,
  ) {
    return interactive_support_sacrifice_towns(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      max_steps,
      target_players,
      target_region,
      include_shared_source,
    );
  }

  _gain_red_support_printed_resources(player: Player, card: Card): void {
    card.resources = { money: 1, propaganda: 1 };
    player.resources.money += 1;
    player.resources.propaganda += 1;
    this._apply_era_resource_card_bonus(player, card);
    this.log(`${player.name} 使用紅軍奧援作為資源，取得1資金與1宣傳`);
  }

  _imitate_topdeck_targets(player: Player) {
    const has_deck_card = (other: any): any => {
      const deck = other?.deck ?? null;
      if (deck == null) {
        return false;
      }
      return present(deck?.draw_pile ?? null) || present(deck?.discard_pile ?? null);
    };
    return listOf(this.players)
      .filter((other) => other !== player && has_deck_card(other))
      .map((other) => ({ id: other?.id ?? null, label: other?.name ?? String(other?.id ?? "") }));
  }

  _prompt_imitate_topdeck_target(player: Player) {
    const targets = this._imitate_topdeck_targets(player);
    if (!present(targets)) {
      this.log(`${player.name} 打出模仿戰術，但目前沒有其他玩家的牌庫頂牌可模仿`);
      return { success: true, no_target: true };
    }
    this._set_pending_target_choice(
      player,
      "imitate_topdeck_target",
      targets,
      "模仿戰術：選擇 1 位玩家，展示其牌庫頂牌，本回合可以使用該牌。",
      { source_name: "模仿戰術" },
    );
    return { pending_choice: true };
  }

  _perform_imitate_topdeck(player: Player, target_id: any) {
    const target = listOf(this.players).find((p) => (p?.id ?? null) === target_id) ?? null;
    if (target == null || target === player) {
      return { error: "Invalid imitate target" };
    }
    const drawn = target.deck.draw(1);
    if (!present(drawn)) {
      this.log(`${target.name} 沒有牌庫頂牌可供 ${player.name} 模仿`);
      return { success: true, no_target: true };
    }
    const borrowed = drawn[0];
    borrowed._return_to_owner_topdeck = target.id;
    player.hand.push(borrowed);
    this.log(`${player.name} 模仿了 ${target.name} 的牌庫頂牌 ${borrowed?.name ?? String(borrowed)}`);
    return {
      success: true,
      imitated_card: borrowed?.name ?? null,
      target_player_id: target?.id ?? null,
      target_player_name: target?.name ?? null,
    };
  }

  _execute_support_card(player: Player, card: Card): Data {
    let tier, region_index, matched, effect_type, payload, response, target, count, cards;
    const card_name = card?.name ?? String(card);
    [tier, region_index, matched] = this._support_card_tier(player, card);
    [effect_type, payload] = this._resolve_support_card_effect(card_name, tier, region_index);
    const interaction_started = this._start_support_interaction(
      player,
      card_name,
      tier,
      region_index,
      effect_type,
      payload,
    );
    if (present(interaction_started)) {
      this.log(`${player.name} started interactive support resolution for ${card_name} at tier ${tier}`);
      response = {
        tier,
        matched_rulers: matched,
        effect_type,
        effect_text: this._support_card_effect_text(card_name, tier, region_index),
        pending_choice: true,
      };
      if (isRecord(interaction_started)) {
        Object.assign(
          response,
          Object.fromEntries(
            pairs(interaction_started).filter(([key, value]) =>
              ["queued_map_choice", "remaining_builds"].includes(key),
            ),
          ),
        );
      }
      return response;
    }
    const interactive_effect_types = new Set([
      "interactive_build_anywhere_inner",
      "interactive_build_near_inner",
      "interactive_dissolve_many_near",
      "interactive_dissolve_self_and_enemy",
      "interactive_dissolve_and_build",
      "force_discard_near",
    ]);
    if (contains(interactive_effect_types, effect_type)) {
      this.log(`${card_name} had no legal target; no interactive effect was applied`);
      return {
        tier,
        matched_rulers: matched,
        effect_type,
        effect_text: this._support_card_effect_text(card_name, tier, region_index),
        no_legal_target: true,
      };
    }
    if (effect_type === "gain_resource") {
      player.resources.money += integer(payload?.money ?? 0);
      player.resources.propaganda += integer(payload?.propaganda ?? 0);
    } else if (effect_type === "red_support_draw_and_pass") {
      this._draw_player_cards(player, integer(payload?.draw ?? 0), undefined, card_name);
      const current_faction = lookup(this.faction_by_id, player.faction_id, {});
      const current_camp = current_faction.camp ?? null;
      const pending_red_target = this._resolve_red_support_target_choice(player, card);
      if (pending_red_target && present(pending_red_target.pending_choice ?? null)) {
        return {
          tier,
          matched_rulers: matched,
          effect_type,
          effect_text: this._support_card_effect_text(card_name, tier, region_index),
          pending_choice: true,
          card_moved_out_of_play: true,
        };
      }
      if (current_camp === "red_army") {
        target =
          listOf(this.players).find(
            (p) => p !== player && (lookup(this.faction_by_id, p.faction_id, {}).camp ?? null) !== "red_army",
          ) ?? null;
      } else {
        target =
          listOf(this.players).find(
            (p) => p !== player && (lookup(this.faction_by_id, p.faction_id, {}).camp ?? null) === "red_army",
          ) ?? null;
      }
      if (target != null) {
        target.deck.discard([card]);
        this.log(`${player.name} passed ${card_name} to ${target.name}'s discard pile`);
        return {
          tier,
          matched_rulers: matched,
          effect_type,
          effect_text: this._support_card_effect_text(card_name, tier, region_index),
          moved_to_player_id: target?.id ?? null,
          moved_to_player_name: target.name,
          card_moved_out_of_play: true,
        };
      }
    } else if (effect_type === "draw") {
      this._draw_player_cards(player, integer(payload?.count ?? 0), undefined, card_name);
    } else if (effect_type === "draw_then_discard") {
      const draw_count = integer(payload?.draw ?? 0);
      const discard_count = integer(payload?.discard ?? 0);
      this._draw_player_cards(player, draw_count, undefined, card_name);
      if (discard_count > 0 && present(player.hand)) {
        this._set_pending_card_choice(
          player,
          "draw_then_discard_choice",
          listOf(player.hand),
          `${card_name}：請從手牌中選擇 1 張棄掉。`,
          { source_name: card_name },
        );
        return {
          tier,
          matched_rulers: matched,
          effect_type,
          effect_text: this._support_card_effect_text(card_name, tier, region_index),
          pending_choice: true,
        };
      }
    } else if (effect_type === "add_internal_conflict") {
      count = integer(payload?.count ?? 0);
      target = listOf(this.players).find((p) => p.faction_id === "red_army") ?? null;
      if (present(target)) {
        cards = this._take_static_purchase_cards("分神", count, card_name);
        if (present(cards)) {
          target.deck.discard(cards);
        }
        if (size(cards) < count) {
          this.log(`${player.name} resolved ${card_name}: 分神供應僅能放置 ${size(cards)}/${count} 張`);
        }
      }
    }
    this.log(
      `${player.name} resolved ${card_name} at tier ${tier} (matched rulers: ${present(matched) ? matched.join(", ") : "none"})`,
    );
    return {
      tier,
      matched_rulers: matched,
      effect_type,
      effect_text: this._support_card_effect_text(card_name, tier, region_index),
    };
  }

  _classify_base_options(faction: Data) {
    return classify_base_options(faction);
  }

  _resolve_starting_base(faction: Data, used: any) {
    return resolve_starting_base(
      this.map,
      this.towns_by_ruler,
      this.can_faction_develop_in_town.bind(this),
      faction,
      used,
    );
  }

  _base_option_to_towns(faction: Data, option_name: any) {
    return base_option_to_towns(
      this.map,
      this.towns_by_ruler,
      this.can_faction_develop_in_town.bind(this),
      faction,
      option_name,
    );
  }

  _candidate_base_names(faction: Data) {
    return candidate_base_names(
      this.map,
      this.towns_by_ruler,
      this.can_faction_develop_in_town.bind(this),
      faction,
    );
  }

  _compute_pending_base_choices() {
    let kind, names, candidates;
    const pending: Data = {};
    const used_fixed = new Set(
      listOf(this.players).flatMap((p) =>
        pairs(p.organizations ?? {})
          .filter(([town, count]) => count > 0)
          .map(([town, count]) => town),
      ),
    );
    for (const p of this.players) {
      const faction = lookup(this.faction_by_id, p.faction_id);
      if (!present(faction)) {
        continue;
      }
      if (present(p.base) && lookup(p.organizations, p.base, 0) > 0) {
        continue;
      }
      if (["uyghur_family", "tibet_family"].includes(faction.id ?? null)) {
        const labels = listOf(faction.bases ?? [])
          .filter((b) => present(b.name ?? null))
          .map((b) => b.name ?? null);
        pending[p.id] = {
          labels,
          resolved: Object.fromEntries(listOf(labels).map((name) => [name, [name]])),
        };
        continue;
      }
      [kind, names] = this._classify_base_options(faction);
      candidates = this._candidate_base_names(faction);
      if (kind === "fixed" && size(candidates) === 1 && !contains(used_fixed, candidates[0])) {
        p.base = candidates[0];
        p.organizations = { [candidates[0]]: 1 };
        used_fixed.add(candidates[0]);
      } else {
        const available_resolved = Object.fromEntries(
          listOf(names).map((name) => [
            name,
            listOf(this._base_option_to_towns(faction, name)).filter((town) => !contains(used_fixed, town)),
          ]),
        );
        pending[p.id] = { labels: names, resolved: available_resolved };
      }
    }
    return pending;
  }

  set_base_choice(player_id: string, base_name: string, label: any = null): Data {
    let option_label, towns;
    if (this.game_phase !== GamePhase.BASE_SELECTION) {
      return { error: "Not in BASE_SELECTION phase" };
    }
    const choice_data = lookup(this.pending_base_choices, player_id);
    if (!present(choice_data)) {
      return { error: "No pending base choice for player" };
    }
    const labels = choice_data.labels ?? [];
    const resolved = choice_data.resolved ?? {};
    if (label == null) {
      if (contains(labels, base_name)) {
        label = base_name;
      } else {
        for ([option_label, towns] of pairs(resolved)) {
          if (contains(towns, base_name)) {
            label = option_label;
            break;
          }
        }
      }
    }
    if (!contains(labels, label)) {
      return { error: "Invalid base option" };
    }
    if (!contains(lookup(resolved, label, []), base_name)) {
      return { error: "Invalid base choice" };
    }
    if (
      listOf(
        listOf(this.players)
          .filter((p) => p.id !== player_id)
          .map((p) => p.base === base_name),
      ).some(present) ||
      present(this._town_has_physical_organization(base_name))
    ) {
      return { error: "Base already taken" };
    }
    const player = listOf(this.players).find((p) => p.id === player_id) ?? null;
    if (!present(player)) {
      return { error: "Player not found" };
    }
    const faction = lookup(this.faction_by_id, player.faction_id, {});
    if (["uyghur_family", "tibet_family"].includes(faction.id ?? null)) {
      const variant_map = Object.fromEntries(
        listOf(faction.bases ?? []).map((b) => [b.name ?? null, b.variant_faction ?? null]),
      );
      player.faction_id = lookup(variant_map, base_name, player.faction_id);
    }
    player.base = base_name;
    player.organizations = { [base_name]: 1 };
    delete this.pending_base_choices[player_id];
    if (!present(this.pending_base_choices)) {
      this.game_phase = GamePhase.MAIN;
      this.open_round_after_red();
      if (this.turn_phase === TurnPhase.ACTION && !present(this.current_event)) {
        this._start_event_phase();
      }
    }
    return { success: true };
  }

  open_round_after_red(): void {
    const red_index =
      indexed(this.players)
        .filter(([i, p]) => p.faction_id === "red_army")
        .map(([i, p]) => i)[0] ?? null;
    const start = red_index == null ? 0 : (red_index + 1) % size(this.players);
    this.current_player_index = this.round_start_player_index = start;
  }

  _assign_starting_bases(): void {
    let player_id, choice_data;
    const pending = this._compute_pending_base_choices();
    if (present(pending)) {
      for ([player_id, choice_data] of pairs(pending)) {
        const labels = choice_data.labels ?? [];
        const resolved = choice_data.resolved ?? {};
        if (!present(labels)) {
          continue;
        }
        const label = labels[0];
        const towns = lookup(resolved, label, []);
        if (!present(towns)) {
          continue;
        }
        this.set_base_choice(player_id, towns[0], label);
      }
    }
  }

  _new_turn_log() {
    return {
      played_money_card: false,
      played_propaganda_card: false,
      non_starter_discard: false,
      successful_discard: false,
      built_towns: [],
      played_nonstarter_names: [],
      _money_cost_card_refs: 0,
      _propaganda_cost_card_refs: 0,
      _nonstarter_name_refs: {},
      combo_reward_triggered: false,
      guerrilla_triggered: false,
      faction_action_used: false,
      red_army_action_count: 0,
      red_army_targeted_actions: {},
      india_flag_money_triggered: false,
      purchased_cards_this_turn: [],
      red_army_base_dissolves: {},
      red_army_base_build_blocks: [],
      pending_topdeck_uses: 0,
    };
  }

  _resolve_ability_ref(ability: Data) {
    return resolve_ability_ref(this.ability_templates, ability);
  }

  _resolve_ability_text(text: any) {
    return resolve_ability_text(this.ability_templates, text);
  }

  _resolve_faction_abilities(faction_id: string) {
    return resolve_faction_abilities(this.faction_by_id, this.ability_templates, faction_id);
  }

  _player_base_data(player: Player) {
    return player_base_data(this.faction_by_id, player.faction_id, player.base);
  }

  _player_effective_abilities(player: Player) {
    return player_effective_abilities(
      this.faction_by_id,
      this.ability_templates,
      player.faction_id,
      player.base,
    );
  }

  _player_has_ability(player: Player, name: string) {
    return player_has_ability(this.faction_by_id, this.ability_templates, player.faction_id, player.base, name);
  }

  _player_is_nonviolent(player: Player) {
    return player_is_nonviolent(this.faction_by_id, this.ability_templates, player);
  }

  _player_is_distance_restricted(player: Player) {
    return player_is_distance_restricted(this.faction_by_id, this.ability_templates, player);
  }

  _faction_restricts_ignore_distance_build(player: Player, town: string) {
    return faction_restricts_ignore_distance_build(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.ability_templates,
      player,
      town,
    );
  }

  _ignore_distance_build_restricted(player: Player, town: string) {
    return ignore_distance_build_restricted(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.ability_templates,
      this._active_era_effects(),
      player,
      town,
    );
  }

  _restricted_build_fallback_towns(player: Player, fallback_range: any, include_shared = true) {
    return restricted_build_fallback_towns(
      this.map,
      this.faction_by_id,
      this.players,
      this.ability_templates,
      player,
      fallback_range,
      include_shared,
    );
  }

  _support_taxonomy_entry(card_name: string) {
    return support_taxonomy_entry(this.support_taxonomy, card_name);
  }

  _is_support_card(card: Card) {
    return is_support_card(this.support_taxonomy, card);
  }

  _is_india_flag_card(card: Card) {
    return is_india_flag_card(this.support_taxonomy, card);
  }

  _player_ruler_presence(player: Player) {
    return player_ruler_presence(this.map, this.faction_by_id, this.players, player);
  }

  _player_ruler_organization_counts(player: Player) {
    return player_ruler_organization_counts(this.map, this.faction_by_id, this.players, player);
  }

  _player_ruler_leadership(player: Player) {
    return player_ruler_leadership(this.map, this.faction_by_id, this.players, player);
  }

  _support_card_variant_info(card: Card) {
    return support_card_variant_info(this.support_taxonomy, card);
  }

  _support_card_tier(player: Player, card: Card) {
    return support_card_tier(this.support_taxonomy, this.map, this.faction_by_id, this.players, player, card);
  }

  _player_has_india_research_room(player: Player) {
    return this._player_has_ability(player, "印度研究分析室");
  }

  _can_player_gain_flag_card(player: Player, card: Card): [boolean, string | null] {
    if (!present(this._player_has_india_research_room(player))) {
      return [true, null];
    }
    if (!this._is_support_card(card)) {
      return [true, null];
    }
    if (this._is_india_flag_card(card)) {
      return [true, null];
    }
    return [false, "印度研究分析室：不能持有印度旗幟以外的旗幟卡"];
  }

  _card_is_banned_for_player(player: Player, card: Card): boolean {
    const card_type = card?.card_type ?? null;
    if (present(this._player_is_nonviolent(player)) && ["armed", "equipment"].includes(card_type)) {
      return true;
    }
    return false;
  }

  _resource_total(resources: any) {
    return integer(resources.money ?? 0) + integer(resources.propaganda ?? 0);
  }

  _purchase_area_card_cost_total(card: Card) {
    return purchase_area_card_cost_total(this.structured_cards, this.support_taxonomy, card);
  }

  _purchase_area_card_cost_money(card: Card) {
    return purchase_area_card_cost_money(this.structured_cards, this.support_taxonomy, card);
  }

  _top_card_cost_total(card: Card) {
    return top_card_cost_total(this.structured_cards, this.support_taxonomy, card);
  }

  _non_red_players() {
    return listOf(this.players).filter((p) => (p?.faction_id ?? null) !== "red_army");
  }

  _red_army_action_limit() {
    return size(this._non_red_players());
  }

  _red_army_action_count() {
    return integer(this.turn_log.red_army_action_count ?? 0);
  }

  _red_army_targeted_action_key(action_name: string, target_player_id: string | null) {
    return `${action_name}:${target_player_id}`;
  }

  _red_army_can_use_action(player: Player, action_name: string, target_player_id: string | null = null) {
    if ((player?.faction_id ?? null) !== "red_army") {
      return [false, "Only Red Army can use this faction action"];
    }
    if (this._red_army_action_count() >= this._red_army_action_limit()) {
      return [false, "Red Army faction action limit reached this turn"];
    }
    if (["政工部", "國安部"].includes(action_name) && present(target_player_id)) {
      const used = (this.turn_log.red_army_targeted_actions ??= {});
      if (present(lookup(used, this._red_army_targeted_action_key(action_name, target_player_id)))) {
        return [false, `${action_name} already used on this player this turn`];
      }
    }
    return [true, null];
  }

  _mark_red_army_action_used(action_name: string, target_player_id: string | null = null): void {
    this.turn_log.red_army_action_count = this._red_army_action_count() + 1;
    if (["政工部", "國安部"].includes(action_name) && present(target_player_id)) {
      const used = (this.turn_log.red_army_targeted_actions ??= {});
      used[this._red_army_targeted_action_key(action_name, target_player_id)] = true;
    }
    this.turn_log.faction_action_used = this._red_army_action_count() >= this._red_army_action_limit();
  }

  _red_army_unavailable_result(action_name: string, reason: any, message: any) {
    return { success: false, result: { name: action_name, unavailable: true, reason, message } };
  }

  _red_army_action_preflight(player: Player, action_name: string, target_player_id: string | null = null) {
    if (action_name === "政工部") {
      const internal_conflict = integer(this.static_purchase_supply.內鬥 ?? 0);
      const distraction = integer(this.static_purchase_supply.分神 ?? 0);
      if (internal_conflict <= 0 && distraction <= 0) {
        return this._red_army_unavailable_result(
          action_name,
          "no_topdeck_supply",
          "政工部：內鬥與分神供應皆空，目前沒有可放到目標牌庫頂的卡牌，未發動能力。",
        );
      }
    }
    if (action_name === "國安部" && !present(this._red_army_state_security_targets(player))) {
      return this._red_army_unavailable_result(
        action_name,
        "no_dissolve_target",
        "國安部：目前沒有可以瓦解的組織（僅限紅軍組織 1 格內的牆內組織），未發動能力。",
      );
    }
    if (action_name === "中紀委" && !present(listOf(player?.hand ?? []))) {
      return this._red_army_unavailable_result(
        action_name,
        "no_hand_cards",
        "中紀委：目前沒有手牌可以棄掉，無法進行抽換，未發動能力。",
      );
    }
    return null;
  }

  _red_army_target_players(action_name: string) {
    let ok;
    const targets: any[] = [];
    for (const other of this._non_red_players()) {
      if (["政工部", "國安部"].includes(action_name)) {
        [ok] = this._red_army_can_use_action(this._red_player(), action_name, other?.id ?? null);
        if (!present(ok)) {
          continue;
        }
      }
      targets.push({
        id: other?.id ?? null,
        label: other?.name ?? String(other?.id ?? ""),
        player_id: other?.id ?? null,
      });
    }
    return targets;
  }

  _red_army_state_security_targets(player: Player) {
    let ok, town, count;
    const inner_towns = new Set(listOf(this._towns_for_region_alias("china")));
    const targets: any[] = [];
    const reachable = this._towns_within_steps(
      pairs(player.organizations ?? {})
        .filter(([town, count]) => count > 0)
        .map(([town, count]) => town),
      1,
    );
    for (const other of this._non_red_players()) {
      [ok] = this._red_army_can_use_action(player, "國安部", other?.id ?? null);
      if (!present(ok) || (!present(player.hand) && this._requires_dissolve_discard(player, other))) {
        continue;
      }
      for ([town, count] of pairs(other.organizations ?? {})) {
        if (
          count > 0 &&
          contains(inner_towns, town) &&
          contains(reachable, town) &&
          present(this._can_dissolve_base_target(other, town)[0])
        ) {
          targets.push({
            id: `${other?.id ?? other.name}::${town}`,
            label: `${other.name}｜${town}`,
            player_id: other?.id ?? null,
            town,
          });
        }
      }
    }
    return targets;
  }

  _resolve_red_army_action_target(player: Player, action_name: string, target_player_id: string | null = null) {
    let ok, err;
    if (present(target_player_id)) {
      const target = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target == null || (target?.faction_id ?? null) === "red_army") {
        return [null, { error: "Invalid Red Army target" }];
      }
      [ok, err] = this._red_army_can_use_action(player, action_name, target_player_id);
      if (!present(ok)) {
        return [null, { error: err }];
      }
      return [target, null];
    }
    const targets = this._red_army_target_players(action_name);
    if (!present(targets)) {
      return [null, { error: "No valid target" }];
    }
    this._set_pending_target_choice(
      player,
      action_name === "政工部" ? "red_army_propaganda_department_target" : "red_army_state_security_player",
      targets,
      `${action_name}：請選擇目標玩家。`,
      { source_name: action_name },
    );
    return [null, { pending_choice: true }];
  }

  _start_red_army_state_security(player: Player) {
    const targets = this._red_army_state_security_targets(player);
    if (!present(targets)) {
      return { error: "No valid State Security target", reason: "no_dissolve_target" };
    }
    this._set_pending_target_choice(
      player,
      "red_army_state_security_target",
      targets,
      "國安部：選擇其他玩家在紅軍組織 1 格內的 1 個牆內組織瓦解。",
      { source_name: "國安部" },
    );
    return { pending_choice: true };
  }

  _activated_faction_action(player: Player, action_name: string, kwargs: Data = {}): Data {
    let ok, err, unavailable, prompt;
    const red_army_actions = new Set(["統戰部", "政工部", "國安部", "中紀委"]);
    const skip_reaction_prompt = present(takeField(kwargs, "_skip_reaction_prompt", false));
    if (!contains(red_army_actions, action_name)) {
      if (present(this.turn_log.faction_action_used ?? null)) {
        return { error: "Faction action already used this turn" };
      }
      if (!present(this._player_has_ability(player, action_name))) {
        return { error: "Player's faction does not have this ability" };
      }
    }
    if (contains(red_army_actions, action_name) && !present(skip_reaction_prompt)) {
      const target_player_id = ["政工部"].includes(action_name) ? (kwargs.target_player_id ?? null) : null;
      [ok, err] = this._red_army_can_use_action(player, action_name, target_player_id);
      if (!present(ok)) {
        return { error: err };
      }
      unavailable = this._red_army_action_preflight(player, action_name, target_player_id);
      if (unavailable) {
        return unavailable;
      }
      prompt = this._red_army_action_reaction_prompt(player, action_name, kwargs);
      if (prompt) {
        return prompt;
      }
    }
    if (action_name === "統戰部") {
      return this._activate_red_army_united_front(player);
    }
    if (action_name === "政工部") {
      return this._activate_red_army_propaganda_department(player, kwargs.target_player_id ?? null);
    }
    if (action_name === "國安部") {
      return this._activate_red_army_state_security_action(player);
    }
    if (action_name === "中紀委") {
      return this._activate_red_army_discipline_inspection(player);
    }
    if (action_name === "民主陣線") {
      return this._activate_democratic_front(player);
    }
    if (action_name === "紅軍派系") {
      return this._activate_red_army_faction_deck_reorder(player);
    }
    if (action_name === "立場試探") {
      return this._activate_stance_probe(player);
    }
    if (["賭徒耳語", "民族祭儀"].includes(action_name)) {
      return this._activate_guess_ability(player, action_name, kwargs.guess ?? null);
    }
    return { error: "Unknown faction action" };
  }

  _activate_democratic_front(player: Player) {
    if (this._resource_total(player.resources) < 2) {
      return { error: "Not enough resources" };
    }
    let spend = 2;
    const propaganda_spend = Math.min(player.resources.propaganda, spend);
    player.resources.propaganda -= propaganda_spend;
    spend -= propaganda_spend;
    if (spend > 0) {
      player.resources.money = Math.max(0, player.resources.money - spend);
    }

    const gained = new Card("已移除牌", "command", {});
    player.deck.discard([gained]);
    this.turn_log.faction_action_used = true;
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    this.log(`${player.name} triggered 民主陣線 and gained a removed card proxy`);
    return { success: true };
  }

  _activate_red_army_faction_deck_reorder(player: Player) {
    const look = Math.min(3, size(player.deck.draw_pile));
    if (look <= 0) {
      return { error: "Deck empty" };
    }
    const inspected = listOf(player.deck.draw_pile.slice(-look)).reverse();
    this._set_pending_multi_card_choice(
      player,
      "era_inspect_deck_top_and_reorder",
      inspected,
      `紅軍派系：檢視牌庫頂 ${look} 張，請依序選擇 ${look} 張放回牌庫頂（第一張會成為下一張抽到的牌），完成後抽 1 張牌。`,
      look,
      {
        top_count: look,
        look_count: look,
        source_name: "紅軍派系",
        context: { draw_after_reorder: 1, faction_action_name: "紅軍派系" },
      },
    );
    this.log(`${player.name} triggered 紅軍派系 and inspected top ${look} card(s)`);
    return { success: true, pending_choice: true, result: { name: "紅軍派系", inspected_count: look } };
  }

  _activate_stance_probe(player: Player) {
    if (!present(player.deck.draw_pile)) {
      return { error: "Deck empty" };
    }
    const card = player.deck.draw_pile.pop()!;
    const total = this._top_card_cost_total(card);
    this.turn_log.faction_action_used = true;
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    const destination = total % 2 === 1 ? "hand" : "discard";
    if (destination === "hand") {
      player.hand.push(card);
      this.log(`${player.name} triggered 立場試探 and added ${card.name} to hand`);
    } else {
      player.deck.discard([card]);
      this.log(`${player.name} triggered 立場試探 and discarded ${card.name}`);
    }
    return {
      success: true,
      result: { name: "立場試探", revealed_card: card?.name ?? String(card), cost_total: total, destination },
    };
  }

  _activate_guess_ability(player: Player, action_name: string, guess: any) {
    if (!present(player.hand)) {
      return { error: "No hand card to bottom-deck" };
    }
    if (!["odd", "even"].includes(guess)) {
      return { error: "Guess required" };
    }
    if (size(player.hand) === 1) {
      return this._resolve_guess_ability_with_bottom_card(player, action_name, guess, player.hand[0]);
    }
    this._set_pending_card_choice(
      player,
      "guess_ability_bottom_card",
      listOf(player.hand),
      `${action_name}：請選擇 1 張手牌放進牌庫底。`,
      { source_name: action_name, context: { action_name, guess } },
    );
    return { success: true, pending_choice: true };
  }

  _activate_red_army_united_front(player: Player) {
    let ok, err;

    [ok, err] = this._red_army_can_use_action(player, "統戰部");
    if (!present(ok)) {
      return { error: err };
    }
    const drawn = this._draw_player_cards(player, 1);
    this._mark_red_army_action_used("統戰部");
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    this.log(`${player.name} triggered 統戰部 and drew ${size(drawn)} card(s)`);
    return { success: true, result: { name: "統戰部", drawn: size(drawn) } };
  }

  _activate_red_army_propaganda_department(player: Player, target_player_id: string | null) {
    let target, pending_or_error;

    [target, pending_or_error] = this._resolve_red_army_action_target(player, "政工部", target_player_id);
    if (present(pending_or_error)) {
      return pending_or_error;
    }
    const topdecked = "內鬥";
    const added = this._topdeck_static_purchase_card(target, topdecked, "政工部");
    this._mark_red_army_action_used("政工部", target.id);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    if (present(added)) {
      this.log(`${player.name} triggered 政工部 and placed ${added.join("、")} on ${target.name}'s deck`);
    } else {
      this.log(`${player.name} triggered 政工部 but ${topdecked} supply was empty`);
    }
    return {
      success: true,
      result: {
        name: "政工部",
        target_player_name: target.name,
        topdecked_card: present(added) ? added.join("、") : null,
        static_supply_empty: !present(added),
      },
    };
  }

  _activate_red_army_state_security_action(player: Player) {
    let ok, err;

    [ok, err] = this._red_army_can_use_action(player, "國安部");
    if (!present(ok)) {
      return { error: err };
    }
    return this._start_red_army_state_security(player);
  }

  _activate_red_army_discipline_inspection(player: Player) {
    let ok, err;

    [ok, err] = this._red_army_can_use_action(player, "中紀委");
    if (!present(ok)) {
      return { error: err };
    }
    const cards = listOf(player.hand);
    if (!present(cards)) {
      this._mark_red_army_action_used("中紀委");
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
      this.log(`${player.name} triggered 中紀委 with no hand cards`);
      return { success: true, result: { name: "中紀委", discarded: 0, drawn: 0 } };
    }
    this._set_pending_multi_card_choice(
      player,
      "red_army_ccdi_discard_draw",
      cards,
      "中紀委：可棄掉任意張手牌，然後抽等量的牌。",
      size(cards),
      { source_name: "中紀委", min_count: 0 },
    );
    return { pending_choice: true };
  }

  _resolve_guess_ability_with_bottom_card(player: Player, action_name: string, guess: any, bottom_card: any) {
    if (!contains(player.hand, bottom_card)) {
      return { error: "Chosen card not in hand" };
    }
    this.turn_log.faction_action_used = true;
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    removeItem(player.hand, bottom_card);
    player.deck.draw_pile.splice(0, 0, bottom_card);
    const card = player.deck.draw_pile.pop()!;
    const total = this._top_card_cost_total(card);
    const guessed_odd = guess === "odd";
    const hit = (total % 2 === 1 && guessed_odd) || (total % 2 === 0 && !present(guessed_odd));
    player.deck.draw_pile.push(card);
    this.log(`${player.name} triggered ${action_name}, guessed ${guess}, and revealed ${card.name}`);
    const base_result: Data = {
      name: action_name,
      revealed_card: card?.name ?? String(card),
      cost_total: total,
      guess,
      hit,
      destination: "deck_top",
    };
    if (action_name === "賭徒耳語") {
      if (present(hit)) {
        player.resources.money += 3;
        player.resources.propaganda += 3;
      }
      return {
        success: true,
        result: { ...base_result, reward: { money: present(hit) ? 3 : 0, propaganda: present(hit) ? 3 : 0 } },
      };
    }
    if (present(hit)) {
      player.resources.money += 2;
      player.resources.propaganda += 2;
      return { success: true, result: { ...base_result, reward: { money: 2, propaganda: 2 } } };
    }
    this._set_pending_option_choice(
      player,
      "ethnic_ritual_miss_reward",
      [{ label: "獲得 2 點宣傳" }, { label: "獲得 2 點資金" }],
      "民族祭儀：沒猜中，請選擇獲得 2 點宣傳或 2 點資金。",
      { source_name: action_name, context: { base_result } },
    );
    return { success: true, pending_choice: true };
  }

  _apply_guerrilla_on_build(player: Player, town: string): void {
    if (present(this.turn_log.guerrilla_triggered ?? null)) {
      return;
    }
    if (!present(this._player_has_ability(player, "游擊隊"))) {
      return;
    }
    const inner_towns = new Set(listOf(this._towns_for_region_alias("china")));
    if (!contains(inner_towns, town)) {
      return;
    }
    this.turn_log.guerrilla_triggered = true;
    const red_player = listOf(this.players).find((p) => p.faction_id === "red_army") ?? null;
    if (present(red_player) && present(red_player.hand)) {
      this._pending_guerrilla_players.push(player.id);
      this.log(
        `${player.name} triggered 游擊隊 and must choose to draw 1 card or force ${red_player.name} to discard 1 card`,
      );
      if (!(this.pending_choice != null)) {
        this._continue_guerrilla_choice_queue();
      }
    } else {
      this._draw_player_cards(player, 1);
      this.log(`${player.name} triggered 游擊隊 and drew 1 card`);
    }
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
  }

  _continue_show_strength_choice_queue() {
    if (this.pending_choice != null) {
      return null;
    }
    while (present(this._pending_show_strength_players)) {
      const player_id = this._pending_show_strength_players.shift();
      const player = listOf(this.players).find((candidate) => candidate.id === player_id) ?? null;
      if (player == null) {
        continue;
      }
      this._set_pending_option_choice(
        player,
        "show_strength_reward",
        [{ label: "獲得 3 點宣傳" }, { label: "獲得 3 點資金" }],
        "展現實力：請選擇獲得 3 點宣傳或 3 點資金。",
        { source_name: "展現實力" },
      );
      return { success: true, pending_choice: true, source: "show_strength" };
    }
    return null;
  }

  _continue_guerrilla_choice_queue() {
    let player;
    if (this.pending_choice != null) {
      return null;
    }
    while (present(this._pending_guerrilla_players)) {
      const player_id = this._pending_guerrilla_players.shift();
      player = listOf(this.players).find((candidate) => candidate.id === player_id) ?? null;
      if (player == null) {
        continue;
      }
      const red_player = listOf(this.players).find((candidate) => candidate.faction_id === "red_army") ?? null;
      if (red_player == null || !present(red_player.hand)) {
        this._draw_player_cards(player, 1);
        this.log(`${player.name} triggered 游擊隊 and drew 1 card because Red Army had no hand cards`);
        continue;
      }
      this._set_pending_option_choice(
        player,
        "guerrilla_reward",
        [{ label: "抽 1 張牌" }, { label: "令紅軍棄 1 張手牌" }],
        "游擊隊：請選擇抽 1 張牌，或令紅軍棄 1 張手牌。",
        { source_name: "游擊隊", context: { red_player_id: red_player.id } },
      );
      return { success: true, pending_choice: true, source: "guerrilla" };
    }
    return null;
  }

  _record_action_build(player: Player, town: string): void {
    (this.turn_log.built_towns ??= []).push(town);
    this._track_event_progress("build_organization", undefined, town, player);
    if (
      present(this._player_has_ability(player, "安全屋")) &&
      contains(new Set(listOf(this._towns_for_region_alias("china"))), town)
    ) {
      this.log(`${player.name} triggered 安全屋 while building in ${town}`);
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
    }
    this._apply_era_build_effects(player, town);
    this._apply_guerrilla_on_build(player, town);
  }

  _requires_dissolve_discard(attacker: Player | null, defender: Player): boolean {
    return attacker !== defender && this._player_has_ability(defender, "盟旗學校");
  }

  _can_target_org_with_dissolve(attacker: Player, defender: Player, source = "card") {
    if (this._requires_dissolve_discard(attacker, defender)) {
      if (!present(attacker.hand)) {
        return [false, "盟旗學校：須先棄1張手牌，才可以瓦解蒙古組織"];
      }
      this.log(`${defender.name} triggered 盟旗學校 against ${attacker.name}`);
      const discarded = attacker.hand.pop()!;
      attacker.deck.discard([discarded]);
      this.log(`${attacker.name} discarded ${discarded?.name ?? String(discarded)} to bypass 盟旗學校`);
      this._track_event_progress("use_faction_ability", undefined, undefined, defender);
    }
    return [true, null];
  }

  _starter_card(name: string) {
    if (name === "宣傳家") {
      return new Card("宣傳家", "propaganda", { propaganda: 2 });
    }
    if (name === "資助者") {
      return new Card("資助者", "money", { money: 2 });
    }
    if (["分神", "內鬥"].includes(name)) {
      return new Card(name, "disruption", {});
    }
    if (name === "追隨者") {
      return new Card("追隨者", "propaganda", { propaganda: 1 });
    }
    if (name === "樂捐者") {
      return new Card("樂捐者", "money", { money: 1 });
    }
    return new Card(name, "command", {});
  }

  _add_setup_static_card_to_deck(player: Player, card_name: string, count = 1) {
    let gained = 0;
    for (const _ of range(integer(count || 1))) {
      if (contains(STATIC_PURCHASE_CARD_NAMES, card_name)) {
        const supply = integer(lookup(this.static_purchase_supply, card_name, 0) || 0);
        if (supply <= 0) {
          this.log(`Setup could not add ${card_name}: static supply empty`);
          continue;
        }
        this.static_purchase_supply[card_name] = supply - 1;
      }
      player.deck.draw_pile.push(this._starter_card(card_name));
      gained += 1;
    }
    return gained;
  }

  _apply_setup_abilities(player: Player): void {
    let hand_count;
    let gained = 0;
    for (const ability of this._player_effective_abilities(player)) {
      if (!isRecord(ability)) {
        continue;
      }
      if ((ability.name ?? null) === "攬炒策略") {
        gained += this._add_setup_static_card_to_deck(player, "宣傳家");
      } else if (["達賴救援", "東突厥斯坦政府", "活動家"].includes(ability.name ?? null)) {
        gained += this._add_setup_static_card_to_deck(player, "宣傳家", 2);
      } else if ((ability.name ?? null) === "各界資助") {
        gained += this._add_setup_static_card_to_deck(player, "資助者");
      }
    }
    if (present(gained)) {
      hand_count = size(player.hand);
      if (present(hand_count)) {
        player.deck.draw_pile.push(...player.hand);
        player.hand = [];
        this.random.shuffle(player.deck.draw_pile);
        player.hand = player.deck.draw(hand_count);
      } else {
        this.random.shuffle(player.deck.draw_pile);
      }
    }
  }

  _apply_card_play_faction_abilities(
    player: Player,
    cost_has_money: any,
    cost_has_propaganda: any,
    played_card: Card | null = null,
    used_faction_ability_names: any = null,
  ): void {
    for (const used_name of listOf(used_faction_ability_names ?? [])) {
      this.log(`${player.name} triggered ${used_name} while playing a card`);
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
    }
    for (const ability of this._player_effective_abilities(player)) {
      if (!isRecord(ability)) {
        continue;
      }
      const name = ability.name ?? null;
      if (present(this._maybe_trigger_first_money_draw(player, name, cost_has_money))) {
        continue;
      }
      if (present(this._maybe_trigger_first_propaganda_draw(player, name, cost_has_propaganda))) {
        continue;
      }
      if (present(this._maybe_trigger_first_propaganda_gain(player, name, cost_has_propaganda))) {
        continue;
      }
      if (present(this._maybe_trigger_first_money_gain(player, name, cost_has_money))) {
        continue;
      }
      this._maybe_trigger_combo_reward(player, name);
    }
    this._maybe_trigger_india_research_room(player, played_card);
  }

  _maybe_trigger_first_money_draw(player: Player, name: string, cost_has_money: any): boolean {
    if (
      name !== "商貿組織" ||
      !present(cost_has_money) ||
      present(this.turn_log.faction_first_money_triggered ?? null)
    ) {
      return false;
    }
    this.turn_log.faction_first_money_triggered = true;
    this._draw_player_cards(player, 1, undefined, name);
    this.log(`${player.name} triggered ${name} and drew 1 card`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_first_propaganda_draw(player: Player, name: string, cost_has_propaganda: any): boolean {
    if (
      !["民族調和", "星星之火"].includes(name) ||
      !present(cost_has_propaganda) ||
      present(this.turn_log.faction_first_propaganda_triggered ?? null)
    ) {
      return false;
    }
    this.turn_log.faction_first_propaganda_triggered = true;
    this._draw_player_cards(player, 1, undefined, name);
    this.log(`${player.name} triggered ${name} and drew 1 card`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_first_propaganda_gain(player: Player, name: string, cost_has_propaganda: any): boolean {
    if (
      name !== "人同此心" ||
      !present(cost_has_propaganda) ||
      present(this.turn_log.faction_first_prop_gain_triggered ?? null)
    ) {
      return false;
    }
    this.turn_log.faction_first_prop_gain_triggered = true;
    player.resources.propaganda += 2;
    this.log(`${player.name} triggered 人同此心 and gained 2 propaganda`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_first_money_gain(player: Player, name: string, cost_has_money: any): boolean {
    if (
      !["基金會", "共合會"].includes(name) ||
      !present(cost_has_money) ||
      present(this.turn_log.faction_first_money_gain_triggered ?? null)
    ) {
      return false;
    }
    this.turn_log.faction_first_money_gain_triggered = true;
    player.resources.money += 2;
    this.log(`${player.name} triggered ${name} and gained 2 money`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_combo_reward(player: Player, name: string): boolean {
    if (name !== "展現實力" || present(this.turn_log.combo_reward_triggered ?? null)) {
      return false;
    }
    if (size(this.turn_log.played_nonstarter_names ?? []) < 3) {
      return false;
    }
    this.turn_log.combo_reward_triggered = true;
    this._pending_show_strength_players.push(player.id);
    this.log(`${player.name} triggered 展現實力 and must choose 3 propaganda or 3 money`);
    if (!(this.pending_choice != null)) {
      this._continue_show_strength_choice_queue();
    }
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_india_research_room(player: Player, played_card: Card | null): boolean {
    if (
      played_card == null ||
      !present(this._player_has_india_research_room(player)) ||
      !this._is_india_flag_card(played_card) ||
      present(this.turn_log.india_flag_money_triggered ?? null)
    ) {
      return false;
    }
    this.turn_log.india_flag_money_triggered = true;
    player.resources.money += 2;
    this.log(`${player.name} triggered 印度研究分析室 and gained 2 money`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _apply_turn_end_faction_abilities(player: Player): void {
    const effective = this._player_effective_abilities(player);
    const built_towns = this.turn_log.built_towns ?? [];
    const built_in_china = listOf(built_towns).some((t) =>
      contains(new Set(listOf(this._towns_for_region_alias("china"))), t),
    );
    const built_in_nanyang = listOf(built_towns).some((t) =>
      ["曼谷", "吉隆坡", "新加坡", "雅加達", "河內", "胡志明市", "仰光"].includes(t),
    );
    for (const ability of effective) {
      if (!isRecord(ability)) {
        continue;
      }
      const name = ability.name ?? null;
      if (present(this._maybe_trigger_turn_end_build_draw(player, name, built_in_china))) {
        continue;
      }
      this._maybe_trigger_turn_end_expansion_draw(player, name, built_in_china, built_in_nanyang);
    }
  }

  _maybe_trigger_turn_end_build_draw(player: Player, name: string, built_in_china: any): boolean {
    if (!["本土社團", "還我河山"].includes(name) || !present(built_in_china)) {
      return false;
    }
    this._draw_player_cards(player, 1);
    this.log(`${player.name} triggered ${name} and drew 1 card`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _maybe_trigger_turn_end_expansion_draw(
    player: Player,
    name: string,
    built_in_china: any,
    built_in_nanyang: any,
  ): boolean {
    if (name !== "民國之心" || !(present(built_in_china) || present(built_in_nanyang))) {
      return false;
    }
    this._draw_player_cards(player, 1);
    this.log(`${player.name} triggered 民國之心 and drew 1 card`);
    this._track_event_progress("use_faction_ability", undefined, undefined, player);
    return true;
  }

  _camp_token_for_faction_id(faction_id: string) {
    return camp_token_for_faction_id(this.faction_by_id, faction_id);
  }

  _camp_token_for_player(player: Player) {
    return camp_token_for_player(this.faction_by_id, player);
  }

  _red_army_base_build_blocked(faction_id: string, town: string) {
    return red_army_base_build_blocked(this.turn_log ?? {}, faction_id, town);
  }

  can_faction_develop_in_town(faction_id: string, town: string) {
    return can_faction_develop_in_town(this.map, this.faction_by_id, this.turn_log ?? {}, faction_id, town);
  }

  _canonical_faction_name_to_id(name: string) {
    return canonical_faction_name_to_id(name);
  }

  _factions_sharing_with(faction_id: string) {
    return factions_sharing_with(this.faction_by_id, faction_id);
  }

  _organization_entries_at(town: string) {
    return organization_entries_at(this.players, town);
  }

  _town_has_physical_organization(town: string) {
    return town_has_physical_organization(this.players, town);
  }

  _organization_towns_for_player(player: Player) {
    return organization_towns_for_player(this.map, this.faction_by_id, this.players, player);
  }

  _organization_occupancy_violations() {
    return organization_occupancy_violations(this.map, this.players);
  }

  _place_organization(
    player: Player,
    town: string,
    require_supply = true,
    require_development = true,
    enforce_base_build_block = true,
  ): boolean {
    if (!contains(this.map.towns ?? {}, town)) {
      return false;
    }
    if (
      present(enforce_base_build_block) &&
      present(this._red_army_base_build_blocked(player?.faction_id ?? null, town))
    ) {
      return false;
    }
    if (present(this._town_has_physical_organization(town))) {
      return false;
    }
    if (present(require_supply) && !this._has_org_supply(player)) {
      return false;
    }
    if (present(require_development) && !this.can_faction_develop_in_town(player.faction_id, town)) {
      return false;
    }
    player.organizations[town] = 1;
    return true;
  }

  _shared_org_count(player: Player, town: string) {
    return shared_org_count(this.faction_by_id, this.players, player, town);
  }

  _shared_origin_owner(player: Player, town: string) {
    return shared_origin_owner(this.faction_by_id, this.players, player, town);
  }

  _town_has_shared_org_access(player: Player, town: string) {
    return town_has_shared_org_access(this.faction_by_id, this.players, player, town);
  }

  _town_blocks_movement_for_player(player: Player, town: string) {
    return town_blocks_movement_for_player(this.faction_by_id, this.players, player, town);
  }

  _can_player_build_in_town(player: Player, town: string) {
    return this.can_develop_in_town(player, town);
  }

  _rail_reachable_within_three(player: Player, from_town: string, to_town: string) {
    return rail_reachable_within_three(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      from_town,
      to_town,
    );
  }

  _rail_route_edges(player: Player, from_town: string, to_town: string) {
    return rail_route_edges(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      from_town,
      to_town,
    );
  }

  _org_supply_limit(player: Player) {
    return org_supply_limit(player);
  }

  _has_org_supply(player: Player, count = 1): boolean {
    return player.total_organizations() + count <= this._org_supply_limit(player);
  }

  can_develop_in_town(player: Player, town: string) {
    if (present(this._town_has_physical_organization(town))) {
      return false;
    }
    if (!this._has_org_supply(player)) {
      return false;
    }
    return this.can_faction_develop_in_town(player.faction_id, town);
  }

  current_player() {
    return this.players[this.current_player_index];
  }

  log(message: any, private_messages: any = null, public_message: any = null): void {
    const prefix = `[Turn ${this.turn}] `;
    this.action_log.push(prefix + String(message));
    this._log_seq = (this._log_seq ?? 0) + 1;
    let visibility: any = null;
    if (present(private_messages) || public_message != null) {
      visibility = {
        private_messages: Object.fromEntries(
          pairs(private_messages ?? {}).map(([player_id, private_message]) => [
            String(player_id),
            prefix + String(private_message),
          ]),
        ),
        public_message: prefix + String(public_message != null ? public_message : message),
      };
    }
    this._action_log_visibility.push(visibility);
    if (size(this.action_log) > 100) {
      this.action_log.shift();
      this._action_log_visibility.shift();
    }
  }

  log_private_draw(player: Player, drawn: any, source = "effect", trigger_name: any = null): void {
    let private_message, public_message;
    drawn = listOf(drawn ?? []);
    if (!present(drawn)) {
      return;
    }
    const count = size(drawn);
    const names = listOf(drawn)
      .map((card) => card?.name ?? String(card))
      .join("、");
    if (present(trigger_name)) {
      private_message = `${player.name} 因${trigger_name}抽到：${names}`;
      public_message = `${player.name} 因${trigger_name}抽了 ${count} 張牌`;
    } else if (source === "era") {
      private_message = `${player.name} 因時代關卡效果抽到：${names}`;
      public_message = `${player.name} 因時代關卡效果抽了 ${count} 張牌`;
    } else {
      private_message = `${player.name} 抽到：${names}`;
      public_message = `${player.name} 抽了 ${count} 張牌`;
    }
    this.log(private_message, { [player.id]: private_message }, public_message);
  }

  log_private_shared_draw(
    first_player: any,
    first_drawn: any,
    second_player: any,
    second_drawn: any,
    source_name: any,
  ): void {
    first_drawn = listOf(first_drawn ?? []);
    second_drawn = listOf(second_drawn ?? []);
    const count = Math.max(size(first_drawn), size(second_drawn));
    const first_names = listOf(first_drawn)
      .map((card) => card?.name ?? String(card))
      .join("、");
    const second_names = listOf(second_drawn)
      .map((card) => card?.name ?? String(card))
      .join("、");
    const public_message = `${first_player.name} 與 ${second_player.name} 因${source_name}各抽了 ${count} 張牌`;
    const first_message = `${public_message}：${first_player.name}抽到：${first_names}；${second_player.name}抽了 ${size(second_drawn)} 張牌`;
    const second_message = `${public_message}：${first_player.name}抽了 ${size(first_drawn)} 張牌；${second_player.name}抽到：${second_names}`;
    const diagnostic_message = `${public_message}：${first_player.name}抽到：${first_names}；${second_player.name}抽到：${second_names}`;
    this.log(
      diagnostic_message,
      { [first_player.id]: first_message, [second_player.id]: second_message },
      public_message,
    );
  }

  _project_action_log(viewer_player_id: string | null = null) {
    return project_action_log(this.action_log, this._action_log_visibility ?? [], viewer_player_id);
  }

  public_action_log_since(seq: any) {
    const count = Math.max(0, Math.min((this._log_seq ?? 0) - integer(seq), size(this.action_log)));
    if (!present(count)) {
      return [];
    }
    return this._project_action_log("__public_observer__").slice(-count);
  }

  _support_card_has_legal_target(player: Player, card: Card, pre_reserved_shield_discards = 0) {
    let tier, region_index, effect_type, payload;
    const card_name = card?.name ?? String(card);
    [tier, region_index] = this._support_card_tier(player, card);
    [effect_type, payload] = this._resolve_support_card_effect(card_name, tier, region_index);
    const targets = this._support_interaction_targets(
      player,
      effect_type,
      payload,
      pre_reserved_shield_discards,
    );
    if (targets == null) {
      return true;
    }
    return present(targets);
  }

  _resume_after_optional_trash(player: Player, choice: Data, removed_current_card = false): Data | null {
    let idx, effect, result;
    const context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
    const card_name = context.card_name || (choice.source_name ?? null);
    const current_card = context.current_card ?? null;
    if (!present(removed_current_card) && current_card != null) {
      if (!present(this._return_borrowed_card_to_owner_topdeck(current_card))) {
        player.deck.discard([current_card]);
      }
    }
    if (!present(card_name) || card_name === "誘導虛耗") {
      return null;
    }
    const card_def = present(this.action_engine ?? null)
      ? lookup(this.action_engine?.cards ?? {}, card_name)
      : null;
    if (!present(card_def)) {
      return null;
    }
    let seen_optional = false;
    const effects = card_def.effect ?? [];
    for ([idx, effect] of indexed(effects)) {
      if (!present(seen_optional)) {
        if ((effect.type ?? null) === "optional_trash") {
          seen_optional = true;
        }
        continue;
      }
      context.remaining_effects = effects.slice(idx + 1);
      result = this.effect_engine.execute(effect, player, this, context);
      if (isRecord(result) && present(result.pending_choice ?? null)) {
        return result;
      }
    }
    return null;
  }

  _available_purchased_cards_for_topdeck(player: Player) {
    const purchased = listOf(this.turn_log.purchased_cards_this_turn ?? []);
    return listOf(purchased).filter((card) => contains(player.deck.discard_pile, card));
  }

  _consume_one_pending_topdeck_use(player: Player, end_turn_flow: any) {
    const remaining = this.turn_log.pending_topdeck_uses ?? 0;
    if (remaining <= 0) {
      return { no_rights: true };
    }
    const candidates = this._available_purchased_cards_for_topdeck(player);
    if (!present(candidates)) {
      return { no_candidates: true };
    }
    this.turn_log.pending_topdeck_uses = remaining - 1;
    if (size(candidates) === 1) {
      const card = candidates[0];
      removeItem(player.deck.discard_pile, card);
      player.deck.draw_pile.push(card);
      this.log(`${player.name} 使用頂牌權利，將 ${card?.name ?? String(card)} 置於牌庫頂`);
      return { auto_placed: true };
    }
    this._set_pending_card_choice(
      player,
      "topdeck_purchased_choice",
      listOf(candidates),
      "行動預告／行動募資：選擇 1 張本回合購得的牌置於牌庫頂。",
      { source_name: "行動預告／行動募資", context: { end_turn_topdeck_flow: present(end_turn_flow) } },
    );
    return { pending_choice: true };
  }

  use_pending_topdeck_right() {
    const player = this.current_player();
    if (this.pending_choice != null) {
      return { error: "Resolve pending choice before using a topdeck right" };
    }
    const result = this._consume_one_pending_topdeck_use(player, false);
    if (present(result.no_rights ?? null)) {
      return { error: "No pending topdeck right available" };
    }
    if (present(result.no_candidates ?? null)) {
      return { error: "No purchased card available to topdeck yet" };
    }
    return { success: true, ...(present(result.pending_choice ?? null) ? { pending_choice: true } : {}) };
  }

  _prompt_end_turn_topdeck_action_if_available(): Data | null {
    const player = this.current_player();
    const result = this._consume_one_pending_topdeck_use(player, true);
    if (present(result.pending_choice ?? null)) {
      this.log(`${player.name} may resolve remaining 行動預告/行動募資 topdeck rights before drawing new hand`);
      return { pending_choice: true };
    }
    if (present(result.no_candidates ?? null) && (this.turn_log.pending_topdeck_uses ?? 0) > 0) {
      const dropped = this.turn_log.pending_topdeck_uses ?? 0;
      this.turn_log.pending_topdeck_uses = 0;
      this.log(`${player.name} 有 ${dropped} 次頂牌權利本回合沒有可頂的牌，作廢`);
      return null;
    }
    if (present(result.auto_placed ?? null)) {
      return this._prompt_end_turn_topdeck_action_if_available();
    }
    return null;
  }

  advance_turn_phase(): Data {
    if (this.pending_choice != null && !present(this._recover_stale_event_build_choice_if_satisfied())) {
      return { error: "Resolve pending choice before advancing phase" };
    }
    if (present(this.hk_relocation_blocks_turn_handoff ?? false)) {
      return { error: "請先決定香港根據地要遷移至何處，或選擇留在目前根據地" };
    }
    if (this.turn_phase === TurnPhase.EVENT) {
      this._continue_era_activation_queue();
      if (!present(this.current_event)) {
        this._start_event_phase();
        return { success: true };
      }
      const auto_result = this._apply_auto_event_if_ready();
      if (present(auto_result) && present(auto_result.pending_choice ?? null)) {
        return { success: true, pending_choice: true };
      }
      this.turn_phase = TurnPhase.ACTION;
    } else {
      this.turn_phase = TurnPhase.END;
      return this._finish_action_phase();
    }
    return { success: true };
  }

  _finish_action_phase() {
    if (this._turn_end_after_settlement != null) {
      this._continue_era_and_event_flows();
      return this._turn_end_result();
    }
    const pending = this._prompt_end_turn_topdeck_action_if_available();
    if (present(pending)) {
      return { success: true, pending_choice: true };
    }
    return this._conclude_action_phase();
  }

  _conclude_action_phase() {
    this._end_turn(undefined, this._is_event_settlement_boundary());
    return this._turn_end_result();
  }

  _turn_end_result() {
    if (this.pending_choice != null && this._turn_end_after_settlement != null) {
      return { success: true, pending_choice: true };
    }
    if (present(this.hk_relocation_blocks_turn_handoff ?? false)) {
      return { success: true, pending_hk_relocation: true };
    }
    return { success: true };
  }

  _end_turn(advance_player = true, settle_event = false): void {
    if (this.game_phase === GamePhase.FINISHED) {
      return;
    }
    const player = this.current_player();
    player.reset_turn();
    const refill_needed = Math.max(0, 5 - size(player.hand));
    const draw_count_before = present(player.deck) ? size(player.deck.draw_pile) : 0;
    const discard_count_before = present(player.deck) ? size(player.deck.discard_pile) : 0;
    const reshuffles_during_refill = refill_needed > draw_count_before && discard_count_before > 0;
    player.draw_to_five();
    if (present(reshuffles_during_refill)) {
      this.log(`${player.name} 牌庫用盡，將棄牌堆 ${discard_count_before} 張牌洗成新牌庫`);
    }
    this._apply_turn_end_faction_abilities(player);
    while (size(this.purchase_area) < size(this._static_purchase_cards()) + 5) {
      const drawn = this._draw_purchase_cards(1);
      if (!present(drawn)) {
        break;
      }
      this.purchase_area.push(...drawn);
    }
    this.log(`End of turn for ${player.name}`);
    this._tick_event_modifiers_at_turn_end();
    this.event_notification = this._event_display_payload();
    this.turn_log = this._new_turn_log();
    this._continue_era_activation_queue();
    if (present(settle_event) && present(this._begin_event_settlement())) {
      this._turn_end_after_settlement = { advance_player: present(advance_player) };
      this._continue_pending_turn_end();
      return;
    }
    this._complete_turn_end(advance_player);
  }

  _continue_pending_turn_end() {
    const context = this._turn_end_after_settlement;
    if (this.pending_choice != null) {
      return null;
    }
    const settlement_result = this._continue_event_settlement();
    if (this.pending_choice != null) {
      return { success: true, pending_choice: true, source: "event" };
    }
    if (context == null) {
      return settlement_result;
    }
    this._turn_end_after_settlement = null;
    this._complete_turn_end(context.advance_player ?? true);
    return { success: true, turn_end_resumed: true };
  }

  _complete_turn_end(advance_player = true): void {
    const player = this.current_player();
    if ((player?.faction_id ?? null) === "red_army") {
      if (present(this.era_engine)) {
        const expired_eras = this.era_engine.tick();
        if (
          present(this.era_notification) &&
          contains(new Set(listOf(expired_eras)), this.era_notification.id ?? null)
        ) {
          this.era_notification = null;
        }
      }
      const next_player_index = (this.current_player_index + 1) % size(this.players);
      const wraps_round = next_player_index === (this.round_start_player_index ?? 0);
      if (present(wraps_round) && !present(this._era_turn_preincremented)) {
        this.turn += 1;
        this._era_turn_preincremented = true;
      }
      this._detect_era_triggers();
      this._continue_era_activation_queue();
      if (this.pending_choice != null) {
        this.era_blocks_turn_handoff = present(advance_player);
        return;
      }
    }
    if (present(advance_player)) {
      this._hand_off_after_turn_end();
    }
  }

  _hand_off_after_turn_end(): void {
    if (present(this.hk_free_base_relocation ?? false)) {
      this.hk_relocation_blocks_turn_handoff = true;
      return;
    }
    this._finish_end_turn_handoff();
  }

  _finish_end_turn_handoff(): void {
    this.current_player_index = (this.current_player_index + 1) % size(this.players);
    if (this.current_player_index === (this.round_start_player_index ?? 0)) {
      if (present(this._era_turn_preincremented)) {
        this._era_turn_preincremented = false;
      } else {
        this.turn += 1;
      }
      this._check_victory();
      if (this.game_phase === GamePhase.FINISHED) {
        return;
      }
      this.current_event = null;
      this.event_progress = null;
      this.event_notification = null;
    }
    this._continue_era_activation_queue();
    this.turn_phase = TurnPhase.ACTION;
    if (!present(this.current_event)) {
      this._start_event_phase();
    } else {
      this._apply_auto_event_if_ready();
    }
  }

  _check_victory(): void {
    const winner = this.victory_engine.evaluate(this);
    if (winner) {
      this.game_phase = GamePhase.FINISHED;
      this.winner = winner.faction_id === "red_army" ? "red_army" : winner.name;
      this.co_winners = this.victory_engine.co_winners(this, winner);
      if (present(this.co_winners)) {
        this.log(`共同勝利者：${this.co_winners.join("、")}`);
      }
    }
  }

  _pending_board_action_error(allowed_choice_keys: any = null) {
    const choice = this.pending_choice ?? {};
    const allowed = new Set(listOf(allowed_choice_keys ?? []));
    if (present(choice) && !contains(allowed, choice.choice_key ?? null)) {
      return { error: "請先完成目前的選擇" };
    }
    return null;
  }

  build_organization(town: string) {
    const player = this.current_player();
    const pending_result = this._resolve_pending_build_choice_for_town(player, town);
    if (pending_result != null) {
      return pending_result;
    }
    if (this.turn_phase !== TurnPhase.ACTION) {
      return { error: "Not in ACTION phase" };
    }
    if (!present(town)) {
      return { error: "Town required" };
    }
    if (present(this._event_modifier_active("restrict_build"))) {
      return { error: "Current event restricts building organizations" };
    }
    if (!contains(this.map.towns ?? {}, town)) {
      return { error: "Invalid town" };
    }
    if (!present(this._town_has_shared_org_access(player, town))) {
      return { error: "No organization in town" };
    }
    if (present(this._red_army_base_build_blocked(player?.faction_id ?? null, town))) {
      return { error: "Red Army cannot rebuild this base during the current turn" };
    }
    if (!this._has_org_supply(player)) {
      return { error: `組織棋已達上限（${this._org_supply_limit(player)}），需先瓦解既有組織` };
    }
    if (!this._can_player_build_in_town(player, town)) {
      return { error: "Cannot develop in this town" };
    }
    this._place_organization(player, town);
    this._record_action_build(player, town);
    this.log(`${player.name} built organization in ${town}`);
    return { success: true, ...(this.pending_choice != null ? { pending_choice: true } : {}) };
  }

  build_organization_with_support(origin_town: any, target_town: string) {
    let frontier: [string, number][], seen, reached, town, dist;

    const pending_error = this._pending_board_action_error();
    if (pending_error) {
      return pending_error;
    }
    if (this.turn_phase !== TurnPhase.ACTION) {
      return { error: "Not in ACTION phase" };
    }
    const player = this.current_player();
    if (!present(origin_town) || !target_town) {
      return { error: "Origin and target required" };
    }
    if (present(this._event_modifier_active("restrict_build"))) {
      return { error: "Current event restricts building organizations" };
    }
    if (!contains(this.map.towns ?? {}, origin_town) || !contains(this.map.towns ?? {}, target_town)) {
      return { error: "Invalid town" };
    }
    const origin_owner = this._shared_origin_owner(player, origin_town);
    if (!origin_owner) {
      return { error: "No organization in origin" };
    }
    if (present(this._red_army_base_build_blocked(player?.faction_id ?? null, target_town))) {
      return { error: "Red Army cannot rebuild this base during the current turn" };
    }
    if (!this._has_org_supply(player)) {
      return { error: `組織棋已達上限（${this._org_supply_limit(player)}），需先瓦解既有組織` };
    }
    if (!this._can_player_build_in_town(player, target_town)) {
      return { error: "Cannot develop in this town" };
    }
    const max_distance = 1 + integer(player?.build_range_bonus ?? 0);
    if (
      origin_town !== target_town &&
      (!present(this._event_modifier_active("ignore_distance")) ||
        present(this._era_restricts_ignore_distance_build(player, target_town)) ||
        present(this._faction_restricts_ignore_distance_build(player, target_town)))
    ) {
      frontier = [[origin_town, 0]];
      seen = new Set([origin_town]);
      reached = false;
      while (present(frontier)) {
        [town, dist] = frontier.shift()!;
        if (dist >= max_distance) {
          continue;
        }
        const neighbors = new Set([
          ...new Set(listOf(lookup(this.map.towns, town, {}).road ?? [])),
          ...new Set(listOf(lookup(this.map.towns, town, {}).rail ?? [])),
        ]);
        for (const nxt of neighbors) {
          if (nxt === target_town) {
            reached = true;
            frontier = [];
            break;
          }
          if (!contains(seen, nxt)) {
            seen.add(nxt);
            frontier.push([nxt, dist + 1]);
          }
        }
      }
      if (!present(reached)) {
        return { error: "Target out of build range" };
      }
    }
    this._place_organization(player, target_town);
    this._record_action_build(player, target_town);
    this.log(`${player.name} built organization in ${target_town} from ${origin_town}`);
    return { success: true, ...(this.pending_choice != null ? { pending_choice: true } : {}) };
  }

  _record_red_army_base_dissolve(attacker: Player, target_owner: any, town: string): boolean {
    if ((target_owner?.faction_id ?? null) !== "red_army") {
      return false;
    }
    if (town !== (target_owner?.base ?? null)) {
      return false;
    }
    const counts = (this.turn_log.red_army_base_dissolves ??= {});
    const attacker_id = attacker?.id ?? attacker?.name ?? "attacker";
    const key = `${attacker_id}:${town}`;
    counts[key] = integer(lookup(counts, key, 0) || 0) + 1;
    if (counts[key] < 2) {
      this.log(`${attacker.name} 本回合第 1 次成功瓦解${town}紅軍根據地（1/2）；根據地組織仍保留`);
      return false;
    }
    const blocked = (this.turn_log.red_army_base_build_blocks ??= []);
    if (!contains(blocked, town)) {
      blocked.push(town);
    }
    if (lookup(target_owner.organizations, town, 0) > 0) {
      delete target_owner.organizations[town];
    }
    this.log(
      `${attacker.name} 本回合第 2 次成功瓦解${town}紅軍根據地（2/2）；移除根據地組織，紅軍本回合不能在該地建立組織`,
    );
    return true;
  }

  _can_dissolve_base_target(target_owner: any, town: string) {
    return can_dissolve_base_target(target_owner, town);
  }

  dissolve_organization(
    attacker: Player,
    defender: Player,
    town: string,
    source = "card",
    _from_pending_choice = false,
  ): Data {
    let pending_error, ok, err;
    if (!present(_from_pending_choice)) {
      pending_error = this._pending_board_action_error();
      if (pending_error) {
        return pending_error;
      }
    }
    if (!present(town)) {
      return { error: "No organization in target town" };
    }
    const target_owner = this._shared_origin_owner(defender, town);
    if (!target_owner) {
      return { error: "No organization in target town" };
    }
    [ok, err] = this._can_dissolve_base_target(target_owner, town);
    if (!present(ok)) {
      return { error: err };
    }
    [ok, err] = this._can_target_org_with_dissolve(attacker, target_owner, source);
    if (!present(ok)) {
      return { error: err };
    }
    const is_red_base =
      (target_owner?.faction_id ?? null) === "red_army" && town === (target_owner?.base ?? null);
    const red_base_destroyed = present(is_red_base)
      ? this._record_red_army_base_dissolve(attacker, target_owner, town)
      : false;
    if (!present(is_red_base)) {
      target_owner.organizations[town] -= 1;
      if (target_owner.organizations[town] <= 0) {
        delete target_owner.organizations[town];
      }
    }
    if (!present(is_red_base)) {
      if (target_owner === defender) {
        this.log(`${attacker.name} dissolved 1 organization from ${defender.name} at ${town}`);
      } else {
        this.log(
          `${attacker.name} dissolved 1 shared organization via ${defender.name} from ${target_owner.name} at ${town}`,
        );
      }
    }
    const inner_towns = new Set(listOf(this._towns_for_region_alias("china")));
    if (
      contains(inner_towns, town) &&
      listOf(new Set(["殉道者", "青山里"])).some((n) => present(this._player_has_ability(target_owner, n)))
    ) {
      this._draw_player_cards(target_owner, 1);
      this.log(`${target_owner.name} triggered martyr-style ability and drew 1 card`);
      this._track_event_progress("use_faction_ability", undefined, undefined, target_owner);
    }
    return {
      success: true,
      actual_owner: target_owner.name,
      shared_target: target_owner !== defender,
      red_base_hit: is_red_base,
      red_base_destroyed,
    };
  }

  _hk_relocatable_base_towns() {
    const faction = this.faction_by_id.hong_kong ?? {};
    return listOf(faction.bases ?? [])
      .filter((b) => isRecord(b) && (b.type ?? null) === "relocatable")
      .map((b) => b.name ?? null);
  }

  _hk_base_relocation_player_id() {
    if (!present(this.hk_free_base_relocation ?? false)) {
      return null;
    }
    const hong_kong = listOf(this.players).filter((p) => (p?.faction_id ?? null) === "hong_kong");
    return size(hong_kong) === 1 ? hong_kong[0].id : null;
  }

  _open_hong_kong_base_relocation_window(): void {
    this.hk_free_base_relocation = true;
    this.log("香港抗暴之戰已結算：香港可於下一回合開始前免費遷移根據地（臺北/倫敦/卡加利/多倫多）");
  }

  _complete_hong_kong_relocation_turn_handoff(): void {
    if (!present(this.hk_relocation_blocks_turn_handoff ?? false)) {
      return;
    }
    this.hk_relocation_blocks_turn_handoff = false;
    this._finish_end_turn_handoff();
  }

  relocate_hong_kong_base(player_id: string, to_town: string) {
    const pending_error = this._pending_board_action_error();
    if (pending_error) {
      return pending_error;
    }
    const player = listOf(this.players).find((p) => (p?.id ?? null) === player_id) ?? null;
    if (player == null) {
      return { error: "Player not found" };
    }
    if ((player?.faction_id ?? null) !== "hong_kong") {
      return { error: "Only Hong Kong can relocate its base" };
    }
    const targets = this._hk_relocatable_base_towns();
    if (!contains(targets, to_town)) {
      return { error: `根據地只能遷移至：${targets.join("、")}` };
    }
    if (to_town === player.base) {
      return { error: "Base is already there" };
    }
    const destination_entries = this._organization_entries_at(to_town);
    const destination_has_own_organization = lookup(player.organizations, to_town, 0) > 0;
    if (
      present(destination_entries) &&
      !(
        present(destination_has_own_organization) &&
        listOf(destination_entries).every(([owner, _count]) => owner === player)
      )
    ) {
      return { error: "Cannot relocate base into occupied town" };
    }
    const free_window = present(this.hk_free_base_relocation ?? false);
    if (!present(free_window)) {
      return { error: "香港抗暴之戰尚未完成結算，沒有免費遷移根據地的機會" };
    }
    this.hk_free_base_relocation = false;
    const via = "香港抗暴之戰（免費）";
    const old_base = player.base;
    if (!present(destination_has_own_organization)) {
      if (present(old_base) && lookup(player.organizations, old_base, 0) > 0) {
        player.organizations[old_base] -= 1;
        if (player.organizations[old_base] <= 0) {
          delete player.organizations[old_base];
        }
      }
      this._place_organization(player, to_town, false, false, false);
    }
    player.base = to_town;
    this.log(`${player.name} relocated base from ${old_base} to ${to_town} via ${via}`);
    this._complete_hong_kong_relocation_turn_handoff();
    return { success: true, from: old_base, to: to_town, free: free_window };
  }

  keep_hong_kong_base(player_id: string) {
    const pending_error = this._pending_board_action_error();
    if (pending_error) {
      return pending_error;
    }
    const player = listOf(this.players).find((p) => (p?.id ?? null) === player_id) ?? null;
    if (player == null) {
      return { error: "Player not found" };
    }
    if ((player?.faction_id ?? null) !== "hong_kong") {
      return { error: "Only Hong Kong can decide its base relocation" };
    }
    if (!present(this.hk_free_base_relocation ?? false)) {
      return { error: "目前沒有免費遷移根據地的機會" };
    }
    this.hk_free_base_relocation = false;
    this.log(`${player.name} chose to keep the Hong Kong base at ${player.base}`);
    this._complete_hong_kong_relocation_turn_handoff();
    return { success: true, kept: player.base };
  }

  _validate_organization_move(from_town: string, to_town: string, mode = "road"): Data {
    const pending_error = this._pending_board_action_error(new Set(["card_build_organization"]));
    if (pending_error) {
      return pending_error;
    }
    if (this.turn_phase !== TurnPhase.ACTION) {
      return { error: "Not in ACTION phase" };
    }
    const player = this.current_player();
    if (!present(from_town) || !present(to_town)) {
      return { error: "Origin and destination required" };
    }
    if (from_town === to_town) {
      return { error: "Origin and destination must differ" };
    }
    if (!contains(this.map.towns ?? {}, from_town) || !contains(this.map.towns ?? {}, to_town)) {
      return { error: "Invalid town" };
    }
    const origin_owner = this._shared_origin_owner(player, from_town);
    if (!origin_owner) {
      return { error: "No organization in origin" };
    }
    if (!["road", "rail"].includes(mode)) {
      return { error: "Invalid move mode" };
    }
    const neighbors = lookup(lookup(this.map.towns, from_town, {}), mode, []) ?? [];
    const inner_towns_for_wall = new Set(listOf(this._towns_for_region_alias("china")));
    const wall_crossing = contains(inner_towns_for_wall, from_town) !== contains(inner_towns_for_wall, to_town);
    let legal_move = contains(neighbors, to_town);
    if (mode === "rail" && !present(legal_move) && !present(wall_crossing)) {
      legal_move = this._rail_reachable_within_three(player, from_town, to_town);
    }
    if (present(wall_crossing) && !contains(neighbors, to_town)) {
      legal_move = false;
    }
    const airport_move =
      (player?.faction_id ?? null) === "hong_kong" &&
      origin_owner === player &&
      from_town === "赤臘角" &&
      !contains(inner_towns_for_wall, to_town) &&
      this.can_faction_develop_in_town("hong_kong", to_town);
    if (!present(legal_move) && present(airport_move)) {
      legal_move = true;
    }
    if (!present(legal_move) && !present(this._event_modifier_active("ignore_distance"))) {
      return { error: `No ${mode} connection` };
    }
    if (present(this._town_has_physical_organization(to_town))) {
      return { error: "Cannot move into occupied town" };
    }
    if (
      (origin_owner?.faction_id ?? null) === "red_army" &&
      !this.can_faction_develop_in_town("red_army", to_town)
    ) {
      return { error: "Red Army organization cannot leave Red Army development space" };
    }
    if (origin_owner !== player && !this._has_org_supply(player)) {
      return { error: `組織棋已達上限（${this._org_supply_limit(player)}），無法接收共享組織` };
    }
    const movement_rules = this.map.movement_rules ?? {};
    const move_cost = Math.max(1, integer(movement_rules.move_cost ?? 1));
    const wall_crossing_cost = Math.max(1, integer(movement_rules.wall_crossing_cost ?? 2));
    const cost = present(wall_crossing)
      ? wall_crossing_cost
      : present(airport_move) && !contains(neighbors, to_town)
        ? 2
        : move_cost;
    if (player.moves_left < cost) {
      return { error: "Not enough move points" };
    }
    if (from_town === origin_owner.base && lookup(origin_owner.organizations, from_town, 0) <= 1) {
      return { error: "Base anchor organization cannot move" };
    }
    return { success: true, player, origin_owner, cost, wall_crossing, airport_move };
  }

  _legal_organization_moves() {
    let modes: Record<string, Data[]>, checked, entry: Data;

    const result: Data = {};
    const player = this.current_player();
    const all_towns = this.map.towns ?? {};
    for (const from_town of this._organization_towns_for_player(player)) {
      modes = { road: [], rail: [] };
      for (const mode of Object.keys(modes)) {
        for (const to_town of Object.keys(all_towns)) {
          checked = this._validate_organization_move(from_town, to_town, mode);
          if (present(checked.success ?? null)) {
            entry = { town: to_town, cost: checked.cost };
            if (mode === "rail") {
              entry.edges = this._rail_route_edges(player, from_town, to_town);
            }
            modes[mode].push(entry);
          }
        }
      }
      if (present(modes.road) || present(modes.rail)) {
        result[from_town] = modes;
      }
    }
    return result;
  }

  move_organization(from_town: string, to_town: string, mode = "road") {
    const checked = this._validate_organization_move(from_town, to_town, mode);
    if (!present(checked.success ?? null)) {
      return checked;
    }
    const player = checked.player;
    const origin_owner = checked.origin_owner;
    const cost = checked.cost;
    origin_owner.organizations[from_town] -= 1;
    if (origin_owner.organizations[from_town] <= 0) {
      delete origin_owner.organizations[from_town];
    }
    this._place_organization(player, to_town, false, false, false);
    player.moves_left -= cost;
    this._track_event_progress("move_organization", undefined, undefined, player);
    if (
      present(checked.airport_move ?? null) &&
      !contains(lookup(lookup(this.map.towns, from_town, {}), mode, []) ?? [], to_town)
    ) {
      this.log(`${player.name} triggered 赤鱲角機場 to move from ${from_town} to ${to_town}`);
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
    }
    if (origin_owner === player) {
      this.log(`${player.name} moved 1 organization from ${from_town} to ${to_town} via ${mode}`);
    } else {
      this.log(
        `${player.name} moved 1 shared organization from ${origin_owner.name}:${from_town} to ${to_town} via ${mode}`,
      );
    }
    const choice = this.pending_choice;
    if (choice?.choice_key === "card_build_organization") {
      const towns = this._live_pending_town_choices(player, choice);
      if (!present(towns)) return this._finish_exhausted_build(player, choice);
      // A move can change which town an index addresses. Expire the old menu on commit, not on read.
      this.pending_choice = { ...choice, towns, choice_id: undefined };
    }
    return { success: true };
  }

  _finish_exhausted_build(player: Player, choice: Data) {
    this.pending_choice = null;
    // Keep the card's independent effects. The queue counts unfulfilled builds and settles triggers.
    for (const effect of choice.context?.remaining_effects ?? []) {
      if (effect.type !== "build") this.effect_engine.execute(effect, player, this, choice.context);
    }
    this._queued_card_build_choices.unshift(choice);
    const result = this._activate_next_queued_card_build(player);
    this._continue_era_and_event_flows();
    return this.pending_choice ? { ...result, pending_choice: true } : result;
  }

  _card_purchase_cost(card: Card) {
    return card_purchase_cost(this.structured_cards, this.support_taxonomy, card);
  }

  _effective_purchase_cost(player: Player, card: Card) {
    const cost = { ...(this._card_purchase_cost(card) ?? {}) };
    let cost_money = integer(cost.money ?? 0);
    let cost_propaganda = integer(cost.propaganda ?? 0);
    let reduction = this._event_reduce_cost_amount();
    if (reduction > 0) {
      const money_reduction = Math.min(cost_money, reduction);
      cost_money -= money_reduction;
      reduction -= money_reduction;
      if (reduction > 0) {
        cost_propaganda = Math.max(0, cost_propaganda - reduction);
      }
    }
    const era_reduction = this._era_purchase_cost_reduction(player, card);
    cost_money = Math.max(0, cost_money - integer(era_reduction.money ?? 0));
    cost_propaganda = Math.max(0, cost_propaganda - integer(era_reduction.propaganda ?? 0));
    cost_money = Math.max(0, cost_money - this._armory_purchase_cost_reduction(player, card));
    return { money: cost_money, propaganda: cost_propaganda };
  }

  _armory_purchase_cost_reduction(player: Player, card: Card) {
    return armory_purchase_cost_reduction(this.map, card, player?.organizations ?? {});
  }

  _purchase_payment_policy(player: Player) {
    return purchase_payment_policy((name: any) => this._player_has_ability(player, name));
  }

  _allocate_purchase_payments(player: Player, cards: any, effective_costs: any = null) {
    cards = listOf(cards ?? []);
    if (effective_costs == null) {
      effective_costs = listOf(cards).map((card) => this._effective_purchase_cost(player, card));
    } else {
      effective_costs = listOf(effective_costs);
    }
    const policy = this._purchase_payment_policy(player);
    return allocate_purchase_payments(player.resources, policy, cards, effective_costs);
  }

  _player_can_afford_purchase(player: Player, card: Card, effective_cost: any = null) {
    const cost = effective_cost != null ? effective_cost : this._effective_purchase_cost(player, card);
    return this._allocate_purchase_payments(player, [card], [cost]).success;
  }

  _purchase_payment_cost(player: Player, card: Card, effective_cost: any = null) {
    const cost = effective_cost != null ? effective_cost : this._effective_purchase_cost(player, card);
    return this._allocate_purchase_payments(player, [card], [cost]).payments[0];
  }

  _copy_purchase_card(card: Card) {
    const copied = new Card(
      card?.name ?? String(card),
      card?.card_type ?? null,
      { ...(card?.resources ?? {}) },
      card?.effect ?? null,
    );
    if (Object.hasOwn(card, "variant_index")) {
      copied.variant_index = card?.variant_index;
    }
    return copied;
  }

  _return_borrowed_card_to_owner_topdeck(card: Card): boolean {
    const purchase_index = card?._return_to_purchase_area_index ?? null;
    if (purchase_index != null) {
      if (0 <= purchase_index && purchase_index < size(this.purchase_area ?? [])) {
        this.log(`${card?.name ?? String(card)} returned to purchase area slot ${purchase_index}`);
        return true;
      }
    }
    const owner_id = card?._return_to_owner_topdeck ?? null;
    if (!present(owner_id)) {
      return false;
    }
    const owner = listOf(this.players).find((p) => (p?.id ?? null) === owner_id) ?? null;
    if (owner == null) {
      return false;
    }
    delete card._return_to_owner_topdeck;
    owner.deck.draw_pile.push(card);
    this.log(`${card?.name ?? String(card)} returned to ${owner.name}'s deck top`);
    return true;
  }

  private purchaseFactionError(player: Player, card: Card) {
    if (this._card_is_banned_for_player(player, card)) return "非暴力：不能購買武裝類卡牌";
    return this._can_player_gain_flag_card(player, card)[1];
  }

  buy_cards(indices: any): Data {
    let card_name, item, money_for_propaganda, purchased_card;
    if (!contains([TurnPhase.ACTION, TurnPhase.END], this.turn_phase)) {
      return { error: "Not in ACTION phase" };
    }
    if (!Array.isArray(indices) || !present(indices)) {
      return { error: "No cards selected" };
    }
    if (listOf(indices).some((index) => typeof index === "boolean" || !Number.isInteger(index))) {
      return { error: "Invalid index" };
    }
    if (size(new Set(listOf(indices))) !== size(indices)) {
      return { error: "Duplicate purchase index" };
    }
    const player = this.current_player();
    const static_count = size(this._static_purchase_cards());
    const selected: any[] = [];
    for (const index of indices) {
      if (index < 0 || index >= size(this.purchase_area)) {
        return { error: "Invalid index" };
      }
      const card = this.purchase_area[index];
      if (!present(card)) {
        return { error: "No card in slot" };
      }
      const restriction = this.purchaseFactionError(player, card);
      if (restriction) return { error: restriction };
      const is_static_purchase = index < static_count;
      card_name = card?.name ?? String(card);
      if (contains(DISRUPTION_ONLY_CARD_NAMES, card_name)) {
        return { error: "Disruption cards cannot be purchased directly" };
      }
      if (present(is_static_purchase) && integer(lookup(this.static_purchase_supply, card_name, 0) || 0) <= 0) {
        return { error: "Static purchase card is out of supply" };
      }
      const original_cost = this._card_purchase_cost(card);
      const effective_cost = this._effective_purchase_cost(player, card);
      selected.push({ index, card, card_name, is_static: is_static_purchase, original_cost, effective_cost });
    }
    const allocation = this._allocate_purchase_payments(
      player,
      listOf(selected).map((item) => item.card),
      listOf(selected).map((item) => item.effective_cost),
    );
    if (!present(allocation.success)) {
      return { error: "Not enough resources" };
    }
    const payment_total = allocation.payment;
    let payment_ability_name = allocation.policy.ability_name;
    for ([item, money_for_propaganda] of zip(selected, allocation.substitution_money)) {
      item.payment_ability_name = money_for_propaganda > 0 ? payment_ability_name : null;
    }
    player.resources.money -= payment_total.money;
    player.resources.propaganda -= payment_total.propaganda;
    const purchased_cards = listOf(selected).map((item) => this._copy_purchase_card(item.card));
    player.deck.discard(purchased_cards);
    (this.turn_log.purchased_cards_this_turn ??= []).push(...purchased_cards);
    for (item of selected) {
      if (present(item.is_static)) {
        card_name = item.card_name;
        this.static_purchase_supply[card_name] =
          integer(lookup(this.static_purchase_supply, card_name, 0) || 0) - 1;
      }
    }
    for (item of listOf(selected)
      .filter((entry) => !present(entry.is_static))
      .sort((a, b) => b.index - a.index)) {
      this.purchase_area.splice(item.index, 1)[0];
    }
    let pending_choice = false;
    for ([item, purchased_card] of zip(selected, purchased_cards)) {
      this.log(`${player.name} bought ${item.card_name}`);
      payment_ability_name = item.payment_ability_name ?? null;
      if (present(payment_ability_name)) {
        this.log(`${player.name} triggered ${payment_ability_name} to pay propaganda with money`);
        this._track_event_progress("use_faction_ability", undefined, undefined, player);
      }
      const event_result = this._track_event_purchase(purchased_card, item.original_cost, player);
      pending_choice =
        pending_choice || (isRecord(event_result) && present(event_result.pending_choice ?? null));
    }
    const result: Data = {
      success: true,
      purchased_cards: listOf(selected).map((item) => item.card_name),
      payment: payment_total,
    };
    if (present(pending_choice)) {
      result.pending_choice = true;
    }
    return result;
  }

  buy_card(index: number) {
    return this.buy_cards([index]);
  }

  _era_effect_target_players(effect: Data) {
    const camp = (effect ?? {}).target_camp ?? null;
    const faction = (effect ?? {}).target_faction ?? null;
    if (present(faction)) {
      return listOf(this.players).filter((p) => (p?.faction_id ?? null) === faction);
    }
    if (present(camp)) {
      return this._players_matching_camp(camp);
    }
    return [];
  }

  _apply_era_static_cards_to_discard(effect: Data, era_name: string) {
    let gained;
    const card_name = (effect ?? {}).card ?? null;
    const count = integer((effect ?? {}).count ?? 1);
    const targets = this._era_effect_target_players(effect);
    const added: Data = {};
    for (const target of targets) {
      gained = this._gain_event_card(target, card_name, count);
      added[target.id] = gained;
      if (present(gained)) {
        this.log(`Era ${era_name}: added ${gained} ${card_name} to ${target.name}'s discard`);
      }
    }
    return added;
  }

  _apply_era_draw(effect: Data, era_name: string) {
    const count = integer((effect ?? {}).count ?? 1);
    const targets = this._era_effect_target_players(effect);
    const drawn: Data = {};
    for (const target of targets) {
      const cards = this._draw_player_cards(target, count, "era");
      drawn[target.id] = listOf(cards).map((card) => card?.name ?? String(card));
      this.log(`Era ${era_name}: ${target.name} drew ${size(cards)} card(s)`);
    }
    return drawn;
  }

  _era_build_towns_near_target(builder: any, effect: Data) {
    let town: string, count;
    const target_players = this._era_effect_target_players(effect);
    const target_region = (effect ?? {}).target_region ?? null;
    const max_steps = integer((effect ?? {}).max_steps ?? 1);
    const source_towns: any[] = [];
    for (const target of target_players) {
      for ([town, count] of pairs(target?.organizations ?? {})) {
        if (count > 0 && present(this._town_matches_region_alias(town, target_region))) {
          source_towns.push(town);
        }
      }
    }
    if (!present(source_towns)) {
      return [];
    }
    const reachable = this._towns_within_steps(source_towns, max_steps);
    const towns: any[] = [];
    for (town of listOf(reachable).sort()) {
      if (this._can_player_build_in_town(builder, town)) {
        towns.push({
          town,
          near_target_towns: listOf(source_towns)
            .filter((src) => contains(this._towns_within_steps([src], max_steps), town))
            .sort(),
        });
      }
    }
    return towns;
  }

  _start_era_red_discard_build_flow(effect: Data, era: Data) {
    const red = this._red_player();
    if (red == null) {
      return { type: (effect ?? {}).type ?? null, status: "no_red_player" };
    }
    if (!present(red?.hand ?? null)) {
      return { type: (effect ?? {}).type ?? null, status: "red_has_no_hand_cards" };
    }
    const towns = this._era_build_towns_near_target(red, effect);
    if (!present(towns)) {
      return { type: (effect ?? {}).type ?? null, status: "no_valid_build_towns" };
    }
    const build_limit = integer((effect ?? {}).builds_per_discard ?? 1) * size(red.hand);
    if (build_limit <= 0) {
      return { type: (effect ?? {}).type ?? null, status: "red_has_no_hand_cards" };
    }
    const town_count = size(towns);
    if (town_count <= 0) {
      return { type: (effect ?? {}).type ?? null, status: "no_valid_build_towns" };
    }
    const max_discard = Math.min(size(red.hand), town_count);
    if (max_discard <= 0) {
      return { type: (effect ?? {}).type ?? null, status: "no_valid_build_towns" };
    }
    const era_name = (era ?? {}).name ?? (era ?? {}).id ?? "時代關卡";
    this._set_pending_multi_card_choice(
      red,
      "era_red_discard_to_build_near_target",
      listOf(red.hand),
      `${era_name}：紅軍可棄掉任意張手牌，接著在目標組織 ${integer((effect ?? {}).max_steps ?? 1)} 格內免費建立同數量組織。`,
      max_discard,
      {
        min_count: 1,
        source_name: era_name,
        context: { era_id: (era ?? {}).id ?? null, era_name, effect: { ...(effect ?? {}) } },
      },
    );
    return {
      type: (effect ?? {}).type ?? null,
      status: "pending_discard_choice",
      player_id: red.id,
      town_count: size(towns),
      max_discard,
    };
  }

  _start_era_inspect_deck_top_and_reorder_flow(effect: Data, era: Data) {
    const targets = this._era_effect_target_players(effect);
    if (!present(targets)) {
      return { type: (effect ?? {}).type ?? null, status: "no_target_player" };
    }
    const player = targets[0];
    const look_count = integer((effect ?? {}).look_count ?? 1);
    const top_count = integer((effect ?? {}).top_count ?? 1);
    const inspected = listOf(player.deck.draw_pile.slice(-look_count)).reverse();
    if (size(inspected) < top_count) {
      return {
        type: (effect ?? {}).type ?? null,
        status: "not_enough_deck_cards",
        player_id: player.id,
        inspected_count: size(inspected),
      };
    }
    const era_name = (era ?? {}).name ?? (era ?? {}).id ?? "時代關卡";
    this._set_pending_multi_card_choice(
      player,
      "era_inspect_deck_top_and_reorder",
      inspected,
      `${era_name}：檢視牌庫頂 ${size(inspected)} 張，請依序選擇 ${top_count} 張放回牌庫頂。第一張會成為下一張抽到的牌。`,
      top_count,
      {
        top_count: top_count,
        look_count: size(inspected),
        source_name: era_name,
        context: { era_id: (era ?? {}).id ?? null, era_name, effect: { ...(effect ?? {}) } },
      },
    );
    return {
      type: (effect ?? {}).type ?? null,
      status: "pending_reorder_choice",
      player_id: player.id,
      inspected_count: size(inspected),
      top_count,
    };
  }

  _apply_era_activation_effects(era: Data) {
    let side, effect, effect_type;
    const effects = (era ?? {}).effects ?? {};
    const results: Data = {};
    const era_name = (era ?? {}).name ?? (era ?? {}).id ?? "era";
    for ([side, effect] of pairs(effects)) {
      effect_type = (effect ?? {}).type ?? null;
      if (effect_type === "add_static_cards_to_discard") {
        results[side] = {
          type: effect_type,
          added: this._apply_era_static_cards_to_discard(effect, era_name),
        };
      } else if (effect_type === "draw" && present((effect ?? {}).immediate ?? false)) {
        results[side] = { type: effect_type, drawn: this._apply_era_draw(effect, era_name) };
      } else if (effect_type === "red_discard_to_build_near_target") {
        results[side] = this._start_era_red_discard_build_flow(effect, era);
      } else if (effect_type === "inspect_deck_top_and_reorder") {
        results[side] = this._start_era_inspect_deck_top_and_reorder_flow(effect, era);
      } else {
        results[side] = { type: effect_type, status: "active_modifier_or_pending_runtime" };
      }
    }
    return results;
  }

  _active_era_effects() {
    if (!present(this.era_engine ?? null)) {
      return [];
    }
    return active_era_effects(this.era_engine.get_active_era_details());
  }

  _era_purchase_cost_reduction(player: Player, card: Card) {
    return era_purchase_cost_reduction(
      this._active_era_effects(),
      this._player_camp(player),
      player?.faction_id ?? null,
      card,
    );
  }

  _apply_era_resource_card_bonus(player: Player, card: Card) {
    const applied: any[] = [];
    for (const [era, , effect] of this._active_era_effects()) {
      if (((effect ?? {}).type ?? null) !== "hand_card_resource_bonus") {
        continue;
      }
      if (!present(this._player_matches_camp(player, effect.target_camp ?? null))) {
        continue;
      }
      if (!present(this._card_matches_types(card, effect.card_types ?? []))) {
        continue;
      }
      const resource = effect.resource ?? null;
      const amount = integer(effect.amount ?? 0);
      if (!["money", "propaganda"].includes(resource) || amount <= 0) {
        continue;
      }
      player.resources[resource] += amount;
      applied.push({ era: era.id ?? null, type: effect.type ?? null, resource, amount });
      this.log(
        `Era ${era.name ?? era.id ?? null}: ${player.name} gained ${amount} ${resource} from resource-card bonus`,
      );
    }
    if (present(applied)) {
      (this.turn_log.era_effects_applied ??= []).push(...applied);
    }
    return applied;
  }

  _era_bonus_dissolve_targets_for_effect(player: Player, effect: Data) {
    let town, count;
    const max_steps = integer((effect ?? {}).max_steps ?? 1);
    const target_camp = (effect ?? {}).target_camp ?? null;
    const source_towns = pairs(player?.organizations ?? {})
      .filter(([town, count]) => count > 0)
      .map(([town, count]) => town);
    if (!present(source_towns)) {
      return [];
    }
    const reachable = this._towns_within_steps(source_towns, max_steps);
    const targets: any[] = [];
    for (const other of this.players) {
      if (other === player) {
        continue;
      }
      if (present(target_camp) && !present(this._player_matches_camp(other, target_camp))) {
        continue;
      }
      for ([town, count] of pairs(other?.organizations ?? {})) {
        if (count <= 0 || !contains(reachable, town)) {
          continue;
        }
        if (!present(this._can_dissolve_base_target(other, town)[0])) {
          continue;
        }
        targets.push({
          id: `${other?.id ?? other.name}::${town}`,
          label: `${other.name}｜${town}`,
          player_id: other?.id ?? null,
          town,
        });
      }
    }
    return targets;
  }

  _apply_era_build_effects(player: Player, town: string) {
    let effect_type;
    const applied: any[] = [];
    const built_count = size(this.turn_log.built_towns ?? []);
    for (const [era, , effect] of this._active_era_effects()) {
      if (!present(this._player_matches_camp(player, effect.target_camp ?? null))) {
        continue;
      }
      effect_type = (effect ?? {}).type ?? null;
      if (effect_type === "gain_resource_on_build_in_region") {
        const region = effect.region ?? null;
        if (present(region) && !present(this._town_matches_region_alias(town, region))) {
          continue;
        }
        const resource = effect.resource ?? null;
        const amount = integer(effect.amount ?? 0);
        if (!["money", "propaganda"].includes(resource) || amount <= 0) {
          continue;
        }
        player.resources[resource] += amount;
        applied.push({ era: era.id ?? null, type: effect_type, resource, amount, town });
        this.log(
          `Era ${era.name ?? era.id ?? null}: ${player.name} gained ${amount} ${resource} for building in ${town}`,
        );
      } else if (effect_type === "build_count_draw_bonus") {
        const required = integer(effect.build_count ?? 0);
        const draw_count = integer(effect.draw_count ?? 0);
        const key = `era_build_count_draw_bonus:${era.id ?? null}`;
        if (required <= 0 || draw_count <= 0 || built_count < required || present(lookup(this.turn_log, key))) {
          continue;
        }
        const drawn = this._draw_player_cards(player, draw_count, "era");
        this.turn_log[key] = true;
        applied.push({
          era: era.id ?? null,
          type: effect_type,
          drawn: listOf(drawn).map((c) => c?.name ?? String(c)),
          built_count,
        });
        this.log(
          `Era ${era.name ?? era.id ?? null}: ${player.name} drew ${size(drawn)} card(s) after building ${built_count} organizations`,
        );
      }
    }
    if (present(applied)) {
      (this.turn_log.era_effects_applied ??= []).push(...applied);
    }
    return applied;
  }

  _era_restricts_ignore_distance_build(player: Player, target_town: string) {
    return era_restricts_ignore_distance_build(
      this._active_era_effects(),
      this.faction_by_id,
      this.map,
      this.towns_by_ruler,
      player,
      target_town,
    );
  }

  _era_notification_payload(era: Data) {
    return era_notification_payload(era);
  }

  _detect_era_triggers(): void {
    let era_id;

    if (!Object.hasOwn(this, "era_engine")) {
      return;
    }
    const activated_ids = new Set(listOf(this.era_engine.get_activated_eras()));
    let queue = this._pending_era_activations ?? null;
    if (queue == null) {
      queue = [];
      this._pending_era_activations = queue;
    }
    const queued_ids = new Set(listOf(queue));
    for (const era of this.structured_eras) {
      era_id = era.id ?? null;
      if (contains(activated_ids, era_id) || contains(queued_ids, era_id)) {
        continue;
      }
      const trigger = era.trigger ?? null;
      if (!present(trigger)) {
        continue;
      }
      if (present(this._evaluate_era_trigger(trigger))) {
        queue.push(era_id);
        queued_ids.add(era_id);
      }
    }
  }

  _check_era_trigger() {
    if (!Object.hasOwn(this, "era_engine")) {
      return null;
    }
    this._detect_era_triggers();
    return this._continue_era_activation_queue();
  }

  _era_activation_interactive_target(era: Data) {
    const effects = (era ?? {}).effects ?? {};
    for (const effect of listOf(Object.values(effects))) {
      const etype = (effect ?? {}).type ?? null;
      if (etype === "red_discard_to_build_near_target") {
        const red = this._red_player();
        if (red == null || !present(red?.hand ?? null)) {
          continue;
        }
        if (!present(this._era_build_towns_near_target(red, effect))) {
          continue;
        }
        if (integer((effect ?? {}).builds_per_discard ?? 1) * size(red.hand) <= 0) {
          continue;
        }
        return red;
      }
      if (etype === "inspect_deck_top_and_reorder") {
        const targets = this._era_effect_target_players(effect);
        if (!present(targets)) {
          continue;
        }
        const player = targets[0];
        const deck = player?.deck ?? null;
        if (deck == null) {
          continue;
        }
        const look_count = integer((effect ?? {}).look_count ?? 1);
        const top_count = integer((effect ?? {}).top_count ?? 1);
        if (size(deck.draw_pile.slice(-look_count)) < top_count) {
          continue;
        }
        return player;
      }
    }
    return null;
  }

  _continue_era_activation_queue() {
    let activated_ids, current, pick, index, era_id, era;

    let queue = this._pending_era_activations ?? null;
    if (queue == null) {
      queue = [];
      this._pending_era_activations = queue;
    }
    if (this.pending_choice != null) {
      return { success: true, pending_choice: true };
    }
    while (!(this.pending_choice != null)) {
      activated_ids = new Set(listOf(this.era_engine.get_activated_eras()));
      current = this.current_player();
      pick = null;
      for ([index, era_id] of indexed(queue)) {
        if (contains(activated_ids, era_id)) {
          pick = index;
          break;
        }
        era = this.era_engine.get_definition(era_id);
        if (!present(era)) {
          return { error: `Unknown queued era: ${era_id}` };
        }
        const target = this._era_activation_interactive_target(era);
        if (target != null && current != null && target.id !== current.id) {
          continue;
        }
        pick = index;
        break;
      }
      if (pick == null) {
        break;
      }
      era_id = queue[pick];
      if (contains(activated_ids, era_id)) {
        queue.splice(pick, 1)[0];
        continue;
      }
      if (!present(this.era_engine.activate_era(era_id))) {
        return { error: `Could not activate queued era: ${era_id}` };
      }
      era = this.era_engine.get_definition(era_id);
      queue.splice(pick, 1)[0];
      const activation_results = this._apply_era_activation_effects(era);
      this.era_notification = this._era_notification_payload(era);
      this.era_notification.runtime_effects = activation_results;
      this.log(`Era triggered: ${era.name ?? era_id}`);
    }
    return { success: true, pending_choice: this.pending_choice != null, queued: listOf(queue) };
  }

  _player_region_org_count(player: Player, region: string) {
    return player_region_org_count(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      region,
    );
  }

  _player_requirement_org_count(player: Player, requirement: any) {
    return player_requirement_org_count(
      this.map,
      this.towns_by_ruler,
      this.faction_by_id,
      this.players,
      player,
      requirement,
    );
  }

  _evaluate_era_trigger(trigger: Data) {
    return evaluate_era_trigger(this.map, this.towns_by_ruler, this.faction_by_id, this.players, trigger);
  }

  _project_map_control() {
    let town, count;
    const town_control: Data = {};
    const shared_access: Data = {};
    for (const p of this.players) {
      for ([town, count] of pairs(p.organizations)) {
        if (!contains(town_control, town)) {
          town_control[town] = [];
        }
        town_control[town].push({ player: p.name, count, faction: p.faction_id });
      }
      for (town of Object.keys(this.map.towns ?? {})) {
        if (this._shared_org_count(p, town) > lookup(p.organizations, town, 0)) {
          (shared_access[town] ??= []).push(p.faction_id);
        }
      }
    }
    return [town_control, shared_access];
  }

  _project_era_state(viewer_player: any) {
    let active_match;

    let active_era_details = present(this.era_engine) ? this.era_engine.get_active_era_details() : [];
    const my_era_stage = era_stage_for_player(
      this.structured_eras,
      this.faction_by_id,
      this.era_engine.get_activated_eras(),
      viewer_player,
      active_era_details,
    );
    active_era_details = listOf(active_era_details).map((detail) => ({
      ...this._era_notification_payload(detail),
      ...detail,
    }));
    let notification: any = null;
    if (present(this.era_notification)) {
      notification = { ...this.era_notification };
      // Draws also appear in the persisted activation result. Never redact the shared record in place.
      if (viewer_player && notification.runtime_effects) {
        notification.runtime_effects = { ...notification.runtime_effects };
        for (const [side, effect] of pairs(notification.runtime_effects)) {
          if (!effect.drawn) continue;
          const drawn = { ...effect.drawn };
          for (const id of Object.keys(drawn)) {
            if (id !== viewer_player.id) drawn[id] = drawn[id].map(() => "未知手牌");
          }
          notification.runtime_effects[side] = { ...effect, drawn };
        }
      }
      active_match =
        listOf(active_era_details).find((e) => (e.id ?? null) === (notification.id ?? null)) ?? null;
      if (present(active_match)) {
        notification = { ...this._era_notification_payload(active_match), ...notification };
        notification.remaining = active_match.remaining ?? null;
        notification.duration = active_match.duration ?? null;
      }
    }
    return [active_era_details, my_era_stage, notification];
  }

  _project_pending_choice(viewer_player_id: string | null, viewer_player: any) {
    let pending_context,
      pending_is_build,
      pending_remaining_builds,
      pending_choice_owner,
      pending_is_event_discard,
      pending_is_private_trash,
      pending_is_for_viewer,
      serialized_pending_cards,
      pending_prompt,
      pending_source_name,
      pending_live_towns;
    let pending_choice: any = null;
    if (this.pending_choice != null) {
      const raw_pending_context = this.pending_choice.context ?? null;
      pending_context = isRecord(raw_pending_context) ? { ...raw_pending_context } : {};
      const pending_effect_type = pending_context.effect_type ?? null;
      pending_is_build =
        ["event_build_organization", "era_red_build_near_target", "card_build_organization"].includes(
          this.pending_choice.choice_key ?? null,
        ) ||
        ((this.pending_choice.choice_key ?? null) === "support_interaction" &&
          (this.pending_choice.step ?? null) === "town" &&
          ["interactive_build_anywhere_inner", "interactive_build_near_inner"].includes(pending_effect_type));
      const pending_is_dissolve =
        [
          "intel_network_dissolve_target",
          "event_red_dissolve",
          "era_red_bonus_dissolve_target",
          "red_army_state_security_target",
        ].includes(this.pending_choice.choice_key ?? null) ||
        (["support_interaction", "card_dissolve_interaction"].includes(
          this.pending_choice.choice_key ?? null,
        ) &&
          (this.pending_choice.step ?? null) === "target" &&
          [
            "interactive_dissolve_many_near",
            "interactive_dissolve_and_build",
            "interactive_dissolve_self_and_enemy",
          ].includes(pending_effect_type));
      pending_remaining_builds = this.pending_choice.remaining_builds ?? null;
      if ((this.pending_choice.choice_key ?? null) === "card_build_organization") {
        pending_remaining_builds = this._remaining_card_build_entitlements();
      } else if (present(pending_is_build) && pending_remaining_builds == null) {
        pending_remaining_builds = integer((pending_context.effect_payload ?? {}).count ?? 1);
      }
      pending_choice_owner =
        listOf(this.players).find((p) => (p?.id ?? null) === (this.pending_choice?.player_id ?? null)) ?? null;
      const pending_is_reaction = (this.pending_choice.type ?? null) === "reaction_choice";
      pending_is_event_discard = (this.pending_choice.choice_key ?? null) === "event_discard_self";
      pending_is_private_trash = (this.pending_choice.choice_key ?? null) === "trash_from_hand_or_discard";
      pending_is_for_viewer =
        viewer_player_id == null || (this.pending_choice?.player_id ?? null) === viewer_player_id;
      const pending_cards = this.pending_choice.cards ?? [];
      if (present(pending_is_reaction) && !present(pending_is_for_viewer)) {
        serialized_pending_cards = [];
        pending_prompt = `${this.pending_choice.acting_player_name ?? "玩家"} 打出 ${this.pending_choice.played_card_name ?? "卡牌"}。等待對方是否取消。`;
        pending_source_name = "等待反應";
      } else if (present(pending_is_event_discard) && !present(pending_is_for_viewer)) {
        serialized_pending_cards = [];
        pending_prompt = `等待 ${pending_choice_owner?.name ?? "玩家"} 完成事件棄牌。`;
        pending_source_name = "等待事件棄牌";
      } else if (present(pending_is_private_trash) && !present(pending_is_for_viewer)) {
        serialized_pending_cards = [];
        pending_prompt = `等待 ${pending_choice_owner?.name ?? "玩家"} 完成私人卡牌選擇。`;
        pending_source_name = "等待私人選擇";
      } else if (
        contains(PRIVATE_FORCED_DISCARD_CHOICE_KEYS, this.pending_choice.choice_key ?? null) &&
        !present(pending_is_for_viewer)
      ) {
        // Only the candidates are private; the prompt and source name no hand card.
        serialized_pending_cards = [];
        pending_prompt = this.pending_choice.prompt ?? null;
        pending_source_name = this.pending_choice.source_name ?? null;
      } else {
        serialized_pending_cards = listOf(pending_cards).map((card) =>
          isRecord(card) && contains(card, "name") && !contains(card, "card")
            ? { ...card }
            : isRecord(card)
              ? {
                  name: (card.card ?? null)?.name ?? String(card.card ?? null),
                  zone: card.zone ?? null,
                  zone_label: card.zone_label ?? null,
                }
              : (card?.name ?? String(card)),
        );
        pending_prompt = this.pending_choice.prompt ?? null;
        pending_source_name = this.pending_choice.source_name ?? null;
      }
      pending_live_towns = present(pending_choice_owner)
        ? this._live_pending_town_choices(pending_choice_owner, this.pending_choice)
        : null;
      const pending_action_context = this.pending_choice.action_context ?? {};
      const pending_target_player_id = pending_action_context.target_player_id ?? null;
      const pending_target_player =
        pending_target_player_id != null
          ? (listOf(this.players).find((p) => (p?.id ?? null) === pending_target_player_id) ?? null)
          : null;
      pending_choice = {
        choice_id: this.pending_choice.choice_id ?? null,
        type: this.pending_choice.type ?? null,
        choice_key: this.pending_choice.choice_key ?? null,
        interaction_kind: present(pending_is_build)
          ? "build_organization"
          : present(pending_is_dissolve)
            ? "dissolve_organization"
            : null,
        remaining_builds: pending_remaining_builds,
        queueable_card_names: listOf(viewer_player?.hand ?? [])
          .filter(
            (card) =>
              present(this._choice_is_card_map_interaction(this.pending_choice)) &&
              (this.pending_choice?.player_id ?? null) === (viewer_player?.id ?? null) &&
              present(this._card_can_queue_map_action(viewer_player, card)),
          )
          .map((card) => card?.name ?? String(card)),
        cancellable:
          present(this.pending_choice.cancellable ?? null) ||
          contains(CANCELLABLE_CHOICE_KEYS, this.pending_choice.choice_key ?? null),
        player_id: this.pending_choice?.player_id ?? null,
        player_name: this.pending_choice.player_name ?? null,
        prompt: pending_prompt,
        source_name: pending_source_name,
        count: this.pending_choice.count ?? null,
        min_count: this.pending_choice.min_count ?? null,
        selected_count: this.pending_choice.selected_count ?? null,
        total_count: this.pending_choice.total_count ?? null,
        remaining_count: this.pending_choice.remaining_count ?? null,
        mode: this.pending_choice.mode ?? null,
        acting_player_id: this.pending_choice.acting_player_id ?? null,
        acting_player_name: this.pending_choice.acting_player_name ?? null,
        played_card_name: this.pending_choice.played_card_name ?? null,
        target_player_id: pending_target_player_id,
        target_player_name: pending_target_player?.name ?? null,
        region: this.pending_choice.region ?? null,
        free: this.pending_choice.free ?? null,
        ignore_distance: this.pending_choice.ignore_distance ?? null,
        cards: serialized_pending_cards,
        options: listOf(this.pending_choice.options ?? []).map((option) =>
          isRecord(option) ? { ...option } : option,
        ),
        towns: listOf(pending_live_towns ?? this.pending_choice.towns ?? []).map((entry) =>
          isRecord(entry) ? { ...entry } : { town: entry },
        ),
        targets: listOf(this.pending_choice.targets ?? []).map((entry) =>
          isRecord(entry) ? { ...entry } : { id: entry, label: String(entry) },
        ),
        step: this.pending_choice.step ?? null,
        ...(present(this.pending_choice.multi_select ?? null) ? { multi_select: true } : {}),
      };
    }
    return pending_choice;
  }

  _project_purchase_area(current_player: Player) {
    const purchase_area_costs = listOf(this.purchase_area).map((card) =>
      this._effective_purchase_cost(current_player, card),
    );
    const purchase_area_payments = indexed(this.purchase_area).map(([idx, card]) =>
      this._purchase_payment_cost(current_player, card, purchase_area_costs[idx]),
    );
    const purchase_area_affordable = indexed(this.purchase_area).map(([idx, card]) =>
      this._player_can_afford_purchase(current_player, card, purchase_area_costs[idx]),
    );
    return [purchase_area_costs, purchase_area_payments, purchase_area_affordable];
  }

  _project_players(viewer_player_id: string | null) {
    return listOf(this.players).map((p) => ({
      id: p.id,
      name: p.name,
      faction: p.faction_id,
      base: p.base,
      resources: p.resources,
      moves_left: p.moves_left,
      hand:
        viewer_player_id == null || p.id === viewer_player_id
          ? listOf(p.hand).map((card) => card?.name ?? String(card))
          : listOf(p.hand).map((_) => "未知手牌"),
      hand_variants:
        viewer_player_id == null || p.id === viewer_player_id
          ? listOf(p.hand).map((card) => this._support_card_variant_info(card))
          : listOf(p.hand).map((_) => null),
      hand_action_legality:
        viewer_player_id == null || p.id === viewer_player_id
          ? listOf(p.hand).map((card) => this._project_card_legality(p, card))
          : listOf(p.hand).map((_) => null),
      deck_count: present(p.deck) ? size(p.deck.draw_pile) : 0,
      discard_count: present(p.deck) ? size(p.deck.discard_pile) : 0,
      discard_pile: present(p.deck)
        ? listOf(p.deck.discard_pile).map((card) => card?.name ?? String(card))
        : [],
      discard_variants: present(p.deck)
        ? listOf(p.deck.discard_pile).map((card) => this._support_card_variant_info(card))
        : [],
      organization_counts: this._player_organization_scope_counts(p),
      orgs: p.organizations,
      condition_progress: this.victory_engine.condition_progress(p, this),
      taiwan_organization_count: this.victory_engine._count_taiwan_orgs(p, this),
    }));
  }

  _project_red_army_state_security_targets(viewer_player: any, current_player: Player) {
    if (
      viewer_player == null ||
      viewer_player !== current_player ||
      (viewer_player?.faction_id ?? null) !== "red_army"
    ) {
      return {};
    }
    return {
      red_army_state_security_targets: listOf(this._red_army_state_security_targets(viewer_player)).map(
        (t) => ({ player_id: t.player_id, town: t.town }),
      ),
    };
  }

  /** Never use the diagnostic view (state(null)) on a player connection. */
  project(playerId: string) {
    const viewer = this.players.find((player) => player.id === playerId);
    if (!viewer) throw new Error("Unknown player");
    const view = {
      ...this.state(playerId),
      victory_progress: this.victory_engine.victory_progress(viewer, this),
      purchase_area_restrictions: this.purchase_area.map(card => this.purchaseFactionError(viewer, card)),
    };
    const choice = view.pending_choice;
    if (choice && choice.player_id !== playerId) {
      choice.cards = [];
      choice.options = [];
      choice.targets = [];
      choice.towns = [];
      choice.choice_id = null;
      if (choice.type !== "reaction_choice") choice.prompt = "等待其他玩家完成選擇。";
    }
    // The saved result predates seat IDs. Only a name collision needs the final board as a tie-breaker.
    if (this.winner) {
      const seats = this.players.filter(p => p.name === this.winner ||
        (this.winner === "red_army" && p.faction_id === "red_army"));
      const winner = seats.length === 1 ? seats[0] : this.victory_engine.evaluate(this);
      return { ...view, current_player_id: this.current_player().id, winner_player_id: winner?.id };
    }
    return { ...view, current_player_id: this.current_player().id };
  }

  state(viewer_player_id: string | null = null) {
    let town_control,
      shared_access,
      active_era_details,
      my_era_stage,
      notification,
      purchase_area_costs,
      purchase_area_payments,
      purchase_area_affordable;
    [town_control, shared_access] = this._project_map_control();
    const viewer_player =
      viewer_player_id != null
        ? (listOf(this.players).find((player) => player.id === viewer_player_id) ?? null)
        : null;
    [active_era_details, my_era_stage, notification] = this._project_era_state(viewer_player);
    const pending_choice = this._project_pending_choice(viewer_player_id, viewer_player);
    const current_player = this.current_player();
    const legal_organization_moves = viewer_player === current_player ? this._legal_organization_moves() : {};
    [purchase_area_costs, purchase_area_payments, purchase_area_affordable] =
      this._project_purchase_area(current_player);
    return {
      turn: this.turn,
      game_phase: this.game_phase,
      turn_phase: this.turn_phase,
      winner: this.winner,
      co_winners: listOf(this.co_winners ?? []),
      ai_red_army: {
        enabled: present(this.ai_red_army_player_id ?? null),
        player_id: this.ai_red_army_player_id ?? null,
        status: { ...(this.ai_red_army_status || { state: "idle" }) },
        ...(this.ai_red_army_player_id && this.ai_red_army_public_report
          ? { public_report: this.ai_red_army_public_report }
          : {}),
        ...(present(this.ai_red_army_player_id ?? null)
          ? {
              public_hold: present(this.ai_red_army_public_hold ?? false),
              awaiting_ack:
                this.ai_red_army_ack && !this.ai_red_army_ack.released
                  ? { turn: this.ai_red_army_ack.turn, timeout_seconds: this.ai_red_army_ack.timeout_seconds }
                  : null,
            }
          : {}),
      },
      hk_free_base_relocation: present(this.hk_free_base_relocation ?? false),
      hk_base_relocation_player_id: this._hk_base_relocation_player_id(),
      current_player: this.current_player().name,
      active_eras: present(this.era_engine) ? this.era_engine.get_active_eras() : [],
      active_era_details,
      my_era_stage,
      era_notification: notification,
      current_event: this._event_display_payload(),
      event_deck_count: present(this.event_deck ?? null) ? size(this.event_deck.draw_pile) : 0,
      red_army_action_count: this.turn_log.red_army_action_count ?? 0,
      red_army_action_limit: this._red_army_action_limit(),
      red_army_base_build_blocks: listOf(this.turn_log.red_army_base_build_blocks ?? []),
      ...this._project_red_army_state_security_targets(viewer_player, current_player),
      pending_topdeck_uses: this.turn_log.pending_topdeck_uses ?? 0,
      topdeck_candidates_count: size(this._available_purchased_cards_for_topdeck(this.current_player())),
      event_discard_count: present(this.event_deck ?? null) ? size(this.event_deck.discard_pile) : 0,
      event_modifiers: listOf(this.event_modifiers ?? []),
      market_mode: this.market_mode,
      pending_base_choices: this.pending_base_choices,
      pending_choice,
      faction_action_used: present(this.turn_log.faction_action_used ?? null),
      action_log: this._project_action_log(viewer_player_id),
      purchase_area: listOf(this.purchase_area).map((card) => card?.name ?? String(card)),
      purchase_area_variants: listOf(this.purchase_area).map((card) => this._support_card_variant_info(card)),
      purchase_area_costs,
      purchase_area_payments,
      purchase_area_affordable,
      purchase_payment_policy: this._purchase_payment_policy(current_player),
      static_purchase_supply: { ...(this.static_purchase_supply ?? {}) },
      map: { towns: town_control, shared_access, legal_organization_moves },
      players: this._project_players(viewer_player_id),
    } satisfies GameState & Record<string, unknown>;
  }
}
