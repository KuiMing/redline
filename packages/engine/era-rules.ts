import { catalog } from "./catalog.ts";
import { contains, listOf, lookup, present, size, type Data } from "./collections.ts";
import { type Player } from "./models.ts";
import { player_region_org_count, player_requirement_org_count } from "./organization-scope-rules.ts";

export function era_card_entry(era_name: string) {
  for (const row of catalog.event_card_counts) {
    if (Array.isArray(row) && row[0] === era_name) {
      return row;
    }
  }
  return null;
}

export function era_notification_payload(era: Data): Data {
  let duration_text;
  const era_name = era.name ?? "未知時代";
  const row = era_card_entry(era_name);
  let summary_text: any = null;
  let trigger_text: any = null;
  let success_text: any = null;
  let fail_text: any = null;
  if (row && size(row) >= 5) {
    summary_text = row[1] || null;
    trigger_text = row[2] || null;
    success_text = row[3] || null;
    fail_text = row[4] || null;
  }
  const trigger = era.trigger ?? {};
  if (!present(trigger_text) && (trigger.type ?? null) === "count_only") {
    trigger_text = `在指定區域擁有至少 ${trigger.count ?? 0} 個有效組織。`;
  }
  const duration = era.duration ?? {};
  if ((duration.type ?? null) === "turns") {
    duration_text = `持續 ${duration.value ?? 0} 回合`;
  } else if ((duration.type ?? null) === "permanent") {
    duration_text = "持續至遊戲結束";
  } else {
    duration_text = "持續時間未明";
  }
  return {
    id: era.id ?? null,
    name: era_name,
    summary_text: summary_text || "（時代關卡簡述暫缺）",
    trigger_text: trigger_text || "（條件資料暫缺）",
    success_text: success_text || "（紅軍壓制效果暫缺）",
    fail_text: fail_text || "（革命反撲效果暫缺）",
    duration_text,
    remaining: null,
    minimized: false,
  };
}

export function player_matches_era_trigger(faction_by_id: Data, player: Player, trigger: Data): boolean {
  const faction_id = trigger.faction_id ?? null;
  if (present(faction_id) && player.faction_id !== faction_id) {
    return false;
  }
  const camp = trigger.camp ?? null;
  if (present(camp)) {
    const faction = lookup(faction_by_id, player.faction_id, {});
    if ((faction.camp ?? null) !== camp && player.faction_id !== camp) {
      return false;
    }
  }
  return true;
}

export function era_stage_for_player(
  structured_eras: Data[],
  faction_by_id: Data,
  activated_eras: any,
  player: Player,
  active_era_details: any = null,
) {
  let payload, active;
  if (!present(player) || player.faction_id === "red_army") {
    return null;
  }
  active_era_details = active_era_details ?? [];
  for (const era of structured_eras) {
    const trigger = era.trigger ?? {};
    if (!present(player_matches_era_trigger(faction_by_id, player, trigger))) {
      continue;
    }
    payload = era_notification_payload(era);
    active = listOf(active_era_details).find((item) => (item.id ?? null) === (era.id ?? null)) ?? null;
    payload.active = active != null;
    payload.achieved = contains(new Set(listOf(activated_eras)), era.id ?? null);
    if (present(active)) {
      payload.remaining = active.remaining ?? null;
      payload.duration = active.duration ?? null;
    }
    return payload;
  }
  return null;
}

export function evaluate_era_trigger(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  trigger: Data,
): boolean {
  let region, count, p: Player;
  const t = trigger.type ?? null;
  if (t === "count_only") {
    region = trigger.region ?? null;
    count = trigger.count ?? 0;
    for (p of players) {
      if (!present(player_matches_era_trigger(faction_by_id, p, trigger))) {
        continue;
      }
      if (player_region_org_count(map_data, towns_by_ruler, faction_by_id, players, p, region) >= count) {
        return true;
      }
    }
  }
  if (t === "count_and_required") {
    const requirements = trigger.requirements ?? null;
    if (present(requirements)) {
      for (p of players) {
        if (!present(player_matches_era_trigger(faction_by_id, p, trigger))) {
          continue;
        }
        if (
          listOf(requirements).every(
            (req) =>
              player_requirement_org_count(map_data, towns_by_ruler, faction_by_id, players, p, req) >=
              (req.count ?? 0),
          )
        ) {
          return true;
        }
      }
    } else {
      region = trigger.region ?? null;
      count = trigger.count ?? 0;
      for (p of players) {
        if (!present(player_matches_era_trigger(faction_by_id, p, trigger))) {
          continue;
        }
        if (player_region_org_count(map_data, towns_by_ruler, faction_by_id, players, p, region) >= count) {
          return true;
        }
      }
    }
  }
  return false;
}
