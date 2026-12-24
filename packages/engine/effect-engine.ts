import type { Player } from "./models.ts";
import { contains, entries, indexed, integer, listOf, present, range, size } from "./collections.ts";
import { type Game } from "./game.ts";
import { Card } from "./models.ts";

import type { Data } from "./collections.ts";

export class EffectEngine {
  _draw(player: Player, count: number, game: Game | null = null, card_name: string | null = null, log = true) {
    const drawn = player.deck.draw(count);
    player.hand.push(...drawn);
    if (game != null && present(drawn)) {
      if (present(log)) {
        game.log_private_draw(player, drawn, undefined, card_name);
      }
      if (game?._track_event_progress != null) {
        game._track_event_progress("draw", size(drawn), undefined, player);
      }
    }
    return drawn;
  }

  _starter_names() {
    return new Set(["追隨者", "樂捐者"]);
  }

  execute(effect: Data, player: Player, game: Game, context: any = null): Data | null {
    let count,
      cards,
      extra: Data,
      card,
      target_id: string,
      source_name: string | null,
      targets: any[],
      target,
      choice_count,
      prompt,
      label,
      discarded_any,
      other,
      discarded_names,
      max_cost,
      candidates,
      filtered,
      cost,
      total_cost,
      gainable,
      ok,
      err,
      card_name,
      card_zones,
      drawn,
      current_card,
      removable,
      returned,
      followup_target_choice,
      towns,
      drawn_self,
      drawn_target,
      options,
      selected,
      static_count,
      start,
      choices,
      idx,
      candidate,
      condition,
      should_draw,
      ctx,
      target_ids,
      seen_target_ids,
      opponents,
      range_limit,
      valid_sacrifice,
      target_town,
      town,
      reachable,
      otown,
      result;
    const etype = effect.type ?? null;
    if (etype === "draw") {
      count = effect.count ?? 1;
      this._draw(player, count, game, (context ?? {}).card_name ?? null);
      return null;
    }
    if (etype === "discard_self") {
      count = effect.count ?? 1;
      if (size(player.hand) < count) {
        count = size(player.hand);
      }
      if (count <= 0) {
        return null;
      }
      cards = listOf(player.hand);
      if (game?._set_pending_multi_card_choice != null) {
        extra = { source_name: present(context) ? (context.card_name ?? null) : null };
        if (present(context) && (context.card_name ?? null) === "凝聚共識") {
          extra.grant_propaganda_if_all_non_starter = 2;
        }
        game._set_pending_multi_card_choice(
          player,
          "discard_self",
          cards,
          `從所有手牌中棄掉任${count}張牌。`,
          count,
          { ...extra },
        );
        return { pending_choice: true };
      } else {
        for (const _ of range(Math.min(count, size(player.hand)))) {
          card = player.hand.pop()!;
          player.deck.discard([card]);
        }
      }
      return null;
    }
    if (etype === "gain_resource") {
      player.resources.money += effect.money ?? 0;
      player.resources.propaganda += effect.propaganda ?? 0;
      return null;
    }
    if (etype === "force_discard") {
      count = effect.count ?? 1;
      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      source_name = context.card_name ?? null;
      targets = [];
      if (present(target_id)) {
        target = listOf(game.players).find((p) => (p?.id ?? null) === target_id) ?? null;
        if (target != null && target !== player) {
          targets = [target];
        }
      }
      if (["武裝者", "武裝小隊", "武裝集團"].includes(source_name ?? "") && present(targets)) {
        target = targets[0];
        choice_count = Math.min(integer(count || 1), size(target.hand));
        if (choice_count <= 0) {
          return null;
        }
        extra = {
          source_name,
          initiator_player_id: player?.id ?? null,
          initiator_player_name: player?.name ?? "其他玩家",
          target_player_name: target?.name ?? "目標玩家",
        };
        if (present(context.era_followup_target_choice ?? null)) {
          extra.era_followup_target_choice = context.era_followup_target_choice ?? null;
        }
        if (source_name === "武裝集團") {
          extra.draw_on_success = 1;
        }
        prompt = `${source_name}：從所有手牌中棄掉任${choice_count}張牌。`;
        if (choice_count === 1) {
          game._set_pending_card_choice(target, "armed_target_discard", listOf(target.hand), prompt, {
            ...extra,
          });
        } else {
          game._set_pending_multi_card_choice(
            target,
            "armed_target_discard",
            listOf(target.hand),
            prompt,
            choice_count,
            { ...extra },
          );
        }
        game.log(
          `${player.name} used ${source_name} to ask ${target.name} to choose ${choice_count} discard(s)`,
        );
        return { pending_choice: true };
      }
      if (!present(targets)) {
        label = source_name || "force_discard";
        game.log(`${label} had no explicit discard target; no cards were discarded`);
        return { no_target: true };
      }
      discarded_any = false;
      for (other of targets) {
        discarded_names = [];
        for (const _ of range(Math.min(count, size(other.hand)))) {
          card = other.hand.pop();
          other.deck.discard([card]);
          discarded_names.push(card?.name ?? String(card));
          discarded_any = true;
        }
        if (present(discarded_names)) {
          label = source_name || "force_discard";
          game.log(`${label} forced ${other.name} to discard ${discarded_names.join("、")}`);
        }
      }
      if (present(discarded_any)) {
        game.turn_log.successful_discard = true;
      }
      return null;
    }
    if (etype === "gain_from_discard") {
      max_cost = effect.max_cost ?? null;
      candidates = listOf(player.deck.discard_pile);
      if (max_cost != null) {
        filtered = [];
        for (card of candidates) {
          cost = game?._card_purchase_cost != null ? game._card_purchase_cost(card) : {};
          total_cost = integer(cost.money ?? 0) + integer(cost.propaganda ?? 0);
          if (total_cost <= integer(max_cost)) {
            filtered.push(card);
          }
        }
        candidates = filtered;
      }
      if (!present(candidates)) {
        return null;
      }
      gainable = [];
      for (card of candidates) {
        [ok, err] = game._can_player_gain_flag_card(player, card);
        if (present(ok)) {
          gainable.push(card);
        } else {
          game.log(`${player.name} could not gain ${card?.name ?? String(card)}: ${err}`);
        }
      }
      if (!present(gainable)) {
        return null;
      }
      if (game?._set_pending_card_choice != null) {
        game._set_pending_card_choice(
          player,
          "gain_from_discard",
          gainable,
          max_cost != null
            ? `從己方棄牌堆任選1張費用${integer(max_cost)}點以下的牌加入手牌。`
            : "從己方棄牌堆任選1張牌加入手牌。",
          { source_name: "乘勝追擊", max_cost: max_cost },
        );
      } else {
        game.pending_choice = {
          type: "card_choice",
          choice_key: "gain_from_discard",
          player_id: player.id,
          cards: gainable,
          prompt:
            max_cost != null
              ? `從己方棄牌堆任選1張費用${integer(max_cost)}點以下的牌加入手牌。`
              : "從己方棄牌堆任選1張牌加入手牌。",
          source_name: "乘勝追擊",
          max_cost,
        };
      }
      game.log(`${player.name} may gain 1 eligible card from discard`);
      return null;
    }
    if (etype === "gain_any_from_discard") {
      cards = listOf(player.deck.discard_pile);
      if (!present(cards)) {
        return null;
      }
      gainable = [];
      for (card of cards) {
        [ok, err] = game._can_player_gain_flag_card(player, card);
        if (present(ok)) {
          gainable.push(card);
        } else {
          game.log(`${player.name} could not gain ${card?.name ?? String(card)}: ${err}`);
        }
      }
      if (!present(gainable)) {
        return null;
      }
      if (game?._set_pending_card_choice != null) {
        game._set_pending_card_choice(
          player,
          "gain_any_from_discard",
          gainable,
          "擴大戰果：從己方棄牌堆任選1張牌加入手牌。",
          { source_name: "擴大戰果" },
        );
      } else {
        game.pending_choice = {
          type: "card_choice",
          choice_key: "gain_any_from_discard",
          player_id: player.id,
          cards: gainable,
          prompt: "擴大戰果：從己方棄牌堆任選1張牌加入手牌。",
          source_name: "擴大戰果",
        };
      }
      game.log(`${player.name} may gain 1 card from discard`);
      return null;
    }
    if (etype === "choose_from_purchase_deck") {
      game._resolve_underground_party(player, effect.count ?? 3);
      return null;
    }
    if (etype === "leak_top_deck") {
      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      target = null;
      if (present(target_id)) {
        target = listOf(game.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      }
      if (target == null) {
        target = listOf(game.players).find((p) => p !== player) ?? null;
      }
      if (target == null) {
        return null;
      }
      const discarded = target.deck.draw(1);
      if (!present(discarded)) {
        game.log(`${player.name} leaked ${target.name}'s plan, but their deck was empty`);
        return null;
      }
      const top_card = discarded[0];
      target.deck.discard([top_card]);
      card_name = top_card?.name ?? String(top_card);
      cost = game?._card_purchase_cost != null ? game._card_purchase_cost(top_card) : {};
      total_cost = integer(cost.money ?? 0) + integer(cost.propaganda ?? 0);
      if (total_cost >= 1) {
        cards =
          game?._take_internal_conflict_cards != null ? game._take_internal_conflict_cards(1, "走漏風聲") : [];
        if (present(cards)) {
          target.deck.discard(cards);
          const placed = listOf(cards)
            .map((c) => c?.name ?? String(c))
            .join("、");
          game.log(
            `${player.name} used 走漏風聲 on ${target.name}: discarded ${card_name} and moved ${placed} from supply to discard`,
          );
        } else {
          game.log(
            `${player.name} used 走漏風聲 on ${target.name}: discarded ${card_name}, but 內鬥 supply was empty`,
          );
        }
      } else {
        game.log(`${player.name} used 走漏風聲 on ${target.name}: discarded ${card_name}`);
      }
      return null;
    }
    if (etype === "peek_deck") {
      return null;
    }
    if (etype === "choose_from_own_deck") {
      cards = listOf(player.deck.draw_pile);
      card_zones = listOf(player.deck.draw_pile).map((_) => ({ zone: "draw_pile", zone_label: "牌庫" }));
      if ((effect.include_discard_for_faction ?? null) === player.faction_id) {
        const discard_cards = listOf(player.deck.discard_pile);
        cards.push(...discard_cards);
        card_zones.push(...listOf(discard_cards).map((_) => ({ zone: "discard_pile", zone_label: "棄牌堆" })));
      }
      if (!present(cards)) {
        return null;
      }
      if (game?._set_pending_card_choice != null) {
        game._set_pending_card_choice(
          player,
          "recruit_talent",
          cards,
          (effect.include_discard_for_faction ?? null) === player.faction_id
            ? "網羅人才：從己方牌庫或棄牌堆任選1張加入手牌，而後將牌庫洗牌。"
            : "網羅人才：從己方牌庫任選1張加入手牌，而後將牌庫洗牌。",
          { card_zones: card_zones },
        );
      } else {
        game.pending_choice = {
          type: "card_choice",
          choice_key: "recruit_talent",
          player_id: player.id,
          cards,
          card_zones,
          prompt:
            (effect.include_discard_for_faction ?? null) === player.faction_id
              ? "網羅人才：從己方牌庫或棄牌堆任選1張加入手牌，而後將牌庫洗牌。"
              : "網羅人才：從己方牌庫任選1張加入手牌，而後將牌庫洗牌。",
        };
      }
      game.log(
        (effect.include_discard_for_faction ?? null) === player.faction_id
          ? `${player.name} may recruit 1 card from deck/discard`
          : `${player.name} may recruit 1 card from deck`,
      );
      return null;
    }
    if (etype === "imitate_topdeck") {
      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      if (present(target_id)) {
        return game._perform_imitate_topdeck(player, target_id);
      }
      return game._prompt_imitate_topdeck_target(player);
    }
    if (etype === "topdeck_to_hand") {
      drawn = player.deck.draw(1);
      if (present(drawn)) {
        player.hand.push(...drawn);
      }
      return null;
    }
    if (etype === "optional_trash") {
      context = context ?? {};
      current_card = context.current_card ?? null;
      source_name = present(context) ? (context.card_name ?? null) : null;
      removable = [];
      if (current_card != null) {
        removable.push({
          card: current_card,
          zone: "current_card",
          zone_label: "剛打出的牌",
          removes_current_card: true,
        });
      }
      if (source_name === "誘導虛耗") {
        removable.push({ skip: true, name: "不移除", zone: "skip", zone_label: "不移除本牌（結束效果）" });
      } else {
        for (card of listOf(player.hand)) {
          removable.push({ card, zone: "hand", zone_label: "手牌", removes_current_card: false });
        }
      }
      if (!present(removable)) {
        return null;
      }
      if (
        ["宣傳家", "思想家", "資助者", "資本家", "分神"].includes(source_name ?? "") &&
        current_card != null
      ) {
        if ((context.borrowed_purchase_area_index ?? null) != null) {
          context.removed_current_card = true;
          if (game?.log != null) {
            game.log(`${player.name} resolved borrowed ${source_name}; static purchase supply unchanged`);
          }
          return { removed_current_card: true, removed_card: null };
        }
        returned =
          game?._return_removed_card_to_purchase_supply != null
            ? game._return_removed_card_to_purchase_supply(current_card)
            : null;
        context.removed_current_card = true;
        if (game?.log != null) {
          game.log(`${player.name} removed ${source_name} and returned it to static purchase supply`);
        }
        return { removed_current_card: true, removed_card: returned };
      }
      if (game?._set_pending_card_choice != null) {
        if (source_name === "誘導虛耗") {
          prompt = "誘導虛耗：可移除剛打出的誘導虛耗（僅限本牌）；若移除，可選擇 1 位玩家棄掉 1 張手牌。";
        } else {
          prompt = `${source_name || "此牌"}：你可以移除剛打出的這張牌，或移除 1 張手牌。`;
        }
        targets = listOf(game.players ?? [])
          .filter(
            (other) =>
              other !== player &&
              (other?.id ?? null) != null &&
              (source_name !== "誘導虛耗" || present(other?.hand ?? null)),
          )
          .map((other) => ({ id: other?.id ?? null, label: other?.name ?? String(other?.id ?? "目標玩家") }));
        if (source_name === "誘導虛耗" && !present(targets)) {
          game.log("誘導虛耗 had no player with hand cards to target; optional trash was skipped");
          return { no_target: true };
        }
        followup_target_choice = null;
        if (source_name === "誘導虛耗") {
          followup_target_choice = {
            choice_key: "bait_exhaustion_target",
            prompt: "誘導虛耗：請選擇 1 位玩家棄掉 1 張手牌。",
            targets,
            source_name,
          };
        }
        game._set_pending_card_choice(player, "optional_trash", removable, prompt, {
          source_name: source_name || "此牌",
          context: context,
          followup_target_choice: followup_target_choice,
        });
        return { pending_choice: true };
      }
      return null;
    }
    if (etype === "build") {
      context = context ?? {};
      source_name = context.card_name || "建立組織卡";
      if (game?._card_build_town_choices != null && game?._set_pending_town_choice != null) {
        towns = game._card_build_town_choices(player, effect);
        if (present(towns)) {
          game._set_pending_town_choice(
            player,
            "card_build_organization",
            towns,
            `${source_name}：選擇要建立組織的城鎮。`,
            { source_name: source_name, context: { ...context, source_name, effect: { ...effect } } },
          );
          return { pending_choice: true };
        }
        game.log(`${player.name} 打出${source_name}，但目前沒有合法的城鎮可以建立組織`);
        return null;
      }
      const candidate_towns = listOf(Object.keys((game.map ?? {}).towns ?? {}));
      target = listOf(candidate_towns).find((town) => game.can_develop_in_town(player, town)) ?? null;
      if (present(target)) {
        if (game?._place_organization != null) {
          game._place_organization(player, target);
        } else {
          player.organizations[target] = 1;
        }
        game.log(`${player.name} built organization in ${target} via card effect`);
      }
      return null;
    }
    if (etype === "move") {
      count = effect.count ?? 1;
      player.moves_left += count;
      return null;
    }
    if (etype === "shared_draw") {
      count = effect.count ?? 1;
      drawn_self = this._draw(player, count, game, undefined, false);
      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      target = null;
      if (present(target_id)) {
        target = listOf(game.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      }
      if (target == null) {
        target = listOf(game.players).find((p) => p !== player) ?? null;
      }
      if (target != null) {
        drawn_target = this._draw(target, count, game, undefined, false);
        if (game?.log != null) {
          source_name = context.card_name || "shared draw";
          game.log_private_shared_draw(player, drawn_self, target, drawn_target, source_name);
        }
      }
      return null;
    }
    if (etype === "choose_one") {
      context = context ?? {};
      options = effect.options ?? [];
      if (!present(options)) {
        return null;
      }
      if (game?._set_pending_option_choice != null) {
        game._set_pending_option_choice(player, "choose_one", options, "情報網：選擇一個效果執行。", {
          source_name: present(context) ? (context.card_name ?? null) : null,
          context: context,
        });
      } else {
        selected = context.choice_index ?? effect.default_index ?? 0;
        if (!Number.isInteger(selected) || selected < 0 || selected >= size(options)) {
          selected = 0;
        }
        for (const nested of options[selected].effect ?? []) {
          this.execute(nested, player, game, context);
        }
      }
      return null;
    }
    if (etype === "topdeck_purchased_this_turn") {
      context = context ?? {};
      source_name = context.card_name || "行動預告";
      game.turn_log.pending_topdeck_uses = (game.turn_log.pending_topdeck_uses ?? 0) + 1;
      game.log(`${player.name} 打出 ${source_name}，獲得 1 次頂牌權利（可在購買後、回合結束前使用）`);
      return null;
    }
    if (etype === "use_purchase_area_card") {
      static_count = game?._static_purchase_cards != null ? size(game._static_purchase_cards()) : 0;
      start = present(effect.prefer_random_market ?? true) ? static_count : 0;
      choices = [];
      for (idx of range(start, size(game.purchase_area ?? []))) {
        candidate = game.purchase_area[idx];
        if (present(candidate)) {
          choices.push({
            card: candidate,
            name: candidate?.name ?? String(candidate),
            zone: "purchase_area",
            zone_label: `購買區槽位 ${idx - start + 1}`,
            purchase_index: idx,
          });
        }
      }
      if (!present(choices)) {
        return null;
      }
      if (game?._set_pending_card_choice != null) {
        game._set_pending_card_choice(
          player,
          "use_purchase_area_card",
          choices,
          "企業人脈：選擇購買區正面朝上的 1 張牌，視同打出該牌。",
          { source_name: "企業人脈" },
        );
        return { pending_choice: true };
      }
      const source_entry = choices[0];
      const source = source_entry.card;
      const source_index = source_entry.purchase_index;
      const borrowed = game._copy_purchase_card(source);
      borrowed._return_to_purchase_area_index = source_index;
      player.hand.push(borrowed);
      game.log(`${player.name} borrowed ${borrowed?.name ?? String(borrowed)} from purchase area`);
      return null;
    }
    if (etype === "reveal_topdeck_cost_gain") {
      if (!present(player.deck.draw_pile)) {
        player.deck._reshuffle();
      }
      if (!present(player.deck.draw_pile)) {
        return null;
      }
      const top = player.deck.draw_pile.at(-1)!;
      cost = game?._card_purchase_cost != null ? game._card_purchase_cost(top) : {};
      const total = integer(cost.money ?? 0) + integer(cost.propaganda ?? 0);
      const threshold = integer(effect.threshold ?? 3);
      if (total >= threshold) {
        player.resources.money += integer(effect.money_if_at_least ?? 4);
      } else {
        player.resources.money += integer(effect.money_otherwise ?? 2);
      }
      game.log(`${player.name} revealed ${top?.name ?? String(top)} for 企畫遊說`);
      return null;
    }
    if (etype === "conditional_draw") {
      condition = effect.condition ?? null;
      should_draw = false;
      ctx = context ?? {};
      if (condition === "played_propaganda_card") {
        should_draw = present(ctx.prior_played_propaganda_card ?? game.turn_log.played_propaganda_card ?? null);
      } else if (condition === "played_money_card") {
        should_draw = present(ctx.prior_played_money_card ?? game.turn_log.played_money_card ?? null);
      } else if (condition === "successful_discard") {
        should_draw = present(game.turn_log.successful_discard ?? null);
      } else if (condition === "canceled_propaganda_card") {
        should_draw = present(game.turn_log.canceled_propaganda_card ?? null);
      } else if (condition === "canceled_money_cost_card") {
        should_draw = present(game.turn_log.canceled_money_cost_card ?? null);
      }
      if (present(should_draw)) {
        this._draw(player, effect.count ?? 1, game, ctx.card_name ?? null);
      }
      return null;
    }
    if (etype === "add_internal_conflict") {
      count = effect.count ?? 1;

      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      targets = [];
      target_ids = context.target_player_ids ?? null;
      if (target_ids != null) {
        seen_target_ids = new Set<any>();
        for (const selected_id of target_ids) {
          if (contains(seen_target_ids, selected_id)) {
            continue;
          }
          target =
            listOf(game.players).find(
              (candidate) => (candidate?.id ?? null) === selected_id && candidate !== player,
            ) ?? null;
          if (target != null) {
            targets.push(target);
            seen_target_ids.add(selected_id);
          }
        }
      } else if (present(target_id)) {
        target = listOf(game.players).find((p) => (p?.id ?? null) === target_id) ?? null;
        if (target != null) {
          targets = [target];
        }
      } else if ((effect.target_scope ?? null) === "others") {
        const max_targets = integer(effect.max_targets ?? 3);
        targets = listOf(game.players)
          .filter((other) => other !== player)
          .slice(0, max_targets);
      }
      if (!present(targets)) {
        game.log(`${player.name} 的 add_internal_conflict 沒有合法目標，未放置內鬥`);
        return null;
      }
      for (target of targets) {
        if (game?._take_internal_conflict_cards != null) {
          cards = game._take_internal_conflict_cards(count, context.card_name || "add_internal_conflict");
        } else {
          cards = range(count).map((_) => new Card("內鬥", "disruption", {}));
        }
        if (present(cards)) {
          target.deck.discard(cards);
          game.log(
            `${target.name} gained ${size(cards)} card(s): ${listOf(cards)
              .map((c) => c?.name ?? String(c))
              .join("、")}`,
          );
        }
      }
      return null;
    }
    if (etype === "cancel_card") {
      context = context ?? {};
      const reaction_player = context.reacting_player ?? player;
      const canceled_name = context.canceled_card_name || "unknown card";
      game.log(`${reaction_player.name} canceled ${canceled_name}`);
      return null;
    }
    if (etype === "conditional_bonus") {
      condition = effect.condition ?? null;
      ok = false;
      if (condition === "non_starter_discard") {
        ok = present(game.turn_log.non_starter_discard ?? null);
      }
      if (present(ok)) {
        player.resources.money += effect.money ?? 0;
        player.resources.propaganda += effect.propaganda ?? 0;
      }
      return null;
    }
    if (etype === "dissolve") {
      context = context ?? {};
      target_id = context.target_player_id || (effect.target_player_id ?? null);
      target = null;
      if (present(target_id)) {
        target = listOf(game.players).find((p) => (p?.id ?? null) === target_id) ?? null;
      }
      if (target == null || target === player) {
        label = context.card_name || "dissolve";
        game.log(`${label} had no explicit dissolve target; no organization was dissolved`);
        return { no_target: true };
      }
      opponents = [target];
      range_limit = integer(effect.range ?? 1);
      if (present(effect.requires_self_sacrifice ?? null)) {
        const owned = entries(player.organizations)
          .filter(([town, count]) => count > 0 && town !== (player?.base ?? null))
          .map(([town, count]) => town);
        valid_sacrifice = null;
        target_town = null;
        for (town of owned) {
          reachable = game._towns_within_steps([town], range_limit);
          for (other of opponents) {
            for ([otown, count] of entries(other.organizations)) {
              if (
                count > 0 &&
                contains(reachable, otown) &&
                present(game._can_dissolve_base_target(other, otown)[0])
              ) {
                valid_sacrifice = town;
                target_town = otown;
                break;
              }
            }
            if (target_town) {
              break;
            }
          }
          if (target_town) {
            break;
          }
        }
        if (valid_sacrifice == null || target_town == null) {
          return { no_target: true };
        }
        player.organizations[valid_sacrifice] -= 1;
        if (player.organizations[valid_sacrifice] <= 0) {
          delete player.organizations[valid_sacrifice];
        }
        result = game.dissolve_organization(player, target, target_town, "card");
        return result;
      }
      for (other of opponents) {
        if (other == null) {
          continue;
        }
        town = game._find_target_town_within_steps_of_player(player, other, range_limit);
        if (present(town)) {
          result = game.dissolve_organization(player, other, town, "card");
          if (present(result.success ?? null)) {
            break;
          }
        }
      }
      return null;
    }
    if (etype === "refresh_purchase_area") {
      static_count = game?._static_purchase_cards != null ? size(game._static_purchase_cards()) : 0;
      const existing = listOf(game.purchase_area ?? []);
      const random_market = existing.slice(static_count);
      for (card of random_market) {
        returned = game._return_removed_card_to_purchase_supply(card);
        if (returned == null) {
          game._remove_card_from_game(card);
        }
      }
      const refreshed = game._draw_purchase_cards(size(random_market));
      game.purchase_area = [...existing.slice(0, static_count), ...refreshed];
      return null;
    }
    if (etype === "trash_from_hand_or_discard") {
      count = effect.count ?? 1;
      candidates = [];
      for ([idx, card] of indexed(listOf(player.hand))) {
        candidates.push({ card, zone: "hand", zone_label: "手牌", zone_index: idx });
      }
      for ([idx, card] of indexed(listOf(player.deck.discard_pile))) {
        candidates.push({ card, zone: "discard", zone_label: "棄牌堆", zone_index: idx });
      }
      if (!present(candidates)) {
        return null;
      }
      prompt = `請從己方手牌或棄牌堆中移除任${count}張牌。`;
      if (game?._set_pending_card_choice != null) {
        if (integer(count || 1) <= 1) {
          game._set_pending_card_choice(player, "trash_from_hand_or_discard", candidates, prompt, {
            count: 1,
            source_name: present(context) ? (context.card_name ?? null) : null,
          });
          return { pending_choice: true };
        }
        if (game?._set_pending_multi_card_choice != null) {
          game._set_pending_multi_card_choice(
            player,
            "trash_from_hand_or_discard",
            candidates,
            prompt,
            integer(count || 1),
            { source_name: present(context) ? (context.card_name ?? null) : null },
          );
          return { pending_choice: true };
        }
      }
      return null;
    }
    if (etype === "extra_move") {
      count = effect.count ?? 1;
      player.moves_left += count;
      return null;
    }
    if (etype === "extend_build_range") {
      const amount = effect.amount ?? 1;
      const current = player?.build_range_bonus ?? 0;
      player.build_range_bonus = current + amount;
      return null;
    }
    return null;
  }
}
