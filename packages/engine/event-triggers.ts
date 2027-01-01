import type { Player, Card } from "./models.ts";
import { contains, entries, integer, listOf, present, sum, type Data } from "./collections.ts";
import { towns_for_region_alias } from "./map-rules.ts";
import { card_purchase_cost } from "./market-cost-rules.ts";

export function event_trigger_matches_scope(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  trigger: Data,
  town: string | null = null,
) {
  const scope = trigger.scope ?? null;
  if (!present(scope)) {
    return true;
  }
  if (scope === "牆內") {
    return (
      town == null || contains(new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, "china"))), town)
    );
  }
  return true;
}

export function event_trigger_actor_allowed(player: Player): boolean {
  if (player == null) {
    return true;
  }
  return (player?.faction_id ?? null) !== "red_army";
}

export function event_purchase_trigger_matches(
  structured_cards: Data[],
  support_taxonomy: Data[],
  trigger: Data,
  card: Card,
  original_cost: any = null,
): boolean {
  if (((trigger ?? {}).type ?? null) !== "buy_card") {
    return false;
  }
  const card_name = card?.name ?? String(card);
  if (contains(new Set(listOf(trigger.card_names ?? [])), card_name)) {
    return true;
  }
  const min_cost = trigger.min_cost ?? null;
  if (min_cost != null) {
    const cost = original_cost || card_purchase_cost(structured_cards, support_taxonomy, card);
    const total = integer((cost ?? {}).money ?? 0) + integer((cost ?? {}).propaganda ?? 0);
    if (total >= integer(min_cost || 0)) {
      return true;
    }
  }
  return false;
}

export function event_state_condition_met(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  trigger: Data,
  player: Player,
) {
  let allowed: Set<string>;
  const condition = (trigger ?? {}).condition ?? null;
  if (condition === "own_organization_in_scope") {
    const scope = (trigger ?? {}).scope ?? null;
    const required = integer((trigger ?? {}).count ?? 1);
    if (scope === "牆內") {
      allowed = new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, "china")));
    } else {
      allowed = new Set(listOf(map_data.towns ?? {}));
    }
    const count = sum(
      entries(player?.organizations ?? {})
        .filter(([town, n]) => contains(allowed, town) && integer(n || 0) > 0)
        .map(([town, n]) => integer(n || 0)),
    );
    return [count >= required, count];
  }
  return [false, 0];
}
