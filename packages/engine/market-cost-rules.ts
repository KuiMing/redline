import type { Card } from "./models.ts";
import { contains, entries, integer, listOf, lookup, present, sum, type Data } from "./collections.ts";

export function _taxonomy_entry(support_taxonomy: Data[], card_name: string) {
  for (const entry of support_taxonomy) {
    if ((entry.name ?? null) === card_name) {
      return entry;
    }
  }
  return null;
}

export function support_card_cost(support_taxonomy: Data[], support_name: string) {
  const entry = _taxonomy_entry(support_taxonomy, support_name) ?? {};
  const text = entry.cost ?? "";
  if (text === "起始牌") {
    return { money: 0, propaganda: 0 };
  }
  let money = 0;
  let propaganda = 0;
  if (typeof text === "string") {
    const m = new RegExp("(\\d+)資金").exec(text);
    const p = new RegExp("(\\d+)宣傳").exec(text);
    money = m ? integer(m[1]) : 0;
    propaganda = p ? integer(p[1]) : 0;
  }
  return { money, propaganda };
}

export function card_purchase_cost(structured_cards: Data[], support_taxonomy: Data[], card: Card | Data) {
  const card_name = card?.name ?? String(card);
  if ((card?.card_type ?? null) === "support" || ("type" in card && card.type === "support")) {
    return support_card_cost(support_taxonomy, card_name);
  }
  for (const c of structured_cards) {
    if ((c.name ?? null) === card_name) {
      const cost = c.cost ?? {};
      return { money: integer(cost.money ?? 0), propaganda: integer(cost.propaganda ?? 0) };
    }
  }
  return { money: 0, propaganda: 0 };
}

export function event_reduce_cost_amount(active_event_modifiers: Data[]) {
  return sum(
    listOf(active_event_modifiers)
      .filter((m) => ((m ?? {}).type ?? null) === "reduce_cost")
      .map((m) => integer((m ?? {}).amount ?? 0)),
  );
}

export function armory_purchase_cost_reduction(
  map_data: Data,
  card: Card,
  player_organizations: Record<string, number>,
) {
  if ((card?.card_type ?? null) !== "armed") {
    return 0;
  }
  const towns = map_data.towns ?? {};
  const armory_towns_owned = sum(
    entries(player_organizations ?? {})
      .filter(([town, count]) => count > 0 && ((lookup(towns, town) ?? {}).type ?? null) === "軍火庫")
      .map(([town, count]) => 1),
  );
  return Math.min(3, armory_towns_owned);
}

export function era_purchase_cost_reduction(
  active_era_effects: any,
  player_camp: any,
  player_faction_id: string,
  card: Card,
) {
  const reductions: Data = { money: 0, propaganda: 0 };
  for (const [, , effect] of active_era_effects) {
    if (((effect ?? {}).type ?? null) !== "reduce_purchase_cost") {
      continue;
    }
    const target_camp = effect.target_camp ?? null;
    if (present(target_camp) && !(player_camp === target_camp || player_faction_id === target_camp)) {
      continue;
    }
    const card_types = effect.card_types ?? [];
    if (present(card_types) && !contains(new Set(listOf(card_types)), card?.card_type ?? null)) {
      continue;
    }
    const resource = effect.resource ?? "money";
    if (!contains(reductions, resource)) {
      continue;
    }
    reductions[resource] += integer(effect.amount ?? 0);
  }
  return reductions;
}

export function purchase_area_card_cost_total(structured_cards: Data[], support_taxonomy: Data[], card: Card) {
  let text, money, propaganda;
  const card_name = card?.name ?? String(card);
  for (const c of structured_cards) {
    if ((c.name ?? null) === card_name) {
      const cost = c.cost ?? {};
      return integer(cost.money ?? 0) + integer(cost.propaganda ?? 0);
    }
  }
  const entry = _taxonomy_entry(support_taxonomy, card_name);
  if (entry && typeof (entry.cost ?? null) === "string") {
    text = entry.cost;
    money = 0;
    propaganda = 0;
    if (contains(text, "資金")) {
      try {
        money = integer(text.split("資金")[0].split("+").at(-1).trim().at(-1));
      } catch {
        money = 0;
      }
    }
    if (contains(text, "宣傳")) {
      try {
        propaganda = integer(text.split("宣傳")[0].split("+").at(-1).trim().at(-1));
      } catch {
        propaganda = 0;
      }
    }
    return money + propaganda;
  }
  return 0;
}

export function purchase_area_card_cost_money(structured_cards: Data[], support_taxonomy: Data[], card: Card) {
  const card_name = card?.name ?? String(card);
  for (const c of structured_cards) {
    if ((c.name ?? null) === card_name) {
      const cost = c.cost ?? {};
      return integer(cost.money ?? 0);
    }
  }
  const entry = _taxonomy_entry(support_taxonomy, card_name);
  if (entry && typeof (entry.cost ?? null) === "string" && contains(entry.cost, "資金")) {
    try {
      return integer(entry.cost.split("資金")[0].split("+").at(-1).trim().at(-1));
    } catch {
      return 0;
    }
  }
  return 0;
}

export function top_card_cost_total(structured_cards: Data[], support_taxonomy: Data[], card: Card) {
  return purchase_area_card_cost_total(structured_cards, support_taxonomy, card);
}
