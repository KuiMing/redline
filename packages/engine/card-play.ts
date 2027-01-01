import {
  contains,
  entries as pairs,
  indexed,
  integer,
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
import { type Game } from "./game.ts";
import { Card, TurnPhase, type Player } from "./models.ts";

export const CANCELLABLE_CHOICE_KEYS = new Set([
  "red_army_ccdi_discard_draw",
  "red_army_propaganda_department_target",
  "red_army_state_security_target",
]);

export const INTEL_NETWORK_RECIPIENT_CHOICE_KEY = "intel_network_internal_conflict_targets";

export const DISSOLVE_INTERACTIVE_EFFECT_TYPES = new Set([
  "interactive_dissolve_many_near",
  "interactive_dissolve_self_and_enemy",
  "interactive_dissolve_and_build",
]);

export class CardPlayMixin {
  _set_pending_card_choice(
    this: Game,
    player: Player,
    choice_key: string,
    cards: any,
    prompt: string,
    extra: Data = {},
  ) {
    let normalized_cards, card, zone;
    let card_list = listOf(cards);
    const card_zones = takeField(extra, "card_zones", null);
    if (present(card_zones)) {
      normalized_cards = [];
      for ([card, zone] of zip(card_list, card_zones)) {
        normalized_cards.push({
          card,
          zone: isRecord(zone) ? (zone.zone ?? null) : null,
          zone_label: isRecord(zone) ? (zone.zone_label ?? null) : null,
        });
      }
      card_list = normalized_cards;
    }
    this.pending_choice = {
      type: "card_choice",
      choice_key,
      player_id: player.id,
      cards: card_list,
      prompt,
      ...extra,
    };
    return { pending_choice: true };
  }

  _set_pending_multi_card_choice(
    this: Game,
    player: Player,
    choice_key: string,
    cards: any,
    prompt: string,
    count: number,
    extra: Data = {},
  ) {
    this.pending_choice = {
      type: "multi_card_choice",
      choice_key,
      player_id: player.id,
      cards: listOf(cards),
      prompt,
      count,
      ...extra,
    };
    return { pending_choice: true };
  }

  _set_pending_option_choice(
    this: Game,
    player: Player,
    choice_key: string,
    options: any,
    prompt: string,
    extra: Data = {},
  ) {
    this.pending_choice = {
      type: "option_choice",
      choice_key,
      player_id: player.id,
      options: listOf(options),
      prompt,
      ...extra,
    };
    return { pending_choice: true };
  }

  _build_choice_entitlement_count(this: Game, choice: Data | null) {
    if (!isRecord(choice)) {
      return 0;
    }
    const context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
    if ((choice.choice_key ?? null) === "support_interaction") {
      return [
        "interactive_build_anywhere_inner",
        "interactive_build_near_inner",
        "interactive_dissolve_and_build",
      ].includes(context.effect_type ?? null)
        ? 1
        : 0;
    }
    if ((choice.choice_key ?? null) !== "card_build_organization") {
      return 0;
    }
    const later_builds = sum(
      listOf(context.remaining_effects ?? [])
        .filter((effect) => isRecord(effect) && (effect.type ?? null) === "build")
        .map((effect) => 1),
    );
    return 1 + later_builds;
  }

  _refresh_card_build_choice_projection(this: Game) {
    const choice = this.pending_choice;
    if (!isRecord(choice) || (choice.choice_key ?? null) !== "card_build_organization") {
      return 0;
    }
    const remaining = this._remaining_card_build_entitlements();
    const source_name = choice.source_name || "建立組織卡";
    choice.remaining_builds = remaining;
    choice.prompt = `${source_name}：選擇要建立組織的城鎮（尚可建立 ${remaining} 個）。`;
    return remaining;
  }

  _refresh_queued_card_map_choice(this: Game, player: Player, choice: Data): boolean {
    let context;
    if ((choice.choice_key ?? null) === "card_build_organization") {
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      const towns = this._card_build_town_choices(player, context.effect ?? {});
      if (!present(towns)) {
        return false;
      }
      choice.towns = listOf(towns);
      return true;
    }
    if ((choice.choice_key ?? null) === "intel_network_dissolve_target") {
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      const targets = this._interactive_support_dissolve_targets(
        player,
        false,
        integer(context.range_limit ?? 1),
        this._target_players_for_interaction(player, context.target_player_id ?? null),
        context.target_region ?? null,
        true,
      );
      if (!present(targets)) {
        return false;
      }
      choice.targets = listOf(targets);
      return true;
    }
    if (present(this._choice_is_card_map_interaction(choice))) {
      this.pending_choice = null;
      if (!present(this._refresh_support_flow_choice_after_stale_result(player, choice))) {
        return false;
      }
      const refreshed = this.pending_choice;
      if (!isRecord(refreshed)) {
        return false;
      }
      for (const key of Object.keys(choice)) delete choice[key];
      Object.assign(choice, refreshed);
      this.pending_choice = null;
      return true;
    }
    return false;
  }

  _settle_deferred_card_play_triggers(this: Game, fallback_player: any, choice: Data): boolean {
    if (!isRecord(choice) || !present(choice.is_final_confirmation ?? null)) {
      return false;
    }
    const context = choice.context ?? null;
    if (!isRecord(context)) {
      return false;
    }
    const deferred_triggers = takeField(context, "post_play_faction_triggers", null);
    if (!isRecord(deferred_triggers)) {
      return false;
    }
    const trigger_player =
      listOf(this.players).find((candidate) => candidate.id === (deferred_triggers.player_id ?? null)) ??
      fallback_player;
    this._apply_card_play_faction_abilities(
      trigger_player,
      present(deferred_triggers.cost_has_money ?? null),
      present(deferred_triggers.cost_has_propaganda ?? null),
      deferred_triggers.played_card ?? null,
      deferred_triggers.used_faction_ability_names ?? null,
    );
    return true;
  }

  _queue_new_card_map_choice_behind_deferred(this: Game, player: Player, new_choice: any) {
    const deferred = this._deferred_build_choice;
    if (
      !(
        isRecord(deferred) &&
        (deferred.player_id ?? null) === player.id &&
        present(this._choice_is_card_map_interaction(new_choice))
      )
    ) {
      return null;
    }
    this._queued_card_build_choices.push(new_choice);
    this.pending_choice = deferred;
    this._deferred_build_choice = null;
    const remaining = this._refresh_card_build_choice_projection();
    const response: Data = { pending_choice: true, queued_map_choice: true };
    if (present(remaining)) {
      response.remaining_builds = remaining;
    }
    return response;
  }

  _set_pending_town_choice(
    this: Game,
    player: Player,
    choice_key: string,
    towns: any,
    prompt: string,
    extra: Data = {},
  ) {
    let item;
    const normalized: any[] = [];
    for (const town of listOf(towns ?? [])) {
      if (isRecord(town)) {
        item = { ...town };
      } else {
        item = { town };
      }
      if (present(item.town ?? null)) {
        normalized.push(item);
      }
    }
    const new_choice: Data = {
      type: "town_choice",
      choice_key,
      player_id: player.id,
      towns: normalized,
      prompt,
      ...extra,
    };
    const queued = this._queue_new_card_map_choice_behind_deferred(player, new_choice);
    if (present(queued)) {
      return queued;
    }
    this.pending_choice = new_choice;
    if (choice_key === "card_build_organization") {
      const remaining = this._refresh_card_build_choice_projection();
      return { pending_choice: true, remaining_builds: remaining };
    }
    return { pending_choice: true };
  }

  _set_pending_target_choice(
    this: Game,
    player: Player,
    choice_key: string,
    targets: any,
    prompt: string,
    extra: Data = {},
  ) {
    let item;
    const normalized: any[] = [];
    for (const target of listOf(targets ?? [])) {
      if (isRecord(target)) {
        item = { ...target };
      } else {
        item = { id: String(target), label: String(target) };
      }
      if ((item.id ?? null) != null) {
        normalized.push(item);
      }
    }
    const new_choice: Data = {
      type: "target_choice",
      choice_key,
      player_id: player.id,
      targets: normalized,
      prompt,
      ...extra,
    };
    const queued = this._queue_new_card_map_choice_behind_deferred(player, new_choice);
    if (present(queued)) {
      return queued;
    }
    this.pending_choice = new_choice;
    return { pending_choice: true };
  }

  _pick_requires_mongol_shield_discard(this: Game, pick: any) {
    const owner = listOf(this.players).find((p) => (p?.id ?? null) === (pick.target_player_id ?? null)) ?? null;
    if (owner == null) {
      return false;
    }
    return this._player_has_ability(owner, "盟旗學校");
  }

  _reserved_shield_discards_for_picks(this: Game, picks: any) {
    return sum(
      listOf(picks ?? [])
        .filter((pick) => present(this._pick_requires_mongol_shield_discard(pick)))
        .map((pick) => 1),
    );
  }

  _target_keys_for_picks(this: Game, picks: any, attacker: Player) {
    let target_player_id: string, town, selected_count;

    const pick_counts: Data = {};
    for (const pick of picks ?? []) {
      const key = [pick.target_player_id ?? null, pick.town ?? null];
      const id = JSON.stringify(key);
      pick_counts[id] = (pick_counts[id] ?? 0) + 1;
    }
    const excluded = new Set<any>();
    const dissolve_counts = this.turn_log.red_army_base_dissolves ?? {};
    const attacker_id = attacker?.id ?? attacker?.name ?? "attacker";
    for (const [id, count] of pairs(pick_counts)) {
      [target_player_id, town] = JSON.parse(id);
      selected_count = count;
      const owner = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      const is_red_base =
        owner != null && (owner?.faction_id ?? null) === "red_army" && town === (owner?.base ?? null);
      if (present(is_red_base)) {
        const prior_hits = integer(lookup(dissolve_counts, `${attacker_id}:${town}`, 0) || 0);
        if (prior_hits + selected_count < 2) {
          continue;
        }
      }
      excluded.add([target_player_id, town]);
    }
    return excluded;
  }

  _dissolve_cancel_kwargs(this: Game, context: any) {
    const snapshot = (context ?? {})._dissolve_cancel_snapshot ?? null;
    if (!isRecord(snapshot) || (snapshot.card ?? null) == null) {
      return {};
    }
    return {
      cancellable: true,
      rollback_card: snapshot.card ?? null,
      rollback_hand_index: snapshot.hand_index ?? null,
      rollback_contributed_money_cost: present(snapshot.contributed_money_cost ?? null),
      rollback_contributed_propaganda_cost: present(snapshot.contributed_propaganda_cost ?? null),
      rollback_contributed_nonstarter_name: snapshot.contributed_nonstarter_name ?? null,
      rollback_borrowed_owner_id: snapshot.borrowed_owner_id ?? null,
      rollback_borrowed_purchase_area_index: snapshot.borrowed_purchase_area_index ?? null,
      rollback_event_progress_delta: this._event_progress_delta(
        snapshot.event_progress ?? null,
        snapshot.event_progress_after ?? null,
      ),
    };
  }

  _event_progress_snapshot(this: Game) {
    return isRecord(this.event_progress) ? structuredClone(this.event_progress) : this.event_progress;
  }

  _event_progress_delta(this: Game, before: any, after: any) {
    let player_id, entry, count_delta;

    if (!isRecord(before) || !isRecord(after) || before === after) {
      return null;
    }
    const before_players = before.player_progress ?? {};
    const player_deltas: Data = {};
    for ([player_id, entry] of pairs(after.player_progress ?? {})) {
      count_delta = integer(entry.count ?? 0) - integer((lookup(before_players, player_id) ?? {}).count ?? 0);
      if (present(count_delta)) {
        player_deltas[player_id] = count_delta;
      }
    }
    if (!present(player_deltas)) {
      return null;
    }
    return { player_count_deltas: player_deltas, last_actor_token_after: after.last_actor_token ?? null };
  }

  _undo_event_progress_delta(this: Game, delta: any): void {
    let player_id, count_delta, new_stack;

    if (!isRecord(delta)) {
      return;
    }
    const progress = this.event_progress;
    if (
      !isRecord(progress) ||
      present(progress.settled ?? null) ||
      present(progress.settlement_started ?? null)
    ) {
      return;
    }
    const entries = progress.player_progress ?? {};
    for ([player_id, count_delta] of pairs(delta.player_count_deltas ?? {})) {
      const entry = lookup(entries, player_id);
      if (entry == null) {
        continue;
      }
      entry.count = Math.max(0, integer(entry.count ?? 0) - integer(count_delta || 0));
      entry.met = entry.count >= integer(entry.required ?? 1);
    }
    this._refresh_event_progress_summary();
    const token_after = delta.last_actor_token_after ?? null;
    const stack = progress._actor_contributions ?? null;
    if (present(token_after) && Array.isArray(stack)) {
      new_stack = listOf(stack).filter((entry) => (entry.token ?? null) !== token_after);
      if (size(new_stack) !== size(stack)) {
        progress._actor_contributions = new_stack;
        if (present(new_stack)) {
          const top = new_stack.at(-1);
          progress.last_actor_id = top.actor_id ?? null;
          progress.last_actor_name = top.actor_name ?? null;
          progress.last_actor_token = top.token ?? null;
        } else {
          takeField(progress, "last_actor_id", null);
          takeField(progress, "last_actor_name", null);
          takeField(progress, "last_actor_token", null);
          takeField(progress, "_actor_contributions", null);
        }
      }
    }
    this.event_notification = this._event_display_payload();
  }

  _note_money_cost_card_played(this: Game): void {
    this.turn_log._money_cost_card_refs = integer(this.turn_log._money_cost_card_refs ?? 0) + 1;
    this.turn_log.played_money_card = true;
  }

  _undo_money_cost_card_played(this: Game): void {
    const refs = Math.max(0, integer(this.turn_log._money_cost_card_refs ?? 0) - 1);
    this.turn_log._money_cost_card_refs = refs;
    this.turn_log.played_money_card = refs > 0;
  }

  _note_propaganda_cost_card_played(this: Game): void {
    this.turn_log._propaganda_cost_card_refs = integer(this.turn_log._propaganda_cost_card_refs ?? 0) + 1;
    this.turn_log.played_propaganda_card = true;
  }

  _undo_propaganda_cost_card_played(this: Game): void {
    const refs = Math.max(0, integer(this.turn_log._propaganda_cost_card_refs ?? 0) - 1);
    this.turn_log._propaganda_cost_card_refs = refs;
    this.turn_log.played_propaganda_card = refs > 0;
  }

  _note_nonstarter_name_played(this: Game, card_name: string): void {
    const refs = (this.turn_log._nonstarter_name_refs ??= {});
    refs[card_name] = integer(lookup(refs, card_name, 0) || 0) + 1;
    this.turn_log.played_nonstarter_names = pairs(refs)
      .filter(([name, count]) => count > 0)
      .map(([name, count]) => name);
  }

  _undo_nonstarter_name_played(this: Game, card_name: string): void {
    let remaining;
    const refs = (this.turn_log._nonstarter_name_refs ??= {});
    if (contains(refs, card_name)) {
      remaining = Math.max(0, integer(refs[card_name] || 0) - 1);
      if (remaining > 0) {
        refs[card_name] = remaining;
      } else {
        delete refs[card_name];
      }
    }
    this.turn_log.played_nonstarter_names = pairs(refs)
      .filter(([name, count]) => count > 0)
      .map(([name, count]) => name);
  }

  _set_pending_support_flow_choice(
    this: Game,
    player: Player,
    choice_key: string,
    step: any,
    prompt: string,
    extra: Data = {},
  ) {
    const new_choice: Data = {
      type: "support_flow_choice",
      choice_key,
      player_id: player.id,
      step,
      prompt,
      ...extra,
    };
    const queued = this._queue_new_card_map_choice_behind_deferred(player, new_choice);
    if (present(queued)) {
      return queued;
    }
    this.pending_choice = new_choice;
    return { pending_choice: true };
  }

  _resolve_card_choice(
    this: Game,
    player: Player,
    choice: Data,
    index: any,
    target_player_ids: string[] | null = null,
  ) {
    let chosen_entry,
      chosen_card,
      source_zone,
      chosen_name,
      source_name,
      removed,
      i,
      card,
      returned,
      purchase_index,
      borrowed,
      action_result,
      response: Data,
      zone,
      zone_label,
      removes_current_card,
      choice_context,
      followup,
      initiator,
      initiator_name,
      target_name,
      ctx;
    const cards = choice.cards ?? [];
    if (index == null || index < 0 || index >= size(cards)) {
      return { error: "Invalid choice index" };
    }
    const chosen = cards[index];
    const choice_key = choice.choice_key ?? null;
    if (choice_key === "recruit_talent") {
      chosen_entry = isRecord(chosen) ? chosen : null;
      chosen_card = chosen_entry !== null ? (chosen_entry.card ?? null) : chosen;
      source_zone = null;
      if (chosen_entry !== null) {
        source_zone = chosen_entry.zone ?? null;
      } else if (contains(player.deck.discard_pile, chosen_card)) {
        source_zone = "discard_pile";
      } else if (contains(player.deck.draw_pile, chosen_card)) {
        source_zone = "draw_pile";
      }
      if (contains(player.deck.draw_pile, chosen_card)) {
        removeItem(player.deck.draw_pile, chosen_card);
        source_zone = source_zone || "draw_pile";
      }
      if (contains(player.deck.discard_pile, chosen_card)) {
        removeItem(player.deck.discard_pile, chosen_card);
        source_zone = source_zone || "discard_pile";
      }
      player.hand.push(chosen_card);

      this.random.shuffle(player.deck.draw_pile);
      this.pending_choice = null;
      chosen_name = chosen_card?.name ?? String(chosen_card);
      if (source_zone === "discard_pile") {
        this.log(`${player.name} recruited ${chosen_name} from discard via 網羅人才`);
      } else {
        this.log(`${player.name} recruited ${chosen_name} from deck`);
      }
      return { success: true, chosen_card: chosen_name, source_zone };
    }
    if (["gain_any_from_discard", "gain_from_discard"].includes(choice_key)) {
      if (!contains(player.deck.discard_pile, chosen)) {
        return { error: "Chosen card not in discard pile" };
      }
      removeItem(player.deck.discard_pile, chosen);
      player.hand.push(chosen);
      this.pending_choice = null;
      source_name = choice.source_name || choice_key;
      this.log(`${player.name} gained ${chosen?.name ?? String(chosen)} from discard via ${source_name}`);
      return { success: true, chosen_card: chosen?.name ?? String(chosen) };
    }
    if (choice_key === "event_topdeck_from_discard") {
      if (!contains(player.deck.discard_pile, chosen)) {
        return { error: "Chosen card not in discard pile" };
      }
      removeItem(player.deck.discard_pile, chosen);
      player.deck.draw_pile.push(chosen);
      this.pending_choice = null;
      source_name = choice.source_name || (this.current_event ?? {}).name || choice_key;
      chosen_name = chosen?.name ?? String(chosen);
      this.log(`${player.name} placed ${chosen_name} on deck top via ${source_name}`);
      return { success: true, chosen_card: chosen_name };
    }
    if (choice_key === "underground_party") {
      player.hand.push(chosen);
      removed = [];
      for ([i, card] of indexed(cards)) {
        if (i === index) {
          continue;
        }
        returned = this._return_removed_card_to_purchase_supply(card);
        if (returned == null) {
          returned = this._remove_card_from_game(card);
        }
        removed.push(returned);
      }
      this.pending_choice = null;
      this.log(`${player.name} chose ${chosen?.name ?? String(chosen)} via 地下黨`);
      return { success: true, chosen_card: chosen?.name ?? String(chosen), removed_cards: removed };
    }
    if (choice_key === "use_purchase_area_card") {
      const source_entry = isRecord(chosen) ? chosen : { card: chosen };
      const source = source_entry.card ?? null;
      purchase_index = source_entry.purchase_index ?? null;
      if (source == null) {
        return { error: "Chosen purchase-area card missing" };
      }
      borrowed = this._copy_purchase_card(source);
      if (purchase_index != null) {
        borrowed._return_to_purchase_area_index = purchase_index;
      }
      player.hand.push(borrowed);
      this.pending_choice = null;
      this.log(`${player.name} borrowed ${borrowed?.name ?? String(borrowed)} from purchase area`);
      const borrowed_index = size(player.hand) - 1;
      action_result = this.play_card(borrowed_index, "action", undefined, target_player_ids);
      if (present(action_result.error ?? null)) {
        return action_result;
      }
      response = {
        success: true,
        chosen_card: borrowed?.name ?? String(borrowed),
        purchase_index,
        zone_label: source_entry.zone_label || "購買區",
      };
      if (contains(action_result, "pending_choice")) {
        response.pending_choice = action_result.pending_choice ?? null;
      }
      return response;
    }
    if (choice_key === "trash_from_hand_or_discard") {
      card = isRecord(chosen) ? (chosen.card ?? null) : chosen;
      zone = isRecord(chosen) ? (chosen.zone ?? null) : null;
      zone_label = isRecord(chosen) ? (chosen.zone_label ?? null) : null;
      if (zone === "hand") {
        if (!contains(player.hand, card)) {
          return { error: "Chosen card not in hand" };
        }
        removeItem(player.hand, card);
      } else if (zone === "discard") {
        if (!contains(player.deck.discard_pile, card)) {
          return { error: "Chosen card not in discard pile" };
        }
        removeItem(player.deck.discard_pile, card);
      } else {
        return { error: "Unsupported trash source" };
      }
      if (!["追隨者", "樂捐者"].includes(card?.name ?? String(card))) {
        this.turn_log.non_starter_discard = true;
      }
      returned = this._return_removed_card_to_purchase_supply(card);
      if (returned == null) {
        returned = this._remove_card_from_game(card);
      }
      this.pending_choice = null;
      source_name = choice.source_name || choice_key;
      this.log(
        `${player.name} trashed ${card?.name ?? String(card)} from ${zone_label || zone} via ${source_name}`,
      );
      return {
        success: true,
        chosen_card: card?.name ?? String(card),
        zone,
        zone_label,
        removed_card: returned,
      };
    }
    if (choice_key === "optional_trash") {
      if (isRecord(chosen) && present(chosen.skip ?? null)) {
        this.pending_choice = null;
        const resume = this._resume_after_optional_trash(player, choice, false);
        this.log(`${player.name} declined to trash via ${choice.source_name || "optional_trash"}`);
        return {
          success: true,
          skipped: true,
          ...(isRecord(resume) && present(resume.pending_choice ?? null) ? { pending_choice: true } : {}),
        };
      }
      card = isRecord(chosen) ? (chosen.card ?? null) : chosen;
      zone = isRecord(chosen) ? (chosen.zone ?? null) : null;
      zone_label = isRecord(chosen) ? (chosen.zone_label ?? null) : null;
      removes_current_card = isRecord(chosen) ? present(chosen.removes_current_card ?? null) : false;
      if (card == null) {
        return { error: "Chosen card missing" };
      }
      if (zone === "current_card") {
      } else if (zone === "hand") {
        if (!contains(player.hand, card)) {
          return { error: "Chosen card not in hand" };
        }
        removeItem(player.hand, card);
      } else {
        return { error: "Unsupported optional trash source" };
      }
      if (!["追隨者", "樂捐者"].includes(card?.name ?? String(card))) {
        this.turn_log.non_starter_discard = true;
      }
      returned = this._return_removed_card_to_purchase_supply(card);
      if (returned == null) {
        returned = this._remove_card_from_game(card);
      }
      if (present(removes_current_card)) {
        choice_context = isRecord(choice.context ?? null) ? (choice.context ?? null) : null;
        if (isRecord(choice_context)) {
          choice_context.removed_current_card = true;
        }
      }
      source_name = choice.source_name || choice_key;
      this.log(
        `${player.name} trashed ${card?.name ?? String(card)} from ${zone_label || zone} via ${source_name}`,
      );
      followup = isRecord(choice) ? (choice.followup_target_choice ?? null) : null;
      if (isRecord(followup) && present(followup.targets ?? null)) {
        this.pending_choice = {
          type: "target_choice",
          choice_key: followup.choice_key || "target_choice",
          player_id: player.id,
          targets: listOf(followup.targets ?? []),
          prompt: followup.prompt || "請選擇目標。",
          source_name: followup.source_name || source_name,
          context: {
            source_name,
            removed_card: returned,
            removed_current_card: removes_current_card,
            trashed_card_name: card?.name ?? String(card),
            ...(isRecord(choice.context ?? null) ? (choice.context ?? null) : {}),
          },
        };
        return {
          success: true,
          chosen_card: card?.name ?? String(card),
          zone,
          zone_label,
          removed_card: returned,
          removed_current_card: removes_current_card,
          pending_choice: true,
        };
      }
      this.pending_choice = null;
      const resume_result = this._resume_after_optional_trash(player, choice, removes_current_card);
      return {
        success: true,
        chosen_card: card?.name ?? String(card),
        zone,
        zone_label,
        removed_card: returned,
        removed_current_card: removes_current_card,
        ...(isRecord(resume_result) && present(resume_result.pending_choice ?? null)
          ? { pending_choice: true }
          : {}),
      };
    }
    if (["armed_target_discard", "era_bonus_discard_on_red_card"].includes(choice_key)) {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      removeItem(player.hand, chosen);
      player.deck.discard([chosen]);
      this.turn_log.successful_discard = true;
      this.pending_choice = null;
      initiator =
        listOf(this.players).find((p) => (p?.id ?? null) === (choice.initiator_player_id ?? null)) ?? null;
      if (initiator != null && present(choice.draw_on_success ?? null)) {
        this._draw_player_cards(initiator, integer(choice.draw_on_success ?? null));
      }
      initiator_name = choice.initiator_player_name || "其他玩家";
      target_name = choice.target_player_name || player.name;
      source_name = choice.source_name || choice_key;
      this.log(
        `${initiator_name} used ${source_name} to force ${target_name} to discard ${chosen?.name ?? String(chosen)}`,
      );
      if (choice_key === "era_bonus_discard_on_red_card") {
        (this.turn_log.era_effects_applied ??= []).push({
          era: isRecord(choice.context ?? null) ? ((choice.context ?? {}).era_id ?? null) : null,
          type: "bonus_discard_on_red_card",
          status: "resolved",
          discarded_count: 1,
          target_player_id: player?.id ?? null,
        });
      }
      response = {
        success: true,
        discarded_card: chosen?.name ?? String(chosen),
        target_player_name: target_name,
        initiator_player_name: initiator_name,
        choice_key,
      };
      followup = this._start_era_followup_target_choice(choice.era_followup_target_choice ?? null);
      if (followup && present(followup.pending_choice ?? null)) {
        response.pending_choice = true;
      }
      return response;
    }
    if (choice_key === "org_exp_repeat_discard") {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      ctx = { ...(choice.context ?? {}) };
      source_name = choice.source_name || ctx.card_name || "組織經驗甲";
      removeItem(player.hand, chosen);
      player.deck.discard([chosen]);
      this.pending_choice = null;
      this.log(`${player.name} 棄掉${chosen?.name ?? String(chosen)}以透過${source_name}重複建立組織`);
      const towns = this._card_build_town_choices(player, ctx.effect ?? {});
      if (!present(towns)) {
        this.log(`${player.name} 透過${source_name}重複建立組織，但目前沒有合法的城鎮可以建立`);
        return { success: true, discarded_card: chosen?.name ?? String(chosen), no_build_town: true };
      }
      this._set_pending_town_choice(
        player,
        "card_build_organization",
        towns,
        `${source_name}：選擇要建立組織的城鎮。`,
        { source_name: source_name, context: ctx },
      );
      return { success: true, discarded_card: chosen?.name ?? String(chosen), pending_choice: true };
    }
    if (choice_key === "topdeck_purchased_choice") {
      if (!contains(player.deck.discard_pile, chosen)) {
        return { error: "Chosen card not in discard pile" };
      }
      removeItem(player.deck.discard_pile, chosen);
      player.deck.draw_pile.push(chosen);
      this.pending_choice = null;
      ctx = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      source_name = choice.source_name || ctx.card_name || "行動預告";
      this.log(
        `${player.name} placed bought card ${chosen?.name ?? String(chosen)} on deck top via ${source_name}`,
      );
      if (present(ctx.end_turn_topdeck_flow ?? null)) {
        const pending = this._prompt_end_turn_topdeck_action_if_available();
        if (pending && present(pending.pending_choice ?? null)) {
          return { success: true, topdecked_card: chosen?.name ?? String(chosen), pending_choice: true };
        }
        this._conclude_action_phase();
      }
      return { success: true, topdecked_card: chosen?.name ?? String(chosen) };
    }
    if (choice_key === "guess_ability_bottom_card") {
      ctx = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      this.pending_choice = null;
      return this._resolve_guess_ability_with_bottom_card(
        player,
        ctx.action_name ?? null,
        ctx.guess ?? null,
        chosen,
      );
    }
    if (choice_key === "draw_then_discard_choice") {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      removeItem(player.hand, chosen);
      player.deck.discard([chosen]);
      this.pending_choice = null;
      source_name = choice.source_name || choice_key;
      this.log(`${player.name} discarded ${chosen?.name ?? String(chosen)} via ${source_name}`);
      choice.is_final_confirmation = true;
      return { success: true, discarded_card: chosen?.name ?? String(chosen), choice_key };
    }
    if (choice_key === "bait_exhaustion_target_discard") {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      removeItem(player.hand, chosen);
      player.deck.discard([chosen]);
      this.turn_log.successful_discard = true;
      this.pending_choice = null;
      choice_context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      initiator_name = choice_context.initiator_player_name || "其他玩家";
      target_name = choice_context.target_player_name || player.name;
      source_name = choice.source_name || choice_context.source_name || "誘導虛耗";
      this.log(
        `${initiator_name} used ${source_name} to force ${target_name} to discard ${chosen?.name ?? String(chosen)}`,
      );
      return {
        success: true,
        discarded_card: chosen?.name ?? String(chosen),
        target_player_name: target_name,
        initiator_player_name: initiator_name,
        choice_key,
      };
    }
    if (choice_key === "tianfang_support_target_discard") {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      removeItem(player.hand, chosen);
      player.deck.discard([chosen]);
      this.pending_choice = null;
      choice_context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      initiator_name = choice_context.initiator_player_name || "其他玩家";
      target_name = choice_context.target_player_name || player.name;
      source_name = choice.source_name || choice_context.source_name || "天方奧援";
      this.log(
        `${initiator_name} used ${source_name} to force ${target_name} to discard ${chosen?.name ?? String(chosen)}`,
      );
      return {
        success: true,
        discarded_card: chosen?.name ?? String(chosen),
        target_player_name: target_name,
        initiator_player_name: initiator_name,
        choice_key,
      };
    }
    if (choice_key === "era_red_discard_to_build_near_target") {
      if (!contains(player.hand, chosen)) {
        return { error: "Chosen card not in hand" };
      }
      return this._resolve_era_red_discard_to_build_choice(player, choice, [chosen]);
    }
    return { error: "Unsupported pending choice type" };
  }

  _resolve_multi_card_choice(this: Game, player: Player, choice: Data, indices: any) {
    let ok,
      err,
      card,
      drawn,
      selected_names,
      inspected_names,
      context,
      source_name,
      drawn_names,
      draw_after,
      chosen_names,
      initiator,
      response: Data,
      starters,
      chosen_cards,
      zones,
      removed_cards,
      zone,
      returned;
    const cards = choice.cards ?? [];
    const count = integer(choice.count ?? 1);
    const min_count = integer((choice.min_count ?? null) != null ? (choice.min_count ?? count) : count);
    if (!Array.isArray(indices)) {
      return { error: "Invalid choice count" };
    }
    if (
      ["red_army_ccdi_discard_draw", "era_red_discard_to_build_near_target"].includes(choice.choice_key ?? null)
    ) {
      if (size(indices) < min_count || size(indices) > count) {
        return { error: "Invalid choice count" };
      }
    } else if (size(indices) !== count) {
      return { error: "Invalid choice count" };
    }
    if (size(new Set(listOf(indices))) !== size(indices)) {
      return { error: "Duplicate choice indices" };
    }
    if (listOf(indices).some((i) => i == null || i < 0 || i >= size(cards))) {
      return { error: "Invalid choice index" };
    }
    const choice_key = choice.choice_key ?? null;
    const selected_cards = listOf(indices).map((i) => cards[i]);
    if (choice_key === "red_army_ccdi_discard_draw") {
      [ok, err] = this._red_army_can_use_action(player, "中紀委");
      if (!present(ok)) {
        return { error: err };
      }
      for (card of selected_cards) {
        if (!contains(player.hand, card)) {
          return { error: "Chosen card not in hand" };
        }
      }
      for (card of selected_cards) {
        removeItem(player.hand, card);
        player.deck.discard([card]);
      }
      drawn = present(selected_cards) ? this._draw_player_cards(player, size(selected_cards)) : [];
      this._mark_red_army_action_used("中紀委");
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
      this.pending_choice = null;
      this.log(`${player.name} triggered 中紀委, discarded ${size(selected_cards)}, and drew ${size(drawn)}`);
      return {
        success: true,
        name: "中紀委",
        chosen_cards: listOf(selected_cards).map((card) => card?.name ?? String(card)),
        discarded: size(selected_cards),
        drawn: size(drawn),
        choice_key,
      };
    }
    if (choice_key === "era_red_discard_to_build_near_target") {
      return this._resolve_era_red_discard_to_build_choice(player, choice, selected_cards);
    }
    if (choice_key === "era_inspect_deck_top_and_reorder") {
      const inspected_cards = listOf(choice.cards ?? []);
      const top_count = integer(choice.top_count ?? count);
      if (size(indices) !== top_count) {
        return { error: "Invalid choice count" };
      }
      if (listOf(inspected_cards).some((card) => !contains(player.deck.draw_pile, card))) {
        return { error: "Inspected deck cards changed" };
      }
      for (card of inspected_cards) {
        removeItem(player.deck.draw_pile, card);
      }
      const selected_set = new Set(listOf(selected_cards));
      const remaining_top_first = listOf(inspected_cards).filter((card) => !contains(selected_set, card));
      player.deck.draw_pile.push(...listOf(remaining_top_first).reverse());
      player.deck.draw_pile.push(...listOf(selected_cards).reverse());
      this.pending_choice = null;
      selected_names = listOf(selected_cards).map((card) => card?.name ?? String(card));
      inspected_names = listOf(inspected_cards).map((card) => card?.name ?? String(card));
      const new_top_names = listOf(player.deck.draw_pile.slice(-top_count))
        .reverse()
        .map((card) => card?.name ?? String(card));
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      if (present(context.era_id ?? null)) {
        (this.turn_log.era_effects_applied ??= []).push({
          era: context.era_id ?? null,
          type: "inspect_deck_top_and_reorder",
          inspected: inspected_names,
          selected_top: selected_names,
        });
      }
      source_name = choice.source_name || "時代關卡";
      this.log(`${player.name} reordered deck top via ${source_name}: ${selected_names.join(", ")}`);
      drawn_names = [];
      draw_after = integer(context.draw_after_reorder ?? 0);
      if (present(draw_after)) {
        drawn = this._draw_player_cards(player, draw_after);
        drawn_names = listOf(drawn).map((card) => card?.name ?? String(card));
        this.log(`${player.name} drew ${size(drawn)} card(s) after reordering via ${source_name}`);
      }
      if (present(context.faction_action_name ?? null)) {
        this.turn_log.faction_action_used = true;
        this._track_event_progress("use_faction_ability", undefined, undefined, player);
      }
      return {
        success: true,
        choice_key,
        inspected_cards: inspected_names,
        chosen_cards: selected_names,
        deck_top: new_top_names,
        ...(present(drawn_names) ? { drawn_cards: drawn_names } : {}),
      };
    }
    if (["discard_self", "event_discard_self"].includes(choice_key)) {
      for (card of selected_cards) {
        if (!contains(player.hand, card)) {
          return { error: "Chosen card not in hand" };
        }
      }
      const non_starters = listOf(selected_cards).filter(
        (card) => !["追隨者", "樂捐者"].includes(card?.name ?? String(card)),
      );
      if (size(non_starters) === size(selected_cards)) {
        this.turn_log.non_starter_discard = true;
      }
      for (card of selected_cards) {
        removeItem(player.hand, card);
        player.deck.discard([card]);
      }
      if (
        present(choice.grant_propaganda_if_all_non_starter ?? null) &&
        size(non_starters) === size(selected_cards)
      ) {
        player.resources.propaganda += integer(choice.grant_propaganda_if_all_non_starter ?? null);
      }
      this.pending_choice = null;
      chosen_names = listOf(selected_cards).map((card) => card?.name ?? String(card));
      this.log(
        `${player.name} discarded ${size(selected_cards)} chosen card(s): ${chosen_names.join(", ")} (hand ${size(player.hand)}, deck ${size(player.deck.draw_pile)}, discard ${size(player.deck.discard_pile)})`,
      );
      return { success: true, chosen_cards: chosen_names };
    }
    if (["armed_target_discard", "era_bonus_discard_on_red_card"].includes(choice_key)) {
      for (card of selected_cards) {
        if (!contains(player.hand, card)) {
          return { error: "Chosen card not in hand" };
        }
      }
      for (card of selected_cards) {
        removeItem(player.hand, card);
        player.deck.discard([card]);
      }
      this.turn_log.successful_discard = true;
      this.pending_choice = null;
      initiator =
        listOf(this.players).find((p) => (p?.id ?? null) === (choice.initiator_player_id ?? null)) ?? null;
      if (initiator != null && present(choice.draw_on_success ?? null)) {
        this._draw_player_cards(initiator, integer(choice.draw_on_success ?? null));
      }
      const initiator_name = choice.initiator_player_name || "其他玩家";
      const target_name = choice.target_player_name || player.name;
      source_name = choice.source_name || choice_key;
      chosen_names = listOf(selected_cards).map((card) => card?.name ?? String(card));
      this.log(
        `${initiator_name} used ${source_name} to force ${target_name} to discard ${size(chosen_names)} card(s)`,
      );
      if (choice_key === "era_bonus_discard_on_red_card") {
        (this.turn_log.era_effects_applied ??= []).push({
          era: isRecord(choice.context ?? null) ? ((choice.context ?? {}).era_id ?? null) : null,
          type: "bonus_discard_on_red_card",
          status: "resolved",
          discarded_count: size(chosen_names),
          target_player_id: player?.id ?? null,
        });
      }
      response = {
        success: true,
        chosen_cards: chosen_names,
        target_player_name: target_name,
        initiator_player_name: initiator_name,
        choice_key,
      };
      const followup = this._start_era_followup_target_choice(choice.era_followup_target_choice ?? null);
      if (followup && present(followup.pending_choice ?? null)) {
        response.pending_choice = true;
      }
      return response;
    }
    if (choice_key === "trash_from_hand_or_discard") {
      starters = new Set(["追隨者", "樂捐者"]);
      chosen_cards = [];
      zones = [];
      removed_cards = [];
      for (const entry of selected_cards) {
        card = isRecord(entry) ? (entry.card ?? null) : entry;
        zone = isRecord(entry) ? (entry.zone ?? null) : null;
        const zone_label = isRecord(entry) ? (entry.zone_label ?? null) : null;
        if (zone === "hand") {
          if (!contains(player.hand, card)) {
            return { error: "Chosen card not in hand" };
          }
          removeItem(player.hand, card);
        } else if (zone === "discard") {
          if (!contains(player.deck.discard_pile, card)) {
            return { error: "Chosen card not in discard pile" };
          }
          removeItem(player.deck.discard_pile, card);
        } else {
          return { error: "Unsupported trash source" };
        }
        if (!contains(starters, card?.name ?? String(card))) {
          this.turn_log.non_starter_discard = true;
        }
        returned = this._return_removed_card_to_purchase_supply(card);
        if (returned == null) {
          returned = this._remove_card_from_game(card);
        }
        chosen_cards.push(card?.name ?? String(card));
        zones.push(zone_label || zone);
        removed_cards.push(returned);
      }
      this.pending_choice = null;
      source_name = choice.source_name || choice_key;
      this.log(`${player.name} trashed ${size(chosen_cards)} chosen card(s) via ${source_name}`);
      return { success: true, chosen_cards, zones, removed_cards };
    }
    return { error: "Unsupported pending choice type" };
  }

  _resolve_option_choice(this: Game, player: Player, choice: Data, index: any) {
    let context: Data,
      actor: Player,
      sacrifice_town: string,
      flow_context: Data,
      targets,
      source_name,
      reward,
      reward_name,
      result,
      pending_target_result,
      recipients,
      range_limit,
      nested_result;
    const options = choice.options ?? [];
    if (index == null || index < 0 || index >= size(options)) {
      return { error: "Invalid choice index" };
    }
    const choice_key = choice.choice_key ?? null;
    if (choice_key === "shared_spy_origin_consent") {
      context = { ...(choice.context ?? {}) };
      actor = listOf(this.players).find((p) => (p?.id ?? null) === (context.actor_player_id ?? null)) ?? null;
      sacrifice_town = context.sacrifice_town ?? null;
      flow_context = { ...(context.flow_context ?? {}) };
      this.pending_choice = null;
      if (actor == null || !present(sacrifice_town)) {
        return { error: "Shared spy origin is no longer valid" };
      }
      const restore_actor_choice = (message: any, exclude_declined_origin = false): any => {
        const blocked_towns = new Set(listOf(flow_context.declined_shared_origin_towns ?? []));
        if (present(exclude_declined_origin)) {
          blocked_towns.add(sacrifice_town);
        }
        let towns = this._interactive_support_sacrifice_towns(
          actor,
          integer((flow_context.effect_payload ?? {}).range ?? 1),
          this._target_players_for_interaction(actor, flow_context.target_player_id ?? null),
          (flow_context.effect_payload ?? {}).target_region ?? null,
          true,
        );
        towns = listOf(towns).filter((entry) => !contains(blocked_towns, entry.town ?? null));
        if (present(towns)) {
          flow_context.declined_shared_origin_towns = listOf(blocked_towns).sort();
          this._set_pending_support_flow_choice(
            actor,
            "card_dissolve_interaction",
            "sacrifice_town",
            `派遣間諜：${message}，請重新選擇要瓦解的起點組織。`,
            {
              source_name: "派遣間諜",
              towns: towns,
              context: flow_context,
              ...this._dissolve_cancel_kwargs(flow_context),
            },
          );
        } else {
          const deferred_triggers = flow_context.post_play_faction_triggers ?? null;
          if (isRecord(deferred_triggers)) {
            takeField(flow_context, "post_play_faction_triggers", null);
            const trigger_player =
              listOf(this.players).find(
                (candidate) => candidate.id === (deferred_triggers.player_id ?? null),
              ) ?? actor;
            this._apply_card_play_faction_abilities(
              trigger_player,
              present(deferred_triggers.cost_has_money ?? null),
              present(deferred_triggers.cost_has_propaganda ?? null),
              deferred_triggers.played_card ?? null,
              deferred_triggers.used_faction_ability_names ?? null,
            );
          }
        }
        return { success: true, pending_choice: present(towns), declined: true };
      };
      if (index === 0) {
        this.log(
          `${player.name} declined ${actor.name}'s request to use the organization at ${sacrifice_town} for 派遣間諜`,
        );
        return restore_actor_choice("組織擁有者不同意", true);
      }
      const next_context: Data = { ...flow_context, sacrifice_town, sacrifice_owner_player_id: player.id };
      const sacrifice = this._confirmed_sacrifice(actor, next_context);
      if (!sacrifice) {
        return restore_actor_choice("共用組織狀態已改變");
      }
      if (!present(sacrifice.targets)) {
        return restore_actor_choice("已無合法目標");
      }
      this.log(
        `${player.name} agreed that ${actor.name} may dissolve the organization at ${sacrifice_town} for 派遣間諜`,
      );
      const max_steps = integer((flow_context.effect_payload ?? {}).range ?? 1);
      this._set_pending_support_flow_choice(
        actor,
        "card_dissolve_interaction",
        "target",
        `派遣間諜：選擇 ${sacrifice_town} ${max_steps} 格內的 1 個敵方組織瓦解。`,
        {
          source_name: "派遣間諜",
          targets: sacrifice.targets,
          context: next_context,
          ...this._dissolve_cancel_kwargs(next_context),
        },
      );
      return { success: true, pending_choice: true, town: sacrifice_town };
    }
    if (choice_key === "org_exp_repeat_prompt") {
      context = { ...(choice.context ?? {}) };
      source_name = choice.source_name || context.card_name || "組織經驗甲";
      this.pending_choice = null;
      if (index === 0) {
        this.log(`${player.name} declined to repeat build via ${source_name}`);
        return { success: true, choice_key, declined: true };
      }
      const min_cost = integer((context.effect ?? {}).repeat_on_discard_min_cost || 4);
      const qualifying = this._org_exp_repeat_qualifying_cards(player, min_cost);
      if (!present(qualifying)) {
        return { error: "No qualifying card to discard" };
      }
      this._set_pending_card_choice(
        player,
        "org_exp_repeat_discard",
        qualifying,
        `${source_name}：選擇 1 張購買費用${min_cost}點以上的手牌棄掉。`,
        { source_name: source_name, context: context },
      );
      return { success: true, choice_key, pending_choice: true };
    }
    if (choice_key === "ethnic_ritual_miss_reward") {
      const base_result = { ...((choice.context ?? {}).base_result ?? {}) };
      if (index === 1) {
        player.resources.money += 2;
        reward = { money: 2, propaganda: 0 };
      } else {
        player.resources.propaganda += 2;
        reward = { money: 0, propaganda: 2 };
      }
      this.pending_choice = null;
      this.log(`${player.name} chose 民族祭儀 miss reward: ${index === 1 ? "2 money" : "2 propaganda"}`);
      return { success: true, result: { ...base_result, reward } };
    }
    if (choice_key === "guerrilla_reward") {
      const red_player_id = (choice.context ?? {}).red_player_id ?? null;
      const red_player = listOf(this.players).find((candidate) => candidate.id === red_player_id) ?? null;
      this.pending_choice = null;
      if (index === 0) {
        const drawn = this._draw_player_cards(player, 1);
        this.log(`${player.name} triggered 游擊隊 and chose to draw 1 card`);
        return { success: true, choice_key, choice: "draw", drawn: size(drawn) };
      }
      if (red_player == null || !present(red_player.hand)) {
        return { error: "紅軍目前沒有手牌可以棄置" };
      }
      const discarded = red_player.hand.pop()!;
      red_player.deck.discard([discarded]);
      const card_name = discarded?.name ?? String(discarded);
      this.log(`${player.name} triggered 游擊隊 and chose to force ${red_player.name} to discard ${card_name}`);
      return { success: true, choice_key, choice: "red_discard", discarded: card_name };
    }
    if (choice_key === "show_strength_reward") {
      this.pending_choice = null;
      if (index === 0) {
        player.resources.propaganda += 3;
        reward = { propaganda: 3, money: 0 };
        reward_name = "3 propaganda";
      } else {
        player.resources.money += 3;
        reward = { propaganda: 0, money: 3 };
        reward_name = "3 money";
      }
      this.log(`${player.name} triggered 展現實力 and chose ${reward_name}`);
      return { success: true, choice_key, reward };
    }
    if (choice_key === "choose_one") {
      const selected = options[index];
      context = { ...(choice.context ?? {}) };
      context.choice_index = index;
      source_name = context.card_name || (choice.source_name ?? null);
      range_limit = integer(context.range_limit ?? 1);
      if (
        source_name === "情報網" &&
        listOf(selected.effect ?? []).some((nested) => isRecord(nested) && nested.type === "dissolve")
      ) {
        targets = this._interactive_support_dissolve_targets(
          player,
          false,
          range_limit,
          this._target_players_for_interaction(player, context.target_player_id ?? null),
          context.target_region ?? null,
          true,
        );
        // Reject before touching the choice, so the player can still pick the other option.
        if (!present(targets)) {
          return { error: "目前沒有可瓦解的對手組織。" };
        }
      }
      this.pending_choice = null;
      result = null;
      pending_target_result = null;
      for (const nested of selected.effect ?? []) {
        const nested_type = isRecord(nested) ? (nested.type ?? null) : null;
        if (nested_type === "add_internal_conflict" && source_name === "情報網") {
          recipients = this._intel_network_recipient_targets(player);
          if (present(recipients)) {
            const max_targets = Math.min(integer(nested.max_targets ?? 3), size(recipients));
            pending_target_result = this._set_pending_target_choice(
              player,
              INTEL_NETWORK_RECIPIENT_CHOICE_KEY,
              recipients,
              `情報網：選擇 1 至 ${max_targets} 位其他玩家，各在其棄牌堆放入 1 張內鬥。`,
              {
                source_name: "情報網",
                context: { ...context, internal_conflict_effect: { ...nested } },
                multi_select: true,
                count: max_targets,
                min_count: 1,
                ...this._dissolve_cancel_kwargs(context),
              },
            );
            result = pending_target_result;
            continue;
          }
        }
        if (nested_type === "dissolve" && source_name === "情報網") {
          pending_target_result = this._set_pending_target_choice(
            player,
            "intel_network_dissolve_target",
            targets,
            `情報網：選擇 1 個要瓦解的 ${range_limit} 格內敵方組織。`,
            { source_name: "情報網", context: context, ...this._dissolve_cancel_kwargs(context) },
          );
          result = pending_target_result;
          continue;
        }
        nested_result = this.effect_engine.execute(nested, player, this, context);
        if (isRecord(nested_result) && present(nested_result.pending_choice ?? null)) {
          result = nested_result;
        }
      }
      this.log(`${player.name} resolved choose_one option ${index}`);
      const still_pending = isRecord(result) && (result.pending_choice ?? null);
      if (!present(still_pending)) {
        choice.is_final_confirmation = true;
      }
      return {
        success: true,
        choice_index: index,
        label: selected.label ?? null,
        ...(present(still_pending) ? { pending_choice: true } : {}),
      };
    }
    return { error: "Unsupported pending choice type" };
  }

  _live_pending_town_choices(this: Game, player: Player, choice: Data) {
    const choice_key = choice.choice_key ?? null;
    const context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
    if (choice_key === "card_build_organization") {
      return this._card_build_town_choices(player, context.effect ?? {});
    }
    if (choice_key === "era_red_build_near_target") {
      const effect = isRecord(context.effect ?? null) ? (context.effect ?? null) : {};
      const built_towns = new Set(listOf(context.built_towns ?? []));
      return listOf(this._era_build_towns_near_target(player, effect)).filter(
        (entry) => !contains(built_towns, entry.town ?? null),
      );
    }
    return null;
  }

  _resolve_town_choice(this: Game, player: Player, choice: Data, index: any) {
    let remaining_before,
      context,
      remaining_effects,
      idx,
      effect,
      remaining,
      continuation,
      response: Data,
      remaining_builds,
      built_towns: string[],
      source_name;
    const live_towns = this._live_pending_town_choices(player, choice);
    if (live_towns != null) {
      choice.towns = live_towns;
    }
    let towns = choice.towns ?? [];
    if (index == null || index < 0 || index >= size(towns)) {
      return { error: "Invalid choice index" };
    }
    const selected = towns[index] ?? {};
    const town = selected.town ?? null;
    if (!present(town)) {
      return { error: "Invalid town choice" };
    }
    const choice_key = choice.choice_key ?? null;
    if (choice_key === "event_build_organization" && lookup(player.organizations, town, 0) > 0) {
      this.pending_choice = null;
      this.log(`${player.name} already had organization in ${town}; consumed stale event build choice`);
      return { success: true, choice_index: index, town, selected, choice_key, recovered_stale_choice: true };
    }
    if (
      ["event_build_organization", "card_build_organization", "era_red_build_near_target"].includes(choice_key)
    ) {
      if (!this._can_player_build_in_town(player, town)) {
        return { error: "Cannot build in enemy-occupied or invalid town" };
      }
    }
    if (choice_key === "event_build_organization") {
      this._place_organization(player, town);
      this.log(`${player.name} built organization in ${town} via event`);
    } else if (choice_key === "card_build_organization") {
      remaining_before = this._remaining_card_build_entitlements();
      this._place_organization(player, town);
      this._record_action_build(player, town);
      this.log(`${player.name} built organization in ${town} via ${choice.source_name || "card"}`);
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      this.pending_choice = null;
      if (present(this._maybe_prompt_org_exp_repeat_build(player, context))) {
        return {
          success: true,
          choice_index: index,
          town,
          selected,
          choice_key,
          pending_choice: true,
          remaining_builds: Math.max(0, remaining_before - 1),
        };
      }
      remaining_effects = listOf(context.remaining_effects ?? []);
      for ([idx, effect] of indexed(remaining_effects)) {
        context.remaining_effects = remaining_effects.slice(idx + 1);
        const result = this.effect_engine.execute(effect, player, this, context);
        if (isRecord(result) && present(result.pending_choice ?? null)) {
          if (
            this.pending_choice != null &&
            ((this.pending_choice as Data).choice_key ?? null) === "card_build_organization"
          ) {
            remaining = this._refresh_card_build_choice_projection();
          } else {
            remaining = this._remaining_card_build_entitlements();
          }
          return {
            success: true,
            choice_index: index,
            town,
            selected,
            choice_key,
            pending_choice: true,
            remaining_builds: remaining,
          };
        }
      }
      continuation = this._resume_card_build_queue_if_idle(player);
      response = {
        success: true,
        choice_index: index,
        town,
        selected,
        choice_key,
        remaining_builds: this._remaining_card_build_entitlements(),
      };
      if (continuation) {
        Object.assign(response, continuation);
      }
      return response;
    } else if (choice_key === "era_red_build_near_target") {
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      remaining_builds = Math.max(0, integer(context.remaining_builds ?? 1));
      if (remaining_builds <= 0) {
        return { error: "No era builds remaining" };
      }
      if (lookup(player.organizations, town, 0) > 0) {
        return { error: "Era build town already has your organization" };
      }
      this._place_organization(player, town);
      const applied_entry: Data = {
        era: context.era_id ?? null,
        type: "red_discard_to_build_near_target",
        town,
        discarded_cards: listOf(context.discarded_cards ?? []),
        build_index: size(listOf(context.built_towns ?? [])) + 1,
        build_total: integer(context.build_total ?? remaining_builds),
      };
      (this.turn_log.era_effects_applied ??= []).push(applied_entry);
      built_towns = [...listOf(context.built_towns ?? []), ...[town]];
      remaining_builds -= 1;
      if (remaining_builds > 0) {
        effect = isRecord(context.effect ?? null) ? (context.effect ?? null) : {};
        towns = listOf(this._era_build_towns_near_target(player, effect)).filter(
          (entry) => !contains(new Set(listOf(built_towns)), entry.town ?? null),
        );
        source_name = choice.source_name || context.era_name || "時代關卡";
        if (present(towns)) {
          this._set_pending_town_choice(
            player,
            "era_red_build_near_target",
            towns,
            `${source_name}：還可免費建立 ${remaining_builds} 個紅軍組織。`,
            { source_name: source_name, context: { ...context, remaining_builds, built_towns } },
          );
          this.log(
            `${player.name} built organization in ${town} via era effect; ${remaining_builds} build(s) remain`,
          );
          return {
            success: true,
            choice_index: index,
            town,
            selected,
            choice_key,
            pending_choice: true,
            remaining_builds,
          };
        }
        this.log(
          `${player.name} built organization in ${town} via era effect; no more valid towns for remaining builds`,
        );
        this.pending_choice = null;
        return {
          success: true,
          choice_index: index,
          town,
          selected,
          choice_key,
          remaining_builds_unresolved: remaining_builds,
          no_more_valid_towns: true,
        };
      }
      this.log(`${player.name} built organization in ${town} via era effect`);
      this.pending_choice = null;
      return { success: true, choice_index: index, town, selected, choice_key, remaining_builds: 0 };
    }
    this.pending_choice = null;
    return { success: true, choice_index: index, town, selected, choice_key };
  }

  _intel_network_recipient_targets(this: Game, player: Player) {
    return listOf(this.players)
      .filter((other) => other !== player && (other?.id ?? null) !== (player?.id ?? null))
      .map((other) => ({ id: other.id, player_id: other.id, label: other.name }));
  }

  _resolve_intel_network_recipient_choice(
    this: Game,
    player: Player,
    choice: Data,
    index: any,
    target_player_ids: string[] | null = null,
  ) {
    let selected_ids;

    const targets = choice.targets ?? [];
    const max_count = integer(choice.count || 0);
    if (target_player_ids != null && index != null) {
      return { error: "情報網目標格式無效" };
    }
    if (target_player_ids != null) {
      selected_ids = target_player_ids;
    } else if (Array.isArray(index)) {
      if (
        listOf(index).some((i) => typeof i === "boolean" || !Number.isInteger(i) || i < 0 || i >= size(targets))
      ) {
        return { error: "Invalid choice index" };
      }
      selected_ids = listOf(index).map((i) => targets[i].id ?? null);
    } else {
      return { error: `情報網必須選擇 1 至 ${max_count} 位其他玩家` };
    }
    if (!Array.isArray(selected_ids) || listOf(selected_ids).some((i) => !(typeof i === "string"))) {
      return { error: "情報網目標格式無效" };
    }
    selected_ids = listOf(selected_ids);
    if (!(1 <= size(selected_ids) && size(selected_ids) <= max_count)) {
      return { error: `情報網必須選擇 1 至 ${max_count} 位其他玩家` };
    }
    if (size(new Set(listOf(selected_ids))) !== size(selected_ids)) {
      return { error: "情報網不能重複選擇同一位玩家" };
    }
    if (contains(selected_ids, player.id)) {
      return { error: "情報網不能選擇自己" };
    }
    const offered_ids = new Set(listOf(targets).map((entry) => entry.id ?? null));
    const live_ids = new Set(listOf(this._intel_network_recipient_targets(player)).map((entry) => entry.id));
    if (
      listOf(selected_ids).some(
        (selected_id) => !contains(offered_ids, selected_id) || !contains(live_ids, selected_id),
      )
    ) {
      return { error: "情報網只能選擇其他有效玩家" };
    }
    const context = { ...(isRecord(choice.context ?? null) ? (choice.context ?? null) : {}) };
    const effect = takeField(context, "internal_conflict_effect", null) || {
      type: "add_internal_conflict",
      count: 1,
    };
    this.pending_choice = null;
    this.effect_engine.execute(effect, player, this, { ...context, target_player_ids: selected_ids });
    choice.is_final_confirmation = true;
    return { success: true, choice_key: choice.choice_key ?? null, target_player_ids: selected_ids };
  }

  _resolve_target_choice(this: Game, player: Player, choice: Data, index: any) {
    let target_player, target_player_id: string, town: string, context, result, ok, err, topdecked, added;
    const targets = choice.targets ?? [];
    if (index == null || index < 0 || index >= size(targets)) {
      return { error: "Invalid choice index" };
    }
    const selected = targets[index] ?? {};
    if (choice.choice_key === "bait_exhaustion_target" && selected.skip === true) {
      this.pending_choice = null;
      return { success: true, choice_key: choice.choice_key, skipped: true };
    }
    const target_id = selected.id ?? null;
    if (target_id == null) {
      return { error: "Invalid target choice" };
    }
    const choice_key = choice.choice_key ?? null;
    if (choice_key === "bait_exhaustion_target") {
      if (target_id === player.id) return { error: "Invalid target choice" };
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      if (target_player == null) {
        return { error: "Target player not found" };
      }
      if (!present(target_player?.hand ?? null)) {
        return { error: "Target player has no hand cards" };
      }
      const source_name = (choice.context ?? {}).source_name || "誘導虛耗";
      this.pending_choice = {
        type: "card_choice",
        choice_key: "bait_exhaustion_target_discard",
        player_id: target_player.id,
        cards: listOf(target_player.hand),
        prompt: `${source_name}：請選擇 1 張手牌棄掉。`,
        source_name,
        context: {
          initiator_player_id: player.id,
          initiator_player_name: player?.name ?? String(player?.id ?? ""),
          target_player_id: target_player.id,
          target_player_name: target_player?.name ?? String(target_id),
          ...(isRecord(choice.context ?? null) ? (choice.context ?? null) : {}),
        },
      };
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        target_player_name: target_player?.name ?? String(target_id),
        pending_choice: true,
      };
    }
    if (
      ["intel_network_dissolve_target", "event_red_dissolve", "era_red_bonus_dissolve_target"].includes(
        choice_key,
      )
    ) {
      target_player_id = selected.player_id || target_id;
      town = selected.town ?? null;
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target_player == null) {
        return { error: "Target player not found" };
      }
      if (!present(town)) {
        return { error: "Target town not found" };
      }
      if (choice_key === "intel_network_dissolve_target") {
        context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
        const current_targets = this._interactive_support_dissolve_targets(
          player,
          false,
          integer(context.range_limit ?? 1),
          this._target_players_for_interaction(player, context.target_player_id ?? null),
          context.target_region ?? null,
          true,
        );
        if (
          !listOf(current_targets).some(
            (entry) => (entry.player_id ?? null) === target_player_id && (entry.town ?? null) === town,
          )
        ) {
          return { error: "Target organization is no longer within range" };
        }
      }
      if (choice_key === "era_red_bonus_dissolve_target") {
        context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
        const max_steps = integer(context.max_steps ?? 1);
        const target_camp = context.target_camp ?? null;
        if (present(target_camp) && !present(this._player_matches_camp(target_player, target_camp))) {
          return { error: "Target player is not valid for era effect" };
        }
        const source_towns = pairs(player?.organizations ?? {})
          .filter(([src, count]) => count > 0)
          .map(([src, count]) => src);
        if (!contains(this._towns_within_steps(source_towns, max_steps), town)) {
          return { error: "Target organization is not within era range" };
        }
      }
      result = this.dissolve_organization(player, target_player, town, "card", true);
      if (present(result.error ?? null)) {
        return result;
      }
      choice.is_final_confirmation = true;
      this.pending_choice = null;
      if (choice_key === "era_red_bonus_dissolve_target") {
        (this.turn_log.era_effects_applied ??= []).push({
          era: isRecord(choice.context ?? null) ? ((choice.context ?? {}).era_id ?? null) : null,
          type: "bonus_dissolve_on_red_card_near_self",
          status: "resolved",
          town,
          target_player_id,
        });
      }
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        target_player_name: target_player?.name ?? String(target_player_id),
        town,
      };
    }
    if (choice_key === "red_army_propaganda_department_target") {
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      if (target_player == null || (target_player?.faction_id ?? null) === "red_army") {
        return { error: "Target player not found" };
      }
      [ok, err] = this._red_army_can_use_action(player, "政工部", target_player.id);
      if (!present(ok)) {
        return { error: err };
      }
      topdecked = "內鬥";
      added = this._topdeck_static_purchase_card(target_player, topdecked, "政工部");
      this._mark_red_army_action_used("政工部", target_player.id);
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
      this.pending_choice = null;
      if (present(added)) {
        this.log(
          `${player.name} triggered 政工部 and placed ${added.join("、")} on ${target_player.name}'s deck`,
        );
      } else {
        this.log(`${player.name} triggered 政工部 but ${topdecked} supply was empty`);
      }
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        name: "政工部",
        target_player_name: target_player?.name ?? String(target_id),
        topdecked_card: present(added) ? added.join("、") : null,
        static_supply_empty: !present(added),
      };
    }
    if (choice_key === "red_army_state_security_target") {
      target_player_id = selected.player_id || target_id;
      town = selected.town ?? null;
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target_player == null) {
        return { error: "Target player not found" };
      }
      if (!present(town)) {
        return { error: "Target town not found" };
      }
      [ok, err] = this._red_army_can_use_action(player, "國安部", target_player.id);
      if (!present(ok)) {
        return { error: err };
      }
      result = this.dissolve_organization(player, target_player, town, "faction_action", true);
      if (present(result.error ?? null)) {
        return result;
      }
      this._mark_red_army_action_used("國安部", target_player.id);
      this._track_event_progress("use_faction_ability", undefined, undefined, player);
      this.pending_choice = null;
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        name: "國安部",
        target_player_name: target_player?.name ?? String(target_player_id),
        town,
      };
    }
    if (choice_key === "red_support_target_player") {
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      if (target_player == null) {
        return { error: "Target player not found" };
      }
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      const card = context.card ?? null;
      if (card == null) {
        return { error: "Support card context missing" };
      }
      target_player.deck.discard([card]);
      this.pending_choice = null;
      this.log(`${player.name} 將紅軍奧援放入 ${target_player.name} 的棄牌堆`);
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        target_player_name: target_player?.name ?? String(target_id),
        moved_to_player_id: target_player?.id ?? null,
        moved_to_player_name: target_player?.name ?? String(target_id),
      };
    }
    if (choice_key === "imitate_topdeck_target") {
      result = this._perform_imitate_topdeck(player, target_id);
      this.pending_choice = null;
      if (present(result.error ?? null)) {
        return result;
      }
      return {
        success: true,
        choice_index: index,
        target_id,
        selected,
        choice_key,
        imitated_card: result.imitated_card ?? null,
        target_player_name: result.target_player_name ?? null,
      };
    }
    this.pending_choice = null;
    return { success: true, choice_index: index, target_id, selected, choice_key };
  }

  _still_valid_accumulated_dissolve_picks(this: Game, player: Player, context: any, picks: any) {
    const payload = context.effect_payload ?? {};
    const target_players = this._target_players_for_interaction(player, context.target_player_id ?? null);
    const valid: any[] = [];
    for (const candidate_pick of picks) {
      const other_picks = listOf(picks).filter((pick) => pick !== candidate_pick);
      const live_targets = this._interactive_support_dissolve_targets(
        player,
        false,
        integer(payload.range ?? 1),
        target_players,
        payload.target_region ?? null,
        present(context.include_shared_source ?? false),
        this._reserved_shield_discards_for_picks(other_picks),
        this._target_keys_for_picks(other_picks, player),
      );
      if (
        listOf(live_targets).some(
          (entry) =>
            (entry.player_id ?? null) === (candidate_pick.target_player_id ?? null) &&
            (entry.town ?? null) === (candidate_pick.town ?? null),
        )
      ) {
        valid.push(candidate_pick);
      }
    }
    return valid;
  }

  _apply_accumulated_dissolve_picks(this: Game, player: Player, choice: Data, picks: any) {
    const card_name = choice.source_name ?? "奧援";
    const applied: any[] = [];
    for (const pick of picks) {
      const target_player =
        listOf(this.players).find((p) => (p?.id ?? null) === (pick.target_player_id ?? null)) ?? null;
      if (target_player == null) {
        continue;
      }
      const result = this.dissolve_organization(player, target_player, pick.town ?? null, "support_card", true);
      if (!present(result.error ?? null)) {
        applied.push({ town: pick.town ?? null, target_player_id: pick.target_player_id ?? null });
      }
    }
    choice.is_final_confirmation = true;
    this.pending_choice = null;
    this.log(`${player.name} resolved ${card_name}: dissolved ${size(applied)} organization(s)`);
    return { success: true, dissolved: applied, target_count: size(applied) };
  }

  _confirmed_sacrifice(this: Game, player: Player, context: Data) {
    const town = context.sacrifice_town;
    const owner = this._shared_origin_owner(player, town);
    if (owner == null || owner.id !== (context.sacrifice_owner_player_id ?? player.id) || town === owner.base) {
      return null;
    }
    const payload = context.effect_payload ?? {};
    const targets = this._interactive_support_dissolve_targets_near_town(
      player,
      town,
      integer(payload.range ?? 1),
      this._target_players_for_interaction(player, context.target_player_id ?? null),
      payload.target_region ?? null,
      [owner.id, town],
    );
    return { owner, town, targets };
  }

  _refresh_support_flow_choice_after_stale_result(this: Game, player: Player, choice: Data): boolean {
    let towns, targets, payload;

    const context = { ...(choice.context ?? {}) };
    const effect_type = context.effect_type ?? null;
    const step = choice.step ?? null;
    const refreshed = { ...choice };
    // A refreshed list can put a different player or town at the same index.
    delete refreshed.choice_id;
    if (step === "town") {
      const near_only = effect_type === "interactive_build_near_inner";
      towns = this._interactive_support_build_towns(player, near_only);
      refreshed.towns = towns;
      if (present(towns)) {
        this.pending_choice = refreshed;
        return true;
      }
      return false;
    }
    if (step === "sacrifice_town") {
      towns = this._interactive_support_sacrifice_towns(
        player,
        integer((context.effect_payload ?? {}).range ?? 1),
        this._target_players_for_interaction(player, context.target_player_id ?? null),
        (context.effect_payload ?? {}).target_region ?? null,
        present(context.include_shared_source ?? false),
      ).filter((entry) => !contains(context.declined_shared_origin_towns ?? [], entry.town));
      refreshed.towns = towns;
      if (present(towns)) {
        this.pending_choice = refreshed;
        return true;
      }
      return false;
    }
    if (step !== "target") {
      return false;
    }
    if (effect_type === "interactive_dissolve_self_and_enemy") {
      targets = this._confirmed_sacrifice(player, context)?.targets ?? [];
    } else if (effect_type === "interactive_dissolve_and_build") {
      payload = context.effect_payload ?? {};
      targets = listOf(
        this._interactive_support_dissolve_targets(
          player,
          false,
          integer(payload.range ?? 1),
          this._target_players_for_interaction(player, context.target_player_id ?? null),
          payload.target_region ?? null,
          present(context.include_shared_source ?? false),
        ),
      ).filter((entry) =>
        this._can_replace_dissolved_org_with_own(
          player,
          listOf(this.players).find((p) => (p?.id ?? null) === (entry.player_id ?? null)) ?? null,
          entry.town ?? null,
        ),
      );
    } else if (effect_type === "interactive_dissolve_many_near") {
      const accumulated_picks = context.accumulated_dissolve_picks ?? [];
      targets = this._interactive_support_dissolve_targets(
        player,
        false,
        integer((context.effect_payload ?? {}).range ?? 1),
        this._target_players_for_interaction(player, context.target_player_id ?? null),
        (context.effect_payload ?? {}).target_region ?? null,
        present(context.include_shared_source ?? false),
        this._reserved_shield_discards_for_picks(accumulated_picks),
        this._target_keys_for_picks(accumulated_picks, player),
      );
    } else if (effect_type === "force_discard_near") {
      payload = context.effect_payload ?? {};
      targets = this._interactive_support_discard_targets_near(
        player,
        integer(payload.range ?? 1),
        this._target_players_for_interaction(player, context.target_player_id ?? null),
        payload.target_region ?? null,
        present(context.include_shared_source ?? false),
      );
    } else {
      targets = [];
    }
    refreshed.targets = targets;
    if (present(targets)) {
      this.pending_choice = refreshed;
      return true;
    }
    return false;
  }

  _resolve_support_flow_choice(this: Game, player: Player, choice: Data, index: any) {
    let result, context, still_valid_picks: Data[];
    const step = choice.step ?? null;
    if (["town", "sacrifice_town"].includes(step)) {
      result = this._resolve_town_choice(player, choice, index);
    } else if (step === "target") {
      result = this._resolve_target_choice(player, choice, index);
    } else {
      return { error: "Unsupported support flow step" };
    }
    if (present(result.error ?? null)) {
      return result;
    }
    const response: Data = this._resolve_support_interaction_result(player, result, choice);
    if (isRecord(response) && present(response.error ?? null)) {
      if (present(this._refresh_support_flow_choice_after_stale_result(player, choice))) {
        return { ...response, pending_choice: true, retryable: true };
      }
      context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
      if (context.effect_type === "interactive_dissolve_self_and_enemy") {
        // No replacement: keep the original choice cancellable instead of committing a failed play.
        this.pending_choice = choice;
        return response;
      }
      if ((context.effect_type ?? null) === "interactive_dissolve_many_near") {
        const accumulated_picks = listOf(context.accumulated_dissolve_picks ?? []);
        still_valid_picks = this._still_valid_accumulated_dissolve_picks(player, context, accumulated_picks);
        if (present(still_valid_picks)) {
          const stale_towns = listOf(accumulated_picks)
            .filter((pick) => !contains(still_valid_picks, pick))
            .map((pick) => pick.town ?? null);
          this.log(
            `${player.name}'s ${choice.source_name ?? "奧援"} stale target had no legal replacement; resolving ${size(still_valid_picks)} queued target(s)` +
              (present(stale_towns) ? ` after dropping ${stale_towns.join("、")}` : ""),
          );
          return this._apply_accumulated_dissolve_picks(player, choice, still_valid_picks);
        }
      }
      choice.is_final_confirmation = true;
      this.pending_choice = null;
      this.log(`${player.name} 的 ${choice.source_name ?? "奧援"} 因結算時已無合法目標而結束`);
      return {
        success: true,
        effect_fizzled: true,
        reason: response.error ?? null,
        source_name: choice.source_name ?? null,
      };
    }
    if (!isRecord(response) || present(response.pending_choice ?? null)) {
      return response;
    }
    context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
    const followup = this._start_era_followup_discard_choice(context.era_followup_discard_choice ?? null);
    if (followup && present(followup.pending_choice ?? null)) {
      response.pending_choice = true;
    }
    return response;
  }

  cancel_pending_choice(this: Game, player_id: string, expected_choice_id: string | null = null) {
    let removed_from_zone, zone_index, candidate, borrowed_purchase_index, borrowed_owner_id, contributed_name;
    const choice = this.pending_choice ?? {};
    if (!present(choice)) {
      return { error: "No pending choice" };
    }
    if ((choice.player_id ?? null) !== player_id) {
      return { error: "Not your pending choice" };
    }
    if (expected_choice_id != null && (choice.choice_id ?? null) !== expected_choice_id) {
      return { error: "Stale pending choice" };
    }
    const is_registered_cancellable = contains(CANCELLABLE_CHOICE_KEYS, choice.choice_key ?? null);
    if (!present(is_registered_cancellable) && !present(choice.cancellable ?? null)) {
      return { error: "This choice cannot be cancelled" };
    }
    const player = listOf(this.players).find((p) => p.id === player_id) ?? null;
    const rollback_card = choice.rollback_card ?? null;
    if (rollback_card != null) {
      if (player == null) {
        return { error: "Support card cannot be restored" };
      }
      removed_from_zone = false;
      for (const zone_owner of this.players) {
        const zones = [zone_owner.hand, zone_owner.deck.draw_pile, zone_owner.deck.discard_pile];
        for (const zone of zones) {
          for ([zone_index, candidate] of indexed(zone)) {
            if (candidate === rollback_card) {
              zone.splice(zone_index, 1)[0];
              removed_from_zone = true;
              break;
            }
          }
          if (present(removed_from_zone)) {
            break;
          }
        }
        if (present(removed_from_zone)) {
          break;
        }
      }
      borrowed_purchase_index = choice.rollback_borrowed_purchase_area_index ?? null;
      if (!present(removed_from_zone) && borrowed_purchase_index == null) {
        return { error: "Support card cannot be restored" };
      }
      borrowed_owner_id = choice.rollback_borrowed_owner_id ?? null;
      if (present(borrowed_owner_id)) {
        rollback_card._return_to_owner_topdeck = borrowed_owner_id;
      }
      if (borrowed_purchase_index != null) {
        rollback_card._return_to_purchase_area_index = borrowed_purchase_index;
      }
      const hand_index = Math.max(
        0,
        Math.min(integer(choice.rollback_hand_index ?? size(player.hand)), size(player.hand)),
      );
      player.hand.splice(hand_index, 0, rollback_card);
      if (present(choice.rollback_contributed_money_cost ?? null)) {
        this._undo_money_cost_card_played();
      }
      if (present(choice.rollback_contributed_propaganda_cost ?? null)) {
        this._undo_propaganda_cost_card_played();
      }
      contributed_name = choice.rollback_contributed_nonstarter_name ?? null;
      if (present(contributed_name)) {
        this._undo_nonstarter_name_played(contributed_name);
      }
      this._undo_event_progress_delta(choice.rollback_event_progress_delta ?? null);
    }
    this.pending_choice = null;
    const source_name = choice.source_name || (choice.choice_key ?? null);
    this.log(`${player?.name ?? player_id} 取消了 ${source_name}，未消耗能力或卡牌`);
    const response: Data = {
      success: true,
      cancelled: true,
      choice_key: choice.choice_key ?? null,
      source_name,
    };
    if (player != null) {
      const resumed = this._resume_card_build_queue_if_idle(player);
      if (isRecord(resumed) && present(resumed.pending_choice ?? null)) {
        response.pending_choice = true;
      }
    }
    return response;
  }

  resolve_pending_choice(
    this: Game,
    player_id: string,
    index: any,
    target_player_ids: string[] | null = null,
    expected_choice_id: string | null = null,
  ) {
    let result, build_continuation;
    const choice = this.pending_choice ?? {};
    if (!present(choice)) {
      return { error: "No pending choice" };
    }
    if ((choice.player_id ?? null) !== player_id) {
      return { error: "Not your pending choice" };
    }
    if (expected_choice_id != null && (choice.choice_id ?? null) !== expected_choice_id) {
      return { error: "Stale pending choice" };
    }
    const player = listOf(this.players).find((p) => p.id === player_id) ?? null;
    if (!present(player)) {
      return { error: "Player not found" };
    }
    const resolvers: Data = {
      card_choice: this._resolve_card_choice.bind(this),
      multi_card_choice: this._resolve_multi_card_choice.bind(this),
      option_choice: this._resolve_option_choice.bind(this),
      town_choice: this._resolve_town_choice.bind(this),
      target_choice: this._resolve_target_choice.bind(this),
      support_flow_choice: this._resolve_support_flow_choice.bind(this),
      reaction_choice: this._resolve_reaction_choice.bind(this),
    };
    const choice_type = choice.type ?? null;
    if (!contains(resolvers, choice_type)) {
      return { error: "Unsupported pending choice type" };
    }
    const resolver = resolvers[choice_type];
    if (
      Array.isArray(index) &&
      choice_type !== "multi_card_choice" &&
      choice.choice_key !== INTEL_NETWORK_RECIPIENT_CHOICE_KEY
    ) {
      return { error: "Invalid choice index" };
    }
    if (choice_type === "card_choice") {
      result = resolver(player, choice, index, target_player_ids);
    } else if ((choice.choice_key ?? null) === INTEL_NETWORK_RECIPIENT_CHOICE_KEY) {
      result = this._resolve_intel_network_recipient_choice(player, choice, index, target_player_ids);
    } else {
      result = resolver(player, choice, index);
    }
    if (!present(result.error ?? null)) {
      this._settle_deferred_card_play_triggers(player, choice);
    }
    if (!present(result.error ?? null) && !(this.pending_choice != null)) {
      build_continuation = this._resume_card_build_queue_if_idle(player);
      if (present(build_continuation)) {
        result = { ...result, ...build_continuation };
      }
    }
    if (!present(result.error ?? null) && !(this.pending_choice != null)) {
      const continuation = this._continue_era_and_event_flows();
      if (continuation && present(continuation.pending_choice ?? null)) {
        result = { ...result, pending_choice: true };
      }
    }
    if (!present(result.error ?? null) && this.pending_choice != null) {
      result = { ...result, pending_choice: true };
    }
    return result;
  }

  _start_card_dissolve_interaction(
    this: Game,
    player: Player,
    card_name: string,
    requires_self_sacrifice = false,
    range_limit = 1,
    target_player_id: string | null = null,
    target_region: string | null = null,
    extra_context: any = null,
  ) {
    let result;
    const target_players = this._target_players_for_interaction(player, target_player_id);
    const effect_type = present(requires_self_sacrifice)
      ? "interactive_dissolve_self_and_enemy"
      : "interactive_dissolve_many_near";
    const base_context: Data = {
      card_name,
      effect_type,
      effect_payload: { range: range_limit, target_region },
      include_shared_source: true,
      target_player_id,
      ...(isRecord(extra_context) ? extra_context : {}),
    };
    if (present(requires_self_sacrifice)) {
      const towns = this._interactive_support_sacrifice_towns(
        player,
        range_limit,
        target_players,
        target_region,
        true,
      );
      if (!present(towns)) {
        return null;
      }
      result = this._set_pending_support_flow_choice(
        player,
        "card_dissolve_interaction",
        "sacrifice_town",
        `${card_name}：先選擇 1 個要瓦解的己方組織。`,
        {
          source_name: card_name,
          towns: towns,
          context: base_context,
          ...this._dissolve_cancel_kwargs(base_context),
        },
      );
      return { pending_choice: true, ...result };
    }
    const targets = this._interactive_support_dissolve_targets(
      player,
      false,
      range_limit,
      target_players,
      target_region,
      true,
    );
    if (!present(targets)) {
      return null;
    }
    result = this._set_pending_support_flow_choice(
      player,
      "card_dissolve_interaction",
      "target",
      `${card_name}：選擇 1 個要瓦解的鄰近敵方組織。`,
      {
        source_name: card_name,
        targets: targets,
        context: base_context,
        ...this._dissolve_cancel_kwargs(base_context),
      },
    );
    return { pending_choice: true, ...result };
  }

  _sacrifice_opponents(this: Game, player: Player, opponents: Player[], reserved: number) {
    // Before play, the card itself is still in hand but cannot pay for a shield.
    if (player.hand.length > reserved) return opponents;
    return opponents.filter((other) => !this._requires_dissolve_discard(player, other));
  }

  _support_interaction_targets(
    this: Game,
    player: Player,
    effect_type: any,
    payload: any,
    pre_reserved_shield_discards = 0,
  ) {
    if (["interactive_build_anywhere_inner", "interactive_build_near_inner"].includes(effect_type)) {
      return this._interactive_support_build_towns(player, effect_type === "interactive_build_near_inner");
    }
    if (effect_type === "interactive_dissolve_many_near") {
      return this._interactive_support_dissolve_targets(
        player,
        false,
        integer(payload.range ?? 1),
        undefined,
        payload.target_region ?? null,
        true,
        pre_reserved_shield_discards,
      );
    }
    if (effect_type === "interactive_dissolve_self_and_enemy") {
      const opponents = this._target_players_for_interaction(player);
      return this._interactive_support_sacrifice_towns(
        player,
        integer(payload.range ?? 1),
        this._sacrifice_opponents(player, opponents, pre_reserved_shield_discards),
        payload.target_region ?? null,
        true,
      );
    }
    if (effect_type === "interactive_dissolve_and_build") {
      const targets = this._interactive_support_dissolve_targets(
        player,
        false,
        integer(payload.range ?? 1),
        undefined,
        payload.target_region ?? null,
        true,
        pre_reserved_shield_discards,
      );
      return listOf(targets).filter((entry) =>
        this._can_replace_dissolved_org_with_own(
          player,
          listOf(this.players).find((p) => (p?.id ?? null) === (entry.player_id ?? null)) ?? null,
          entry.town ?? null,
        ),
      );
    }
    if (effect_type === "force_discard_near") {
      return this._interactive_support_discard_targets_near(
        player,
        integer(payload.range ?? 1),
        undefined,
        payload.target_region ?? null,
        true,
      );
    }
    return null;
  }

  _start_support_interaction(
    this: Game,
    player: Player,
    card_name: string,
    tier: any,
    region_index: number | null,
    effect_type: any,
    payload: any,
  ): Data | null | false {
    let result;
    const effect_text = this._support_card_effect_text(card_name, tier, region_index);
    const base_context: Data = {
      card_name,
      tier,
      region_index,
      effect_type,
      effect_payload: { ...(payload ?? {}) },
      include_shared_source: true,
      effect_text,
    };
    const targets = this._support_interaction_targets(player, effect_type, payload);
    if (!present(targets)) {
      return null;
    }
    if (effect_type === "interactive_build_anywhere_inner") {
      result = this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "town",
        `${card_name}：選擇 1 個建立組織的牆內城鎮。`,
        { source_name: card_name, towns: targets, context: base_context },
      );
      return { pending_choice: true, ...result };
    }
    if (effect_type === "interactive_build_near_inner") {
      result = this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "town",
        `${card_name}：選擇 1 個己方組織 1 格內的牆內城鎮建立組織。`,
        { source_name: card_name, towns: targets, context: base_context },
      );
      return { pending_choice: true, ...result };
    }
    if (effect_type === "interactive_dissolve_many_near") {
      const total_count = integer((payload ?? {}).count ?? 1);
      const is_multi = total_count > 1;
      const multi_kwargs = present(is_multi)
        ? { remaining_count: total_count, selected_count: 0, total_count }
        : {};
      const prompt = present(is_multi)
        ? `${card_name}：已選 0/${total_count}，選擇 1 個要瓦解的鄰近敵方組織。`
        : `${card_name}：選擇 1 個要瓦解的鄰近敵方組織。`;
      result = this._set_pending_support_flow_choice(player, "support_interaction", "target", prompt, {
        source_name: card_name,
        targets: targets,
        context: base_context,
        ...multi_kwargs,
      });
      return { pending_choice: true, ...result };
    }
    if (effect_type === "interactive_dissolve_self_and_enemy") {
      result = this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "sacrifice_town",
        `${card_name}：先選擇 1 個要瓦解的己方組織。`,
        { source_name: card_name, towns: targets, context: base_context },
      );
      return { pending_choice: true, ...result };
    }
    if (effect_type === "interactive_dissolve_and_build") {
      result = this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "target",
        `${card_name}：先選擇 1 個要瓦解的敵方組織，成功後可在同地建立組織。`,
        { source_name: card_name, targets: targets, context: base_context },
      );
      return { pending_choice: true, ...result };
    }
    if (effect_type === "force_discard_near") {
      const count = integer((payload ?? {}).count ?? 0);
      const random_pick = present((payload ?? {}).random ?? null);
      const discard_text = present(random_pick) ? `隨機棄 ${count} 張手牌` : "選 1 張手牌棄掉";
      result = this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "target",
        `${card_name}：選擇 1 位己方組織 1 格內的玩家，令其${discard_text}。`,
        { source_name: card_name, targets: targets, context: base_context },
      );
      return { pending_choice: true, ...result };
    }
    return null;
  }

  _resolve_support_interaction_result(this: Game, player: Player, result: any, choice: Data) {
    let town: string,
      next_context,
      max_steps,
      payload,
      target_players,
      target_region,
      selected,
      target_player_id: string,
      target_player,
      current_targets,
      total_count,
      accumulated_picks,
      remaining_count,
      next_targets,
      still_valid_picks: Data[],
      stale_towns,
      dissolve_result,
      count,
      discarded_names;
    const context = { ...((choice ?? {}).context ?? {}) };
    const effect_type = context.effect_type ?? null;
    const card_name = context.card_name || "奧援卡";

    if (["interactive_build_anywhere_inner", "interactive_build_near_inner"].includes(effect_type)) {
      town = result.town ?? null;
      const valid_towns = new Set(
        listOf(
          this._interactive_support_build_towns(player, effect_type === "interactive_build_near_inner"),
        ).map((entry) => entry.town ?? null),
      );
      if (!present(town) || !contains(valid_towns, town)) {
        return { error: "Invalid build town" };
      }
      this._place_organization(player, town);
      this._record_action_build(player, town);
      this.log(`${player.name} resolved ${card_name} and built in ${town}`);
      choice.is_final_confirmation = true;
      return { success: true, town };
    }
    if (effect_type === "interactive_dissolve_self_and_enemy" && (choice.step ?? null) === "sacrifice_town") {
      const sacrifice_town = result.town ?? null;
      const include_shared_source = present(context.include_shared_source ?? false);
      const sacrifice_owner =
        present(sacrifice_town) && present(include_shared_source)
          ? this._shared_origin_owner(player, sacrifice_town)
          : contains(player.organizations, sacrifice_town)
            ? player
            : null;
      if (!present(sacrifice_town) || sacrifice_owner == null) {
        return { error: "Invalid own organization to sacrifice" };
      }
      if (sacrifice_town === (sacrifice_owner?.base ?? null)) {
        return { error: "Base organization cannot be sacrificed" };
      }
      const targets = this._interactive_support_dissolve_targets_near_town(
        player,
        sacrifice_town,
        integer((context.effect_payload ?? {}).range ?? 1),
        this._target_players_for_interaction(player, context.target_player_id ?? null),
        (context.effect_payload ?? {}).target_region ?? null,
        [sacrifice_owner?.id ?? null, sacrifice_town],
      );
      if (!present(targets)) {
        return { error: "No enemy organization within range of sacrificed organization" };
      }
      if (card_name === "派遣間諜" && sacrifice_owner !== player) {
        this._set_pending_option_choice(
          sacrifice_owner,
          "shared_spy_origin_consent",
          ["不同意", "同意"],
          `${player.name} 想以你在 ${sacrifice_town} 的組織發動派遣間諜，是否同意？`,
          {
            source_name: card_name,
            context: {
              actor_player_id: player.id,
              owner_player_id: sacrifice_owner.id,
              sacrifice_town,
              flow_context: context,
            },
          },
        );
        return { success: true, pending_choice: true, awaiting_consent: true };
      }
      next_context = { ...context };
      next_context.sacrifice_town = sacrifice_town;
      next_context.sacrifice_owner_player_id = sacrifice_owner?.id ?? null;
      max_steps = integer((context.effect_payload ?? {}).range ?? 1);
      this._set_pending_support_flow_choice(
        player,
        "support_interaction",
        "target",
        `${card_name}：選擇 ${sacrifice_town} ${max_steps} 格內的 1 個敵方組織瓦解。`,
        {
          source_name: card_name,
          targets: targets,
          context: next_context,
          ...this._dissolve_cancel_kwargs(next_context),
        },
      );
      return { success: true, pending_choice: true, town: sacrifice_town };
    }
    if (
      [
        "interactive_dissolve_many_near",
        "interactive_dissolve_self_and_enemy",
        "interactive_dissolve_and_build",
      ].includes(effect_type)
    ) {
      const raw_payload = context.effect_payload ?? null;
      payload = isRecord(raw_payload) ? { ...raw_payload } : {};
      max_steps = integer(payload.range ?? 1);
      target_players = this._target_players_for_interaction(player, context.target_player_id ?? null);
      target_region = payload.target_region ?? null;
      selected = result.selected ?? {};
      target_player_id = selected.player_id ?? null;
      town = selected.town ?? null;
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target_player == null || !present(town)) {
        return { error: "Invalid dissolve target" };
      }
      let sacrifice;
      if (effect_type === "interactive_dissolve_self_and_enemy") {
        if (!present(context.sacrifice_town)) {
          return { error: "Missing sacrificed organization" };
        }
        sacrifice = this._confirmed_sacrifice(player, context);
        if (!sacrifice) {
          return { error: "Sacrificed organization is no longer valid" };
        }
        if (!sacrifice.targets.some((entry) => entry.player_id === target_player_id && entry.town === town)) {
          return { error: "Target organization is not within range of sacrificed organization" };
        }
      } else {
        current_targets = this._interactive_support_dissolve_targets(
          player,
          false,
          max_steps,
          target_players,
          target_region,
          present(context.include_shared_source ?? false),
        );
        const target_still_legal = listOf(current_targets).some(
          (entry) => (entry.player_id ?? null) === target_player_id && (entry.town ?? null) === town,
        );
        if (!present(target_still_legal)) {
          return { error: "Target organization is no longer within range" };
        }
        if (
          effect_type === "interactive_dissolve_and_build" &&
          !this._can_replace_dissolved_org_with_own(player, target_player, town)
        ) {
          return { error: "Target cannot be replaced with an organization" };
        }
      }
      total_count = effect_type === "interactive_dissolve_many_near" ? integer(payload.count ?? 1) : 1;
      if (effect_type === "interactive_dissolve_many_near" && total_count > 1) {
        accumulated_picks = listOf(context.accumulated_dissolve_picks ?? []);
        accumulated_picks = [...accumulated_picks, ...[{ target_player_id, town }]];
        remaining_count = total_count - size(accumulated_picks);
        if (remaining_count > 0) {
          next_targets = listOf(
            this._interactive_support_dissolve_targets(
              player,
              false,
              max_steps,
              target_players,
              target_region,
              present(context.include_shared_source ?? false),
              this._reserved_shield_discards_for_picks(accumulated_picks),
              this._target_keys_for_picks(accumulated_picks, player),
            ),
          );
          if (present(next_targets)) {
            next_context = { ...context, accumulated_dissolve_picks: accumulated_picks, remaining_count };
            this._set_pending_support_flow_choice(
              player,
              "support_interaction",
              "target",
              `${card_name}：已選 ${size(accumulated_picks)}/${total_count}，還可再選 ${remaining_count} 個鄰近敵方組織。`,
              {
                source_name: card_name,
                targets: next_targets,
                remaining_count: remaining_count,
                selected_count: size(accumulated_picks),
                total_count: total_count,
                context: next_context,
                ...this._dissolve_cancel_kwargs(next_context),
              },
            );
            this.log(
              `${player.name} selected one ${card_name} target (${size(accumulated_picks)}/${total_count}); not yet dissolved`,
            );
            return {
              success: true,
              pending_choice: true,
              selected_count: size(accumulated_picks),
              total_count,
              remaining_count,
            };
          }
          this.log(
            `${player.name} has ${remaining_count} ${card_name} dissolve(s) remaining but no further legal target; confirming ${size(accumulated_picks)} now`,
          );
        }
        still_valid_picks = this._still_valid_accumulated_dissolve_picks(player, context, accumulated_picks);
        if (size(still_valid_picks) < size(accumulated_picks)) {
          stale_towns = listOf(accumulated_picks)
            .filter((pick) => !contains(still_valid_picks, pick))
            .map((pick) => pick.town);
          remaining_count = total_count - size(still_valid_picks);
          next_targets = listOf(
            this._interactive_support_dissolve_targets(
              player,
              false,
              max_steps,
              target_players,
              target_region,
              present(context.include_shared_source ?? false),
              this._reserved_shield_discards_for_picks(still_valid_picks),
              this._target_keys_for_picks(still_valid_picks, player),
            ),
          );
          if (remaining_count > 0 && present(next_targets)) {
            next_context = { ...context, accumulated_dissolve_picks: still_valid_picks, remaining_count };
            this._set_pending_support_flow_choice(
              player,
              "support_interaction",
              "target",
              `${card_name}：${stale_towns.join("、")} 已不再是合法目標，請重新選擇 ${remaining_count} 個鄰近敵方組織。`,
              {
                source_name: card_name,
                targets: next_targets,
                remaining_count: remaining_count,
                selected_count: size(still_valid_picks),
                total_count: total_count,
                context: next_context,
                ...this._dissolve_cancel_kwargs(next_context),
              },
            );
            this.log(
              `${player.name}'s ${card_name} pick(s) at ${stale_towns.join("、")} became illegal before final confirmation; re-opened for ${remaining_count} more`,
            );
            return {
              success: true,
              pending_choice: true,
              retryable: true,
              selected_count: size(still_valid_picks),
              total_count,
              remaining_count,
              stale_towns,
            };
          }
          accumulated_picks = still_valid_picks;
          this.log(
            `${player.name}'s ${card_name} pick(s) at ${stale_towns.join("、")} became illegal with no legal replacement; resolving the remaining ${size(accumulated_picks)} valid target(s)`,
          );
        }
        return this._apply_accumulated_dissolve_picks(player, choice, accumulated_picks);
      }
      dissolve_result = this.dissolve_organization(player, target_player, town, "support_card", true);
      if (present(dissolve_result.error ?? null)) {
        return dissolve_result;
      }
      choice.is_final_confirmation = true;
      if (sacrifice) {
        const { owner: sacrifice_owner, town: sacrifice_town } = sacrifice;
        sacrifice_owner.organizations[sacrifice_town] -= 1;
        if (sacrifice_owner.organizations[sacrifice_town] <= 0) {
          delete sacrifice_owner.organizations[sacrifice_town];
        }
        const shared_text = sacrifice_owner !== player ? `（實體屬於${sacrifice_owner.name}）` : "";
        this.log(
          `${player.name} dissolved 1 own organization at ${sacrifice_town}${shared_text} for ${card_name}`,
        );
      }
      if (effect_type === "interactive_dissolve_and_build") {
        if (!this._can_player_build_in_town(player, town)) {
          if (
            present(dissolve_result.red_base_hit ?? null) &&
            !present(dissolve_result.red_base_destroyed ?? null)
          ) {
            this.log(
              `${player.name} resolved ${card_name}: ${town}紅軍根據地僅完成第 1 次瓦解命中，組織尚未移除，故不建立`,
            );
            return {
              success: true,
              town,
              target_player_id,
              red_base_hit: true,
              red_base_destroyed: false,
              built: false,
            };
          }
          return { error: "Target could not be replaced after dissolve" };
        }
        this._place_organization(player, town);
        this._record_action_build(player, town);
        this.log(`${player.name} resolved ${card_name} and built in ${town} after dissolve`);
        return {
          success: true,
          town,
          target_player_id,
          red_base_hit: present(dissolve_result.red_base_hit ?? null),
          red_base_destroyed: present(dissolve_result.red_base_destroyed ?? null),
          built: true,
        };
      }
      return { success: true, town, target_player_id };
    }
    if (effect_type === "force_discard_near") {
      selected = result.selected ?? {};
      target_player_id = selected.player_id || (selected.id ?? null);
      target_player = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target_player == null) {
        return { error: "Invalid discard target" };
      }
      if (!present(target_player?.hand ?? null)) {
        return { error: "Target player has no hand cards" };
      }
      payload = context.effect_payload ?? {};
      if (
        !present(
          this._player_has_org_within_steps_of_player(
            player,
            target_player,
            integer(payload.range ?? 1),
            payload.target_region ?? null,
            present(context.include_shared_source ?? false),
          ),
        )
      ) {
        return { error: "Target player is not within range" };
      }
      choice.is_final_confirmation = true;
      count = integer(payload.count ?? 0);
      const random_pick = present(payload.random ?? null);
      if (present(random_pick)) {
        discarded_names = [];
        for (const _ of range(Math.min(count, size(target_player.hand)))) {
          const idx = this.random.randrange(size(target_player.hand));
          const discarded = target_player.hand.splice(idx, 1)[0];
          discarded_names.push(discarded?.name ?? String(discarded));
          target_player.deck.discard([discarded]);
        }
        this.log(
          `${player.name} resolved ${card_name} targeting ${target_player.name} and discarded ${size(discarded_names)} random card(s)`,
        );
        return {
          success: true,
          target_player_id,
          target_player_name: target_player?.name ?? String(target_player_id),
          discarded_cards: discarded_names,
        };
      }
      this.pending_choice = {
        type: "card_choice",
        choice_key: "tianfang_support_target_discard",
        player_id: target_player.id,
        cards: listOf(target_player.hand),
        prompt: `${card_name}：請選擇 1 張手牌棄掉。`,
        source_name: card_name,
        context: {
          initiator_player_id: player.id,
          initiator_player_name: player?.name ?? String(player?.id ?? ""),
          target_player_id: target_player.id,
          target_player_name: target_player?.name ?? String(target_player_id),
          ...context,
        },
      };
      return {
        success: true,
        pending_choice: true,
        target_player_id,
        target_player_name: target_player?.name ?? String(target_player_id),
      };
    }
    return { error: "Unsupported support interaction result" };
  }

  _resolve_red_support_target_choice(this: Game, player: Player, card: Card) {
    const current_faction = lookup(this.faction_by_id, player.faction_id, {});
    const current_camp = current_faction.camp ?? null;
    if (current_camp !== "red_army") {
      return null;
    }
    const targets = listOf(this.players)
      .filter(
        (other) =>
          other !== player && (lookup(this.faction_by_id, other.faction_id, {}).camp ?? null) !== "red_army",
      )
      .map((other) => ({ id: other?.id ?? null, label: other?.name ?? String(other?.id ?? "") }));
    if (!present(targets)) {
      return null;
    }
    this._set_pending_target_choice(
      player,
      "red_support_target_player",
      targets,
      "紅軍奧援：請選擇要將本牌放入哪位反共玩家的棄牌堆。",
      { source_name: "紅軍奧援", context: { card_name: "紅軍奧援", card } },
    );
    return { pending_choice: true, card_moved_out_of_play: true };
  }

  _reaction_card_cancel_predicate(this: Game, reaction_card_name: any, canceled_cost: any): boolean {
    return ["爆料黑幕", "產業滲透", "情報網"].includes(reaction_card_name);
  }

  _reaction_prompt_candidates(this: Game, acting_player: Player, played_card: Card, include_support = false) {
    let cards, hand_index, hand_card;
    if (!present(include_support) && (played_card?.card_type ?? null) === "support") {
      return [];
    }
    const cost = this._card_purchase_cost(played_card) ?? {};
    const candidates: any[] = [];
    for (const player of this.players) {
      if (player === acting_player) {
        continue;
      }
      cards = [];
      for ([hand_index, hand_card] of indexed(player?.hand ?? [])) {
        const name = hand_card?.name ?? String(hand_card);
        if (!["爆料黑幕", "產業滲透", "情報網"].includes(name)) {
          continue;
        }
        if (!present(this._reaction_card_cancel_predicate(name, cost))) {
          continue;
        }
        cards.push({ name, card_index: hand_index });
      }
      if (present(cards)) {
        candidates.push({ player, cards });
      }
    }
    return candidates;
  }

  _commit_support_card_play(
    this: Game,
    player: Player,
    played_card: Card,
    card_name: string,
    action_context: Data,
  ) {
    let pending_destination, pending_context;
    const support_resolution = this._execute_support_card(player, played_card);
    action_context.support_resolution = support_resolution;
    if (support_resolution && present(support_resolution.card_moved_out_of_play ?? null)) {
      action_context.removed_current_card = true;
    }
    if (support_resolution && present(support_resolution.pending_choice ?? null)) {
      pending_destination =
        present(support_resolution.queued_map_choice ?? null) && present(this._queued_card_build_choices)
          ? this._queued_card_build_choices.at(-1)
          : this.pending_choice;
      pending_context = pending_destination ? (pending_destination.context ??= {}) : {};
      pending_context.post_play_faction_triggers = {
        player_id: player.id,
        cost_has_money: present(action_context.cost_has_money ?? null),
        cost_has_propaganda: present(action_context.cost_has_propaganda ?? null),
        played_card,
        used_faction_ability_names: listOf(action_context.used_faction_ability_names ?? []),
      };
      const pending_effect_type = pending_context.effect_type ?? null;
      if (
        pending_destination != null &&
        (action_context.hand_index ?? null) != null &&
        contains(DISSOLVE_INTERACTIVE_EFFECT_TYPES, pending_effect_type)
      ) {
        pending_context._dissolve_cancel_snapshot = action_context._dissolve_cancel_snapshot || {
          card: played_card,
          hand_index: action_context.hand_index ?? null,
          contributed_money_cost: present(action_context.cost_has_money ?? null),
          contributed_propaganda_cost: present(action_context.cost_has_propaganda ?? null),
          contributed_nonstarter_name: card_name,
          borrowed_owner_id: action_context.borrowed_owner_id ?? null,
          borrowed_purchase_area_index: action_context.borrowed_purchase_area_index ?? null,
          event_progress: action_context.prior_event_progress ?? null,
          event_notification: action_context.prior_event_notification ?? null,
          event_progress_after: this._event_progress_snapshot(),
        };
        Object.assign(pending_destination, this._dissolve_cancel_kwargs(pending_context));
      }
      if (!present(action_context.removed_current_card ?? null)) {
        if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
          player.deck.discard([played_card]);
        }
      }
      this.log(`${player.name} played ${card_name}`);
      return { success: true, pending_choice: true, ...support_resolution };
    }
    return null;
  }

  _commit_red_support_card_play(this: Game, player: Player, played_card: Card, card_name: string) {
    this._draw_player_cards(player, 1, undefined, "紅軍奧援");
    const support_resolution = this._resolve_red_support_target_choice(player, played_card);
    if (support_resolution && present(support_resolution.pending_choice ?? null)) {
      this.log(`${player.name} played ${card_name}`);
      return { success: true, ...support_resolution };
    }
    const current_camp = lookup(this.faction_by_id, player.faction_id, {}).camp ?? null;
    const red = this._red_player();
    if (current_camp !== "red_army" && red != null && red !== player) {
      red.deck.discard([played_card]);
      this.log(`${player.name} played ${card_name}; card returned to ${red.name}'s discard pile`);
      return { success: true, card_returned_to: red.name };
    }
    player.deck.discard([played_card]);
    this.log(`${player.name} played ${card_name}`);
    return { success: true };
  }

  _resume_reaction_pending_action(
    this: Game,
    choice: Data,
    reaction_context: any = null,
    skip_reaction_resolution = false,
  ) {
    let red, support_response, spy_result;
    const player = choice.acting_player ?? null;
    const played_card = choice.played_card ?? null;
    const card_name = choice.played_card_name ?? null;
    const effective_type = choice.effective_type ?? null;
    const action_context = { ...(choice.action_context ?? {}) };
    const red_army_action_name = action_context.red_army_action_name ?? null;
    if (present(red_army_action_name)) {
      const red_kwargs = action_context.red_army_action_kwargs ?? {};
      if (reaction_context != null) {
        if (!present(skip_reaction_resolution)) {
          this._resolve_reaction_context(reaction_context);
        }
        this._mark_red_army_action_used(red_army_action_name, red_kwargs.target_player_id ?? null);
        this.log(`${player.name}'s ${red_army_action_name} was canceled by reaction`);
        return { success: true, canceled: true };
      }
      const result = this._activated_faction_action(player, red_army_action_name, {
        ...red_kwargs,
        _skip_reaction_prompt: true,
      });
      // A counter can spend the last card needed for 盟旗學校. Keep the declaration and reactions committed.
      if (red_army_action_name === "國安部" && result.reason === "no_dissolve_target") {
        this._mark_red_army_action_used(red_army_action_name, red_kwargs.target_player_id ?? null);
        this.log(`${player.name} 的國安部在反應結算後已無合法目標，略過瓦解`);
        return { success: true, skipped: true };
      }
      return result;
    }
    if (present(action_context.is_red_support_card ?? null)) {
      if (reaction_context != null) {
        if (!present(skip_reaction_resolution)) {
          this._resolve_reaction_context(reaction_context);
        }
        const current_camp = lookup(this.faction_by_id, player.faction_id, {}).camp ?? null;
        red = this._red_player();
        if (current_camp !== "red_army" && red != null && red !== player) {
          red.deck.discard([played_card]);
          this.log(
            `${player.name}'s ${card_name} was canceled by reaction; card returned to ${red.name}'s discard pile`,
          );
        } else {
          player.deck.discard([played_card]);
          this.log(`${player.name}'s ${card_name} was canceled by reaction`);
        }
        return { success: true, canceled: true };
      }
      return this._commit_red_support_card_play(player, played_card, card_name);
    }
    action_context.current_card = played_card;
    action_context.card_name = card_name;

    if (reaction_context != null) {
      action_context.reaction_context = reaction_context;
      action_context.card_canceled = true;
    }
    if (effective_type === "support") {
      if (present(action_context.card_canceled ?? null)) {
        if (!present(skip_reaction_resolution)) {
          this._resolve_reaction_context(reaction_context);
        }
        if (!present(action_context.removed_current_card ?? null)) {
          if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
            player.deck.discard([played_card]);
          }
        }
        this.log(`${player.name}'s ${card_name} was canceled by reaction`);
        return { success: true, canceled: true };
      }
      support_response = this._commit_support_card_play(player, played_card, card_name, action_context);
      if (support_response != null) {
        return support_response;
      }
    }
    if (effective_type !== "support") {
      if (["派遣間諜", "內應間諜"].includes(card_name)) {
        if (!present(action_context.card_canceled ?? null)) {
          spy_result = this._start_card_dissolve_interaction(
            player,
            card_name,
            card_name === "派遣間諜",
            this._event_card_range_context(player, played_card).range_limit,
            action_context.target_player_id ?? null,
            this._event_card_range_context(player, played_card).target_region,
            {
              ...(present(action_context.era_followup_discard_choice ?? null)
                ? { era_followup_discard_choice: action_context.era_followup_discard_choice ?? null }
                : {}),
              _dissolve_cancel_snapshot: action_context._dissolve_cancel_snapshot ?? null,
              post_play_faction_triggers: {
                player_id: player.id,
                cost_has_money: present(action_context.cost_has_money ?? null),
                cost_has_propaganda: present(action_context.cost_has_propaganda ?? null),
                played_card,
                used_faction_ability_names: listOf(action_context.used_faction_ability_names ?? []),
              },
            },
          );
          if (spy_result && present(spy_result.pending_choice ?? null)) {
            if (!present(action_context.removed_current_card ?? null)) {
              if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
                player.deck.discard([played_card]);
              }
            }
            this.log(`${player.name} played ${card_name}`);
            return { success: true, ...spy_result };
          }
          return { error: "No target organization within range" };
        }
      } else if (contains(this.action_engine?.cards ?? {}, card_name)) {
        if (!present(action_context.card_canceled ?? null)) {
          const action_result = this.action_engine.execute(card_name, player, this, action_context, false);
          if (isRecord(action_result) && present(action_result.pending_choice ?? null)) {
            this._apply_era_play_card_effects(player, played_card);
            this._apply_card_play_faction_abilities(
              player,
              present(action_context.cost_has_money ?? null),
              present(action_context.cost_has_propaganda ?? null),
              played_card,
              action_context.used_faction_ability_names ?? null,
            );
            if (!present(action_context.removed_current_card ?? null)) {
              if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
                player.deck.discard([played_card]);
              }
            }
            this.log(`${player.name} played ${card_name}`);
            return { success: true, pending_choice: true };
          }
        }
      }
    }
    if (present(action_context.card_canceled ?? null)) {
      if (!present(skip_reaction_resolution)) {
        this._resolve_reaction_context(reaction_context);
      }
      if (!present(action_context.removed_current_card ?? null)) {
        if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
          player.deck.discard([played_card]);
        }
      }
      this.log(`${player.name}'s ${card_name} was canceled by reaction`);
      return { success: true, canceled: true };
    }
    if (!present(skip_reaction_resolution)) {
      this._resolve_reaction_context(reaction_context);
    }
    if (this.pending_choice != null && card_name === "情報網") {
      (this.pending_choice.context ??= {}).post_play_faction_triggers = {
        player_id: player.id,
        cost_has_money: present(action_context.cost_has_money ?? null),
        cost_has_propaganda: present(action_context.cost_has_propaganda ?? null),
        played_card,
        used_faction_ability_names: listOf(action_context.used_faction_ability_names ?? []),
      };
    } else {
      if (present(action_context.cost_has_money ?? null)) {
        this._note_money_cost_card_played();
      }
      if (present(action_context.cost_has_propaganda ?? null)) {
        this._note_propaganda_cost_card_played();
      }
      const trigger_cost_has_money = action_context.cost_has_money ?? null;
      const trigger_cost_has_propaganda = action_context.cost_has_propaganda ?? null;
      this._apply_card_play_faction_abilities(
        player,
        present(trigger_cost_has_money),
        present(trigger_cost_has_propaganda),
        played_card,
        action_context.used_faction_ability_names ?? null,
      );
    }
    if (this.pending_choice != null) {
      if (!present(action_context.removed_current_card ?? null)) {
        if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
          player.deck.discard([played_card]);
        }
      }
      this.log(`${player.name} played ${card_name}`);
      return { success: true, pending_choice: true };
    }
    if (!present(action_context.removed_current_card ?? null)) {
      if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
        player.deck.discard([played_card]);
      }
    }
    this.log(`${player.name} played ${card_name}`);
    return { success: true };
  }

  _set_pending_reaction_choice(
    this: Game,
    reacting_player: Player,
    acting_player: Player,
    played_card: Card,
    card_name: string,
    candidates: any,
    effective_type: any,
    action_context: Data,
    support_resolution: any = null,
    remaining_candidates: any = null,
    resolution_stack: any = null,
    closed_reactor_ids: any = null,
  ): Data {
    if (resolution_stack == null) {
      resolution_stack = [
        {
          kind: "original",
          choice: {
            acting_player,
            played_card,
            played_card_name: card_name,
            effective_type,
            action_context: { ...(action_context ?? {}) },
            support_resolution,
          },
        },
      ];
    }
    this.pending_choice = {
      type: "reaction_choice",
      choice_key: "cancel_other_player_action",
      player_id: reacting_player.id,
      player_name: reacting_player.name,
      acting_player,
      acting_player_id: acting_player.id,
      acting_player_name: acting_player.name,
      played_card,
      played_card_name: card_name,
      effective_type,
      action_context: { ...(action_context ?? {}) },
      support_resolution,
      cards: listOf(candidates),
      remaining_candidates: listOf(remaining_candidates ?? []),
      resolution_stack,
      closed_reactor_ids: listOf(closed_reactor_ids ?? []).sort(),
      prompt: `${acting_player.name} 打出 ${card_name}。是否要取消對方的行動？`,
      source_name: "取消反應",
    };
    this.log(
      `${acting_player.name} played ${card_name}; waiting up to 10 seconds for ${reacting_player.name} to choose cancel reaction`,
    );
    return { pending_choice: true };
  }

  _resolve_reaction_choice(this: Game, player: Player, choice: Data, index: any) {
    let remaining, result: Data;
    const cards = choice.cards ?? [];
    if (index == null) {
      return { error: "Invalid choice index" };
    }
    const resolution_stack = listOf(choice.resolution_stack ?? []);
    if (index === 0) {
      remaining = listOf(choice.remaining_candidates ?? []);
      if (present(remaining)) {
        const next_candidate = remaining[0];
        this.pending_choice = null;
        result = this._set_pending_reaction_choice(
          next_candidate.player,
          choice.acting_player ?? null,
          choice.played_card ?? null,
          choice.played_card_name ?? null,
          next_candidate.cards,
          choice.effective_type ?? null,
          choice.action_context ?? null,
          choice.support_resolution ?? null,
          remaining.slice(1),
          resolution_stack,
          choice.closed_reactor_ids ?? null,
        );
        result.success = true;
        result.skipped_reaction = true;
        result.next_reactor_id = next_candidate.player.id;
        return result;
      }
      this.pending_choice = null;
      result = this._finalize_reaction_stack(resolution_stack);
      result.skipped_reaction = true;
      return result;
    }
    const card_choice_index = index - 1;
    if (card_choice_index < 0 || card_choice_index >= size(cards)) {
      return { error: "Invalid choice index" };
    }
    const selected = cards[card_choice_index];
    const reaction_context = this._build_reaction_context(
      choice.acting_player ?? null,
      choice.played_card ?? null,
      choice.played_card_name ?? null,
      "action",
      { player_id: player.id, card_index: selected.card_index ?? null },
    );
    if (reaction_context == null) {
      return { error: "Invalid reaction card" };
    }
    resolution_stack.push({ kind: "reaction", reaction_context });
    this.pending_choice = null;
    const reaction_card = reaction_context.reaction_card;
    const reaction_card_name = reaction_context.reaction_card_name;
    const closed_reactor_ids = new Set(listOf(choice.closed_reactor_ids ?? []));
    for (const item of listOf(choice.remaining_candidates ?? []).map(
      (candidate) => (candidate.player ?? null)?.id ?? null,
    )) {
      closed_reactor_ids.add(item);
    }
    closed_reactor_ids.delete(null);
    const counter_candidates = listOf(this._reaction_prompt_candidates(player, reaction_card)).filter(
      (candidate) => !contains(closed_reactor_ids, (candidate.player ?? null)?.id ?? null),
    );
    if (present(counter_candidates)) {
      const first = counter_candidates[0];
      result = this._set_pending_reaction_choice(
        first.player,
        player,
        reaction_card,
        reaction_card_name,
        first.cards,
        reaction_card?.card_type ?? null,
        {},
        null,
        counter_candidates.slice(1),
        resolution_stack,
        closed_reactor_ids,
      );
      result.success = true;
      result.opened_counter_layer = true;
    } else {
      result = this._finalize_reaction_stack(resolution_stack);
    }
    result.reaction_card = reaction_card_name;
    result.canceled_card = reaction_context.canceled_card_name ?? null;
    return result;
  }

  _apply_reaction_cancel_flags(this: Game, reaction_context: any): void {
    const cost = reaction_context.canceled_card_cost ?? {};
    const name = reaction_context.reaction_card_name ?? null;
    if (name === "爆料黑幕") {
      this.turn_log.canceled_propaganda_card = integer(cost.propaganda ?? 0) > 0;
    } else if (name === "產業滲透") {
      this.turn_log.canceled_money_cost_card = integer(cost.money ?? 0) > 0;
    }
  }

  _discard_consumed_reaction_card(this: Game, reaction_context: any): void {
    const card = reaction_context.reaction_card ?? null;
    const reactor = reaction_context.reacting_player ?? null;
    if (card == null || reactor == null) {
      return;
    }
    if (!present(this._return_borrowed_card_to_owner_topdeck(card))) {
      if (!contains(reactor.deck.discard_pile, card)) {
        reactor.deck.discard([card]);
      }
    }
    this.log(
      `${reactor.name}'s ${reaction_context.reaction_card_name ?? null} was itself canceled by a counter-reaction`,
    );
  }

  _finalize_reaction_stack(this: Game, resolution_stack: any) {
    let ctx;
    const stack = listOf(resolution_stack ?? []);
    if (!present(stack)) {
      return { success: true };
    }
    const n = size(stack) - 1;
    const original_resolves = n % 2 === 0;
    for (const k of range(n, 0, -1)) {
      if (!present(original_resolves) && k === 1) {
        continue;
      }
      ctx = stack[k].reaction_context ?? null;
      if (ctx == null) {
        continue;
      }
      if ((n - k) % 2 === 0) {
        this._apply_reaction_cancel_flags(ctx);
        this._resolve_reaction_context(ctx);
      } else {
        this._discard_consumed_reaction_card(ctx);
      }
    }
    const orig_choice = stack[0].choice ?? {};
    if (present(original_resolves)) {
      return this._resume_reaction_pending_action(orig_choice, null);
    }
    const direct_canceller = stack[1].reaction_context ?? null;
    this._apply_reaction_cancel_flags(direct_canceller);
    return this._resume_reaction_pending_action(orig_choice, direct_canceller, false);
  }

  _build_reaction_context(
    this: Game,
    player: Player,
    played_card: Card,
    card_name: string,
    mode: string,
    reaction: any,
  ) {
    if (mode !== "action" || !present(reaction)) {
      return null;
    }
    const reaction_player_id = reaction.player_id ?? null;
    const reaction_card_index = reaction.card_index ?? null;
    const reaction_player = listOf(this.players).find((p) => (p?.id ?? null) === reaction_player_id) ?? null;
    if (reaction_player == null || reaction_player === player || reaction_card_index == null) {
      return null;
    }
    if (reaction_card_index < 0 || reaction_card_index >= size(reaction_player.hand)) {
      return null;
    }
    const reaction_card = reaction_player.hand[reaction_card_index];
    const reaction_card_name = reaction_card?.name ?? String(reaction_card);
    if (!["爆料黑幕", "產業滲透", "情報網"].includes(reaction_card_name)) {
      return null;
    }
    const cost = this._card_purchase_cost(played_card) ?? {};
    if (!present(this._reaction_card_cancel_predicate(reaction_card_name, cost))) {
      return null;
    }
    const reaction_played = reaction_player.hand.splice(reaction_card_index, 1)[0];
    const reaction_context: Data = {
      reacting_player: reaction_player,
      reaction_card: reaction_played,
      reaction_card_name,
      canceled_card: played_card,
      canceled_card_name: card_name,
      canceled_card_cost: cost,
    };
    const reaction_played_cost = this._card_purchase_cost(reaction_played) ?? {};
    if (integer(reaction_played_cost.money ?? 0) > 0) {
      this._track_event_progress("play_card_with_money", undefined, undefined, reaction_player);
    }
    if (integer(reaction_played_cost.propaganda ?? 0) > 0) {
      this._track_event_progress("play_card_with_propaganda", undefined, undefined, reaction_player);
    }
    this.turn_log.canceled_card = true;
    const has_propaganda_cost = integer(cost.propaganda ?? 0) > 0;
    const has_money_cost = integer(cost.money ?? 0) > 0;
    if (reaction_card_name === "爆料黑幕") {
      this.turn_log.canceled_propaganda_card = has_propaganda_cost;
    } else if (reaction_card_name === "產業滲透") {
      this.turn_log.canceled_money_cost_card = has_money_cost;
    }
    this.log(`${reaction_player.name} reacted with ${reaction_card_name} to cancel ${card_name}`);
    return reaction_context;
  }

  _red_army_action_reaction_prompt(this: Game, player: Player, action_name: string, kwargs: any) {
    const virtual_card = new Card(action_name, "command", {});
    const reaction_candidates = this._reaction_prompt_candidates(player, virtual_card);
    if (!present(reaction_candidates)) {
      return null;
    }
    const first_candidate = reaction_candidates[0];
    return this._set_pending_reaction_choice(
      first_candidate.player,
      player,
      virtual_card,
      action_name,
      first_candidate.cards,
      "action",
      { red_army_action_name: action_name, red_army_action_kwargs: { ...(kwargs ?? {}) } },
      undefined,
      reaction_candidates.slice(1),
    );
  }

  _resolve_reaction_context(this: Game, reaction_context: any): void {
    if (reaction_context == null) {
      return;
    }
    const reaction_player = reaction_context.reacting_player;
    const reaction_card_name = reaction_context.reaction_card_name || "爆料黑幕";
    if (reaction_card_name === "情報網") {
      this.effect_engine.execute({ type: "cancel_card" }, reaction_player, this, reaction_context);
    } else {
      this.action_engine.execute(reaction_card_name, reaction_player, this, reaction_context, false);
    }
    const return_borrowed = this._return_borrowed_card_to_owner_topdeck(reaction_context.reaction_card);
    if (
      !present(return_borrowed) &&
      !contains(reaction_player.deck.discard_pile, reaction_context.reaction_card)
    ) {
      reaction_player.deck.discard([reaction_context.reaction_card]);
    }
  }

  _pending_choice_holds_current_card(this: Game) {
    const choice = this.pending_choice ?? {};
    return (
      isRecord(choice) &&
      (choice.choice_key ?? null) === "optional_trash" &&
      isRecord(choice.context ?? null) &&
      (choice.context.current_card ?? null) != null
    );
  }

  _ranged_card_error(this: Game, player: Player, card: Card, target: Player | null) {
    const { range_limit: range, target_region: region } = this._event_card_range_context(player, card);
    if (["武裝者", "武裝小隊", "武裝集團"].includes(card.name)) {
      if (!target || target === player) return "武裝卡必須指定其他玩家";
      if (!this._player_has_org_within_steps_of_player(player, target, range, region)) {
        return "Target player has no organization within range";
      }
      return target.hand.length ? null : "Target player has no hand cards";
    }
    const opponents = target ? [target] : this._target_players_for_interaction(player);
    const options = card.name === "派遣間諜"
      ? this._interactive_support_sacrifice_towns(
          player, range, this._sacrifice_opponents(player, opponents, 1), region, true,
        )
      : this._interactive_support_dissolve_targets(player, false, range, opponents, region, true, 1);
    return present(options) ? null : "No target organization within range";
  }

  play_card(
    this: Game,
    index: any,
    mode: string | null = null,
    target_player_id: string | null = null,
    target_player_ids: string[] | null = null,
    reaction: any = null,
  ): Data {
    let action_legality,
      target,
      other_player_ids: string[],
      selected_ids,
      range_context,
      key,
      value,
      purchase_cost,
      reaction_candidates,
      first_candidate,
      support_response,
      spy_result,
      response;
    if (mode !== "resource" && mode !== "action") {
      return { error: "Card play mode must be resource or action" };
    }
    const player = this.current_player();
    if (index < 0 || index >= size(player.hand)) {
      return { error: "Invalid index" };
    }
    const pending_card = player.hand[index];
    const pending_card_name = pending_card?.name ?? String(pending_card);
    const queueing_map_card =
      this.pending_choice != null &&
      (this.pending_choice.player_id ?? null) === player.id &&
      present(this._choice_is_card_map_interaction(this.pending_choice)) &&
      present(this._card_can_queue_map_action(player, pending_card)) &&
      mode === "action";
    if (this.pending_choice != null && !present(queueing_map_card)) {
      return { error: "Please resolve the pending choice first" };
    }
    const is_red_support_prep_action =
      this.turn_phase === TurnPhase.EVENT &&
      mode === "action" &&
      pending_card_name === "紅軍奧援" &&
      (player?.faction_id ?? null) === "red_army";
    if (this.turn_phase !== TurnPhase.ACTION && !present(is_red_support_prep_action)) {
      return { error: "Not in ACTION phase" };
    }
    if (mode === "action" && present(this._card_is_banned_for_player(player, pending_card))) {
      return { error: "非暴力：不能打出武裝類卡牌" };
    }
    if (mode === "action") {
      action_legality = this._card_action_legality(player, pending_card);
      if (!present(action_legality.playable ?? true)) {
        const no_legal_target = present(action_legality.no_legal_target ?? null);
        return {
          error: present(no_legal_target)
            ? "No legal target for interactive support card"
            : action_legality.reason || "目前無法使用這張卡牌。",
          ...(present(action_legality.no_legal_build_town ?? null) ? { no_legal_build_town: true } : {}),
          ...(present(no_legal_target) ? { no_legal_target: true } : {}),
          card_name: pending_card_name,
        };
      }
    }
    if (mode === "action" && ["爆料黑幕", "產業滲透"].includes(pending_card_name)) {
      return {
        error: `${pending_card_name}的取消能力只能被動觸發：當其他玩家打出可取消的卡牌時會自動跳出反應視窗。`,
      };
    }
    if (mode === "action" && pending_card_name === "合作談判") {
      target =
        target_player_id != null
          ? (listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null)
          : null;
      if (target == null || target === player) {
        return { error: "合作談判必須指定任意一名其他玩家" };
      }
    }
    if (mode === "action" && pending_card_name === "離間") {
      other_player_ids = listOf(this.players)
        .filter((other) => other !== player)
        .map((other) => other?.id ?? null);
      selected_ids = target_player_ids;
      if (selected_ids == null && target_player_id != null) {
        selected_ids = [target_player_id];
      }
      if (selected_ids == null) {
        if (size(other_player_ids) === 1) {
          selected_ids = listOf(other_player_ids);
        } else {
          return { error: "離間必須選擇 1 至 3 位其他玩家" };
        }
      }
      if (!Array.isArray(selected_ids)) {
        return { error: "離間目標格式無效" };
      }
      selected_ids = listOf(selected_ids);
      if (!(1 <= size(selected_ids) && size(selected_ids) <= 3)) {
        return { error: "離間必須選擇 1 至 3 位其他玩家" };
      }
      if (listOf(selected_ids).some((selected_id) => !(typeof selected_id === "string"))) {
        return { error: "離間目標格式無效" };
      }
      if (size(new Set(listOf(selected_ids))) !== size(selected_ids)) {
        return { error: "離間不能重複選擇同一位玩家" };
      }
      if (listOf(selected_ids).some((selected_id) => !contains(other_player_ids, selected_id))) {
        return { error: "離間只能選擇其他有效玩家" };
      }
      target_player_ids = selected_ids;
    }
    if (mode === "action" && pending_card_name === "走漏風聲" && target_player_id != null) {
      target = listOf(this.players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
      if (target == null || target === player) {
        return { error: "走漏風聲必須指定其他玩家" };
      }
    }
    if (mode === "action" && ["武裝者", "武裝小隊", "武裝集團", "派遣間諜", "內應間諜"].includes(pending_card_name)) {
      target = this.players.find(p => p.id === target_player_id) ?? null;
      if (["派遣間諜", "內應間諜"].includes(pending_card_name) &&
          target_player_id != null && (!target || target === player)) {
        return { error: "間諜卡必須指定其他玩家" };
      }
      const error = this._ranged_card_error(player, pending_card, target);
      if (error) return { error };
    }
    if (
      present(queueing_map_card) &&
      (pending_card?.card_type ?? null) === "support" &&
      !present(this._support_card_has_legal_target(player, pending_card, 1))
    ) {
      return {
        error: "No legal target for interactive support card",
        no_legal_target: true,
        card_name: pending_card_name,
      };
    }
    if (present(queueing_map_card)) {
      this._deferred_build_choice = { ...(this.pending_choice ?? {}) };
      this.pending_choice = null;
    }
    const played_card = player.hand.splice(index, 1)[0];
    const card_name = pending_card_name;
    if (mode === "resource") {
      if ((played_card?.card_type ?? null) === "support") {
        if (card_name === "紅軍奧援") {
          this._gain_red_support_printed_resources(player, played_card);
          player.deck.discard([played_card]);
          this.log(`${player.name} 使用紅軍奧援作為資源`);
          return { success: true };
        }
        player.deck.discard([played_card]);
        this.log(`${player.name} played ${card_name} as resource (no resources from support card)`);
        return { success: true };
      }
      for ([key, value] of pairs(played_card?.resources ?? {})) {
        player.resources[key] += value;
      }
      this._apply_era_resource_card_bonus(player, played_card);
      purchase_cost = this._card_purchase_cost(played_card);
      if (integer(purchase_cost.money ?? 0) > 0) {
        this._track_event_progress("play_card_with_money", undefined, undefined, player);
      }
      if (integer(purchase_cost.propaganda ?? 0) > 0) {
        this._track_event_progress("play_card_with_propaganda", undefined, undefined, player);
      }
      if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
        player.deck.discard([played_card]);
      }
      this.log(`${player.name} played ${card_name} as resource`);
      return { success: true };
    }
    let effective_type = played_card?.card_type ?? null;
    if ((played_card?.name ?? String(played_card)) === "紅軍奧援" && mode === "action") {
      if (reaction == null) {
        reaction_candidates = this._reaction_prompt_candidates(player, played_card, true);
        if (present(reaction_candidates)) {
          first_candidate = reaction_candidates[0];
          return this._set_pending_reaction_choice(
            first_candidate.player,
            player,
            played_card,
            card_name,
            first_candidate.cards,
            effective_type,
            { is_red_support_card: true },
            null,
            reaction_candidates.slice(1),
          );
        }
      }
      return this._commit_red_support_card_play(player, played_card, card_name);
    }
    if (present(this._player_has_ability(player, "國際線")) && (played_card?.card_type ?? null) === "money") {
      effective_type = "propaganda";
    }
    purchase_cost = this._card_purchase_cost(played_card) ?? {};
    let cost_has_money = integer(purchase_cost.money ?? 0) > 0;
    let cost_has_propaganda = integer(purchase_cost.propaganda ?? 0) > 0;
    const international_line_used = present(this._player_has_ability(player, "國際線")) && cost_has_money;
    if (present(international_line_used)) {
      cost_has_propaganda = true;
      cost_has_money = false;
    }
    let support_resolution: any = null;
    const action_context: Data = {
      current_card: played_card,
      card_name,
      cost_has_money,
      cost_has_propaganda,
      prior_played_money_card: this.turn_log.played_money_card ?? false,
      prior_played_propaganda_card: this.turn_log.played_propaganda_card ?? false,
      prior_played_nonstarter_names: listOf(this.turn_log.played_nonstarter_names ?? []),
      borrowed_owner_id: played_card?._return_to_owner_topdeck ?? null,
      borrowed_purchase_area_index: played_card?._return_to_purchase_area_index ?? null,
      prior_event_progress: this._event_progress_snapshot(),
      prior_event_notification: isRecord(this.event_notification)
        ? { ...this.event_notification }
        : this.event_notification,
      used_faction_ability_names: present(international_line_used) ? ["國際線"] : [],
      hand_index: index,
    };
    action_context._dissolve_cancel_snapshot = {
      card: played_card,
      hand_index: index,
      contributed_money_cost: cost_has_money,
      contributed_propaganda_cost: cost_has_propaganda,
      contributed_nonstarter_name:
        effective_type === "support" || !["追隨者", "樂捐者"].includes(card_name) ? card_name : null,
      borrowed_owner_id: action_context.borrowed_owner_id,
      borrowed_purchase_area_index: action_context.borrowed_purchase_area_index,
      event_progress: action_context.prior_event_progress,
      event_notification: action_context.prior_event_notification,
    };
    if (mode === "action" && card_name === "情報網") {
      range_context = this._event_card_range_context(player, played_card);
      action_context.range_limit = range_context.range_limit;
      action_context.target_region = range_context.target_region;
    }
    const era_followup_target_choice = this._era_followup_target_choice_for_play_card(player, played_card);
    if (present(era_followup_target_choice)) {
      action_context.era_followup_target_choice = era_followup_target_choice;
    }
    const era_followup_discard_choice = this._era_followup_discard_choice_for_play_card(
      player,
      played_card,
      target_player_id,
    );
    if (present(era_followup_discard_choice)) {
      action_context.era_followup_discard_choice = era_followup_discard_choice;
    }
    if (target_player_id != null) {
      action_context.target_player_id = target_player_id;
    }
    if (target_player_ids != null) {
      action_context.target_player_ids = listOf(target_player_ids);
    }
    if (present(cost_has_money)) {
      this._note_money_cost_card_played();
    }
    if (present(cost_has_propaganda)) {
      this._note_propaganda_cost_card_played();
    }
    if (effective_type === "support") {
      action_context.hand_index = index;
      if (!present(this._support_card_has_legal_target(player, played_card))) {
        player.hand.splice(index, 0, played_card);
        if (present(cost_has_money)) {
          this._undo_money_cost_card_played();
        }
        if (present(cost_has_propaganda)) {
          this._undo_propaganda_cost_card_played();
        }
        if (present(queueing_map_card) && this._deferred_build_choice != null) {
          this.pending_choice = this._deferred_build_choice;
          this._deferred_build_choice = null;
        }
        return { error: "No legal target for interactive support card", no_legal_target: true, card_name };
      }
      if (integer(purchase_cost.money ?? 0) > 0) {
        this._track_event_progress("play_card_with_money", undefined, undefined, player);
      }
      if (integer(purchase_cost.propaganda ?? 0) > 0) {
        this._track_event_progress("play_card_with_propaganda", undefined, undefined, player);
      }
      action_context._dissolve_cancel_snapshot.event_progress_after = this._event_progress_snapshot();
      this._note_nonstarter_name_played(card_name);
      if (reaction == null) {
        reaction_candidates = this._reaction_prompt_candidates(player, played_card, true);
        if (present(reaction_candidates)) {
          first_candidate = reaction_candidates[0];
          return this._set_pending_reaction_choice(
            first_candidate.player,
            player,
            played_card,
            card_name,
            first_candidate.cards,
            effective_type,
            action_context,
            null,
            reaction_candidates.slice(1),
          );
        }
      }
      support_response = this._commit_support_card_play(player, played_card, card_name, action_context);
      if (support_response != null) {
        return support_response;
      }
      support_resolution = action_context.support_resolution ?? null;
    } else {
      if (integer(purchase_cost.money ?? 0) > 0) {
        this._track_event_progress("play_card_with_money", undefined, undefined, player);
      }
      if (integer(purchase_cost.propaganda ?? 0) > 0) {
        this._track_event_progress("play_card_with_propaganda", undefined, undefined, player);
      }
      action_context._dissolve_cancel_snapshot.event_progress_after = this._event_progress_snapshot();
    }
    if (effective_type !== "support" && !["追隨者", "樂捐者"].includes(card_name)) {
      this._note_nonstarter_name_played(card_name);
    }
    const reaction_context = this._build_reaction_context(player, played_card, card_name, mode, reaction);
    if (reaction_context == null && reaction == null) {
      reaction_candidates = this._reaction_prompt_candidates(player, played_card);
      if (present(reaction_candidates)) {
        first_candidate = reaction_candidates[0];
        return this._set_pending_reaction_choice(
          first_candidate.player,
          player,
          played_card,
          card_name,
          first_candidate.cards,
          effective_type,
          action_context,
          support_resolution,
          reaction_candidates.slice(1),
        );
      }
    }
    if (reaction_context != null) {
      action_context.reaction_context = reaction_context;
      action_context.card_canceled = true;
    }
    if (effective_type !== "support") {
      if (["派遣間諜", "內應間諜"].includes(card_name)) {
        if (!present(action_context.card_canceled ?? null)) {
          spy_result = this._start_card_dissolve_interaction(
            player,
            card_name,
            card_name === "派遣間諜",
            this._event_card_range_context(player, played_card).range_limit,
            target_player_id,
            this._event_card_range_context(player, played_card).target_region,
            {
              ...(present(action_context.era_followup_discard_choice ?? null)
                ? { era_followup_discard_choice: action_context.era_followup_discard_choice ?? null }
                : {}),
              _dissolve_cancel_snapshot: action_context._dissolve_cancel_snapshot ?? null,
              post_play_faction_triggers: {
                player_id: player.id,
                cost_has_money: present(cost_has_money),
                cost_has_propaganda: present(cost_has_propaganda),
                played_card,
                used_faction_ability_names: listOf(action_context.used_faction_ability_names ?? []),
              },
            },
          );
          if (spy_result && present(spy_result.pending_choice ?? null)) {
            if (!present(action_context.removed_current_card ?? null)) {
              if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
                player.deck.discard([played_card]);
              }
            }
            this.log(`${player.name} played ${card_name}`);
            return { success: true, ...spy_result };
          }
          return { error: "No target organization within range" };
        }
      } else if (contains(this.action_engine?.cards ?? {}, card_name)) {
        if (!present(action_context.card_canceled ?? null)) {
          const action_result = this.action_engine.execute(card_name, player, this, action_context, false);
          if (isRecord(action_result) && present(action_result.pending_choice ?? null)) {
            this._apply_era_play_card_effects(player, played_card);
            this._apply_card_play_faction_abilities(
              player,
              cost_has_money,
              cost_has_propaganda,
              played_card,
              action_context.used_faction_ability_names ?? null,
            );
            if (
              !present(action_context.removed_current_card ?? null) &&
              !present(this._pending_choice_holds_current_card())
            ) {
              if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
                player.deck.discard([played_card]);
              }
            }
            this.log(`${player.name} played ${card_name}`);
            return { success: true, pending_choice: true };
          }
        }
      } else {
      }
    }
    this._resolve_reaction_context(reaction_context);
    if (this.pending_choice != null && card_name === "情報網") {
      (this.pending_choice.context ??= {}).post_play_faction_triggers = {
        player_id: player.id,
        cost_has_money: present(cost_has_money),
        cost_has_propaganda: present(cost_has_propaganda),
        played_card,
        used_faction_ability_names: listOf(action_context.used_faction_ability_names ?? []),
      };
    } else {
      this._apply_card_play_faction_abilities(
        player,
        cost_has_money,
        cost_has_propaganda,
        played_card,
        action_context.used_faction_ability_names ?? null,
      );
    }
    const build_continuation = this._resume_card_build_queue_if_idle(player);
    if (this.pending_choice != null) {
      if (!present(action_context.removed_current_card ?? null)) {
        if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
          player.deck.discard([played_card]);
        }
      }
      this.log(`${player.name} played ${card_name}`);
      response = { success: true, pending_choice: true };
      if (present(build_continuation)) {
        Object.assign(response, build_continuation);
      }
      return response;
    }
    if (!present(action_context.removed_current_card ?? null)) {
      this._apply_era_play_card_effects(player, played_card);
      if (!present(this._return_borrowed_card_to_owner_topdeck(played_card))) {
        player.deck.discard([played_card]);
      }
    }
    this.log(`${player.name} played ${card_name}`);
    return { success: true };
  }

  _recover_stale_event_build_choice_if_satisfied(this: Game): boolean {
    let town;
    const choice = this.pending_choice ?? {};
    if ((choice.choice_key ?? null) !== "event_build_organization") {
      return false;
    }
    const player = listOf(this.players).find((p) => (p?.id ?? null) === (choice.player_id ?? null)) ?? null;
    if (player == null) {
      return false;
    }
    for (const entry of choice.towns ?? []) {
      town = (entry ?? {}).town ?? null;
      if (present(town) && lookup(player.organizations, town, 0) > 0) {
        this.pending_choice = null;
        this.log(`${player.name} already had organization in ${town}; auto-cleared stale event build choice`);
        return true;
      }
    }
    return false;
  }

  _resolve_pending_build_choice_for_town(this: Game, player: Player, town: string) {
    let index, entry;
    const choice = this.pending_choice ?? {};
    if (!present(choice)) {
      return null;
    }
    if ((choice.player_id ?? null) !== (player?.id ?? null)) {
      return this._pending_board_action_error();
    }
    if (
      !["event_build_organization", "era_red_build_near_target", "card_build_organization"].includes(
        choice.choice_key ?? null,
      )
    ) {
      return this._pending_board_action_error();
    }
    const towns = this._live_pending_town_choices(player, choice) ?? choice.towns ?? [];
    for ([index, entry] of indexed(towns)) {
      if (((entry ?? {}).town ?? null) === town) {
        return this.resolve_pending_choice(player.id, index);
      }
    }
    return this._pending_board_action_error();
  }

  _resolve_era_red_discard_to_build_choice(this: Game, player: Player, choice: Data, selected_cards: any) {
    let card;
    if (!present(selected_cards)) {
      return { error: "Invalid choice count" };
    }
    for (card of selected_cards) {
      if (!contains(player.hand, card)) {
        return { error: "Chosen card not in hand" };
      }
    }
    const context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
    const effect = isRecord(context.effect ?? null) ? (context.effect ?? null) : {};
    const build_count = size(selected_cards);
    const towns = this._era_build_towns_near_target(player, effect);
    if (!present(towns)) {
      return { error: "No valid era build towns" };
    }
    for (card of selected_cards) {
      removeItem(player.hand, card);
      player.deck.discard([card]);
    }
    const discarded_names = listOf(selected_cards).map((card) => card?.name ?? String(card));
    const source_name = choice.source_name || context.era_name || "時代關卡";
    this._set_pending_town_choice(
      player,
      "era_red_build_near_target",
      towns,
      `${source_name}：已棄 ${build_count} 張手牌，請依序選擇 ${build_count} 個城鎮免費建立紅軍組織。`,
      {
        source_name: source_name,
        context: {
          ...context,
          discarded_cards: discarded_names,
          remaining_builds: build_count,
          build_total: build_count,
          built_towns: [],
        },
      },
    );
    this.log(`${player.name} discarded ${build_count} card(s) for ${source_name}`);
    return {
      success: true,
      discarded_cards: discarded_names,
      discarded_count: build_count,
      choice_key: choice.choice_key ?? null,
      pending_choice: true,
      town_count: size(towns),
      remaining_builds: build_count,
    };
  }

  _era_followup_target_choice_for_play_card(this: Game, player: Player, card: Card) {
    for (const [era, , effect] of this._active_era_effects()) {
      if (((effect ?? {}).type ?? null) !== "bonus_dissolve_on_red_card_near_self") {
        continue;
      }
      if (!present(this._player_matches_camp(player, effect.player_faction ?? null))) {
        continue;
      }
      if (!present(this._card_matches_types(card, effect.card_types ?? []))) {
        continue;
      }
      const targets = this._era_bonus_dissolve_targets_for_effect(player, effect);
      if (!present(targets)) {
        continue;
      }
      const era_name = era.name ?? era.id ?? "時代關卡";
      return {
        era_id: era.id ?? null,
        era_name,
        targets,
        max_steps: integer((effect ?? {}).max_steps ?? 1),
        target_camp: (effect ?? {}).target_camp ?? null,
        card_name: card?.name ?? String(card),
      };
    }
    return null;
  }

  _era_followup_discard_choice_for_play_card(
    this: Game,
    player: Player,
    card: Card,
    target_player_id: string | null = null,
  ) {
    for (const [era, , effect] of this._active_era_effects()) {
      if (((effect ?? {}).type ?? null) !== "bonus_discard_on_red_card") {
        continue;
      }
      if (!present(this._player_matches_camp(player, effect.player_faction ?? null))) {
        continue;
      }
      if (!present(this._card_matches_types(card, effect.card_types ?? []))) {
        continue;
      }
      const targets = this._target_players_for_interaction(player, target_player_id);
      const target_camp = effect.target_camp ?? null;
      const target =
        listOf(targets).find(
          (other) =>
            other != null &&
            present(this._player_matches_camp(other, target_camp)) &&
            present(other?.hand ?? null),
        ) ?? null;
      if (target == null) {
        continue;
      }
      return {
        era_id: era.id ?? null,
        era_name: era.name ?? era.id ?? "時代關卡",
        target_player_id: target?.id ?? null,
        target_player_name: target?.name ?? String(target?.id ?? ""),
        initiator_player_id: player?.id ?? null,
        initiator_player_name: player?.name ?? String(player?.id ?? ""),
        card_name: card?.name ?? String(card),
        discard_count: integer(effect.discard_count ?? 1),
      };
    }
    return null;
  }

  _start_era_followup_discard_choice(this: Game, payload: any) {
    let result;
    if (!isRecord(payload)) {
      return null;
    }
    const target =
      listOf(this.players).find((p) => (p?.id ?? null) === (payload.target_player_id ?? null)) ?? null;
    if (target == null || !present(target?.hand ?? null)) {
      return null;
    }
    const count = Math.min(integer(payload.discard_count ?? 1), size(target.hand));
    if (count <= 0) {
      return null;
    }
    const era_name = payload.era_name || "時代關卡";
    const prompt = `${era_name}：紅軍打出 ${payload.card_name || "間諜類卡牌"}，請棄掉 ${count} 張手牌。`;
    const extra: Data = {
      source_name: era_name,
      initiator_player_id: payload.initiator_player_id ?? null,
      initiator_player_name: payload.initiator_player_name || "紅軍",
      target_player_name: payload.target_player_name || (target?.name ?? "目標玩家"),
      context: { era_id: payload.era_id ?? null, era_name, card_name: payload.card_name ?? null },
    };
    if (count === 1) {
      result = this._set_pending_card_choice(
        target,
        "era_bonus_discard_on_red_card",
        listOf(target.hand),
        prompt,
        { ...extra },
      );
    } else {
      result = this._set_pending_multi_card_choice(
        target,
        "era_bonus_discard_on_red_card",
        listOf(target.hand),
        prompt,
        count,
        { ...extra },
      );
    }
    (this.turn_log.era_effects_applied ??= []).push({
      era: payload.era_id ?? null,
      type: "bonus_discard_on_red_card",
      status: "pending_discard_choice",
      target_player_id: target?.id ?? null,
      discard_count: count,
    });
    this.log(
      `Era ${era_name}: ${target.name} must discard ${count} after Red Army played ${payload.card_name ?? null}`,
    );
    return result;
  }

  _start_era_followup_target_choice(this: Game, payload: any) {
    if (!isRecord(payload)) {
      return null;
    }
    const red = this._red_player();
    if (red == null) {
      return null;
    }
    const era_name = payload.era_name || "時代關卡";
    const targets = listOf(payload.targets ?? []);
    if (!present(targets)) {
      return null;
    }
    const result = this._set_pending_target_choice(
      red,
      "era_red_bonus_dissolve_target",
      targets,
      `${era_name}：紅軍選擇 1 個維吾爾組織瓦解。`,
      {
        source_name: era_name,
        context: {
          era_id: payload.era_id ?? null,
          era_name,
          max_steps: payload.max_steps ?? 1,
          target_camp: payload.target_camp ?? null,
          card_name: payload.card_name ?? null,
        },
      },
    );
    (this.turn_log.era_effects_applied ??= []).push({
      era: payload.era_id ?? null,
      type: "bonus_dissolve_on_red_card_near_self",
      status: "pending_target_choice",
      target_count: size(targets),
    });
    this.log(
      `Era ${era_name}: ${red.name} may dissolve 1 target organization after playing ${payload.card_name ?? null}`,
    );
    return result;
  }

  _apply_era_play_card_effects(this: Game, player: Player, card: Card) {
    const applied: any[] = [];
    for (const [era, , effect] of this._active_era_effects()) {
      if (((effect ?? {}).type ?? null) !== "gain_resource_on_play_card") {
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
        `Era ${era.name ?? era.id ?? null}: ${player.name} gained ${amount} ${resource} for playing ${card?.name ?? String(card)}`,
      );
    }
    if (present(applied)) {
      (this.turn_log.era_effects_applied ??= []).push(...applied);
    }
    return applied;
  }
}
