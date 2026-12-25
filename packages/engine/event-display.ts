import { integer, listOf, lookup, present, takeField, type Data } from "./collections.ts";

export function event_condition_text(trigger: Data, event: Data | null = null) {
  let criteria;
  if (!present(trigger)) {
    return "無";
  }
  const labels: Data = {
    use_faction_ability: "使用或觸發陣營特殊能力",
    play_card_with_money: "打出購買費用含資金的卡牌",
    play_card_with_propaganda: "打出購買費用含宣傳的卡牌",
    buy_card: "購買符合條件的卡牌",
    end_turn_state: "回合結束時符合狀態",
    build_organization: "建立組織",
    move_organization: "進行組織遷移",
    draw: "藉由卡牌效果或能力抽牌",
  };
  const count = integer(trigger.count ?? 1);
  const scope = trigger.scope ?? null;
  const scope_text = present(scope) ? `（${scope}）` : "";
  let detail = "";
  if ((trigger.type ?? null) === "buy_card") {
    criteria = [];
    if ((trigger.min_cost ?? null) != null) {
      criteria.push(`總費用 ${trigger.min_cost ?? null} 點以上`);
    }
    if (present(trigger.card_names ?? null)) {
      criteria.push((trigger.card_names ?? []).join("或"));
    }
    if (present(criteria)) {
      detail = `（${criteria.join(" / ")}）`;
    }
  }
  if (
    (trigger.type ?? null) === "end_turn_state" &&
    (trigger.condition ?? null) === "own_organization_in_scope"
  ) {
    detail = `（己方至少 ${count} 個組織）`;
  }
  const actor_text = present(trigger.each_non_red_player ?? null) ? "每位非紅軍玩家各自" : "";
  return `${actor_text}${lookup(labels, trigger.type ?? null, trigger.type || "未知條件")}${scope_text}${detail}至少 ${count} 次`;
}

export function event_result_text(event: Data, event_progress: any) {
  if (!event || !present(event)) {
    return "";
  }
  const progress = structuredClone({ ...(event_progress ?? {}) });
  const status = progress.status || "active";
  if ((event.type ?? null) === "mission") {
    if (status === "success_pending") {
      return "所有非紅軍玩家已達成條件；將於整輪結束時個別結算";
    }
    if (status === "settling") {
      return "整輪結束：正在逐一結算每位非紅軍玩家的成功／失敗效果";
    }
    if (status === "success") {
      return "所有非紅軍玩家任務成功";
    }
    if (status === "mixed") {
      return "各玩家個別結算：部分成功、部分失敗";
    }
    if (status === "failure") {
      return "所有非紅軍玩家任務失敗，紅軍效果生效";
    }
    return "非紅軍任務進行中：每位玩家個別判定，整輪結束時結算";
  }
  if (status === "auto") {
    return "紅軍事件效果已自動套用";
  }
  if (status === "auto_pending") {
    const target_name = progress.auto_target_player_name || "紅軍";
    return `等待 ${target_name} 回合發動紅軍事件效果`;
  }
  if (status === "idle") {
    return "本次事件無效果";
  }
  return "";
}

export function event_effect_actor_text(effect: Data, default_actor: any = null) {
  const actor = effect.player_faction || effect.target_faction || effect.target_camp || default_actor;
  const labels: Data = {
    red_army: "紅軍",
    anti_red: "反共陣營",
    non_red: "非紅軍玩家",
    rebel: "反共陣營",
    taiwan: "台灣",
    hong_kong: "香港",
    tibet: "西藏",
    uyghur: "維吾爾",
  };
  if (!present(actor)) {
    return "";
  }
  return lookup(labels, actor, String(actor));
}

export function event_region_text(region: string) {
  const labels: Data = {
    southeast_asia: "南洋",
    middle_east: "天方",
    outer_manchuria: "外滿洲",
    china: "牆內",
    牆內: "牆內",
  };
  return lookup(labels, region, region || "指定區域");
}

export function event_effect_text(effect: Data, default_actor: any = null) {
  if (!present(effect) || (effect.type ?? null) === "none") {
    return "無";
  }
  const t = effect.type ?? null;
  const count = integer((effect.count ?? effect.amount ?? 1) || 1);
  const card = effect.card ?? null;
  const actor_text = event_effect_actor_text(effect, default_actor);
  const scope_text = present(effect.scope ?? null) ? `（${effect.scope ?? null}）` : "";
  const labels: Data = {
    draw: `抽 ${count} 張牌`,
    gain_card: `獲得 ${count} 張${card || "指定牌"}`,
    discard_self: `選 ${count} 張手牌棄掉`,
    discard_random: `被隨機棄掉 ${count} 張手牌`,
    red_dissolve: `瓦解 ${count} 個組織${scope_text}`,
    add_internal_conflict: `獲得 ${count} 張內鬥`,
    move: `獲得 ${count} 次組織遷移`,
    reduce_cost: `本回合購牌費用降低 ${effect.amount ?? 1}`,
    restrict_build: "本回合建立組織受限",
    ignore_distance: "本回合無視距離限制",
    scoped_card_range: `本回合${event_region_text(effect.target_region ?? null)}目標距離增加為 ${effect.range ?? 1} 格`,
    build_organization: `建立 ${count} 個組織`,
    build_organization_in_region: `在${event_region_text(effect.region ?? null)}免費建立 ${count} 個組織`,
    build_organization_near_own: `在己方組織 ${effect.max_steps ?? 1} 格內建立 ${count} 個組織`,
    topdeck_from_discard: `從棄牌堆選 ${count} 張置於牌庫頂`,
    trash_from_hand_or_discard: `從手牌或棄牌堆移除 ${count} 張牌`,
  };
  const text = lookup(labels, t, t || "未知效果");
  if (present(actor_text)) {
    return `${actor_text}：${text}`;
  }
  return text;
}

export function event_display_payload(event: Data | null, event_progress: any) {
  if (!event || !present(event)) {
    return null;
  }
  const trigger = event.trigger ?? {};
  const success = event.success ?? {};
  const failure = event.failure ?? {};
  const effect = event.effect ?? {};
  const progress = { ...(event_progress ?? {}) };
  takeField(progress, "_actor_contributions", null);
  takeField(progress, "last_actor_token", null);
  takeField(progress, "settlement_queue", null);
  const player_results = listOf(Object.values(progress.player_progress ?? {})).map((entry) => ({
    player_id: entry.player_id ?? null,
    player_name: entry.player_name ?? null,
    count: entry.count ?? 0,
    required: entry.required ?? 1,
    met: present(entry.met ?? null),
    result: entry.result ?? null,
  }));
  const payload: Data = {
    id: event.id ?? null,
    name: event.name ?? null,
    type: event.type ?? null,
    trigger,
    success,
    failure,
    effect,
    progress,
    status: progress.status || "active",
    result_text: event_result_text(event, event_progress),
    trigger_text: event_condition_text(trigger, event),
    success_text: event_effect_text(success, "非紅軍"),
    failure_text: event_effect_text(failure, "紅軍"),
    effect_text: event_effect_text(effect),
  };
  if ((event.type ?? null) === "mission") {
    payload.player_results = player_results;
  }
  return payload;
}
