import { contains, listOf, lookup, present, size, type Data } from "./collections.ts";
import { Card, type Player } from "./models.ts";
import { player_ruler_leadership } from "./organization-scope-rules.ts";

export function support_taxonomy_entry(support_taxonomy: Data[], card_name: string) {
  for (const entry of support_taxonomy) {
    if ((entry.name ?? null) === card_name) {
      return entry;
    }
  }
  return null;
}

export function is_starter_support_card(support_taxonomy: Data[], support_name: string): boolean {
  const entry = support_taxonomy_entry(support_taxonomy, support_name) ?? {};
  return (entry.cost ?? null) === "起始牌";
}

export function support_card_runtime_type(name: string) {
  const mapping: Data = {
    英美奧援: "support",
    東洋奧援: "support",
    南洋奧援: "support",
    印度奧援: "support",
    天方奧援: "support",
    歐洲奧援: "support",
    北國奧援: "support",
    臺灣奧援: "support",
    紅軍奧援: "support",
  };
  return lookup(mapping, name, "support");
}

export function is_support_card(support_taxonomy: Data[], card: Card): boolean {
  const card_name = card?.name ?? String(card);
  return support_taxonomy_entry(support_taxonomy, card_name) != null;
}

export function is_india_flag_card(support_taxonomy: Data[], card: Card) {
  const entry = support_taxonomy_entry(support_taxonomy, card?.name ?? String(card));
  if (entry != null) {
    return present(entry.counts_as_flag_card ?? null);
  }
  return false;
}

export function support_card_variant_info(support_taxonomy: Data[], card: Card) {
  const card_name = card?.name ?? String(card);
  const entry = support_taxonomy_entry(support_taxonomy, card_name);
  if (!entry) {
    return null;
  }
  const regions = entry.regions ?? [];
  if (!present(regions)) {
    return null;
  }
  let variant_index = card?.variant_index ?? 0;
  if (variant_index >= size(regions)) {
    variant_index = 0;
  }
  const region = regions[variant_index];
  return {
    variant_index,
    support_region: entry.support_region ?? null,
    tier2_regions: listOf(region.preferred_rulers ?? []),
  };
}

export function support_card_effect_text(
  support_taxonomy: Data[],
  card_name: string,
  tier: any,
  region_index: number | null,
) {
  const entry = support_taxonomy_entry(support_taxonomy, card_name);
  if (!entry) {
    return null;
  }
  const regions = entry.regions ?? [];
  if (region_index == null || region_index >= size(regions)) {
    return null;
  }
  const region_entry = regions[region_index];
  if (tier >= 3) {
    return region_entry.tier_3 ?? null;
  }
  if (tier === 2) {
    return region_entry.tier_2 || (region_entry.tier_3 ?? null);
  }
  return region_entry.tier_1 ?? null;
}

export function support_card_tier(
  support_taxonomy: Data[],
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  card: Card,
): [number, number | null, string[]] {
  const card_name = card?.name ?? String(card);
  const entry = support_taxonomy_entry(support_taxonomy, card_name);
  if (!entry) {
    return [1, null, []];
  }
  const regions = entry.regions ?? [];
  if (!present(regions)) {
    return [1, null, []];
  }
  let variant_index = card?.variant_index ?? 0;
  if (variant_index >= size(regions)) {
    variant_index = 0;
  }
  const region = regions[variant_index];
  const leading = player_ruler_leadership(map_data, faction_by_id, players, player, false);
  const support_region = entry.support_region ?? null;
  const preferred = region.preferred_rulers ?? [];
  const matched = listOf(preferred).filter((r) => contains(leading, r));
  let tier = 1;
  if (present(support_region) && contains(leading, support_region) && present(region.tier_3 ?? null)) {
    tier = 3;
  } else if (present(matched)) {
    tier = 2;
  }
  return [tier, variant_index, matched];
}

export function resolve_support_card_effect(
  support_taxonomy: Data[],
  card_name: string,
  tier: any,
  region_index: number | null,
): [string | null, Data | null] {
  let amount;
  if (card_name === "紅軍奧援") {
    return ["red_support_draw_and_pass", { draw: 1 }];
  }
  const text = support_card_effect_text(support_taxonomy, card_name, tier, region_index);
  if (!present(text)) {
    return [null, null];
  }
  if (card_name === "印度奧援") {
    const count = tier >= 3 ? 3 : tier === 2 ? 2 : 1;
    return ["add_internal_conflict", { count, target: "red_army" }];
  }
  if (card_name === "英美奧援") {
    amount = tier >= 3 ? 3 : tier === 2 ? 2 : 1;
    return ["gain_resource", { money: amount }];
  }
  if (card_name === "歐洲奧援") {
    amount = tier >= 3 ? 4 : tier === 2 ? 3 : 2;
    return ["gain_resource", { propaganda: amount }];
  }
  if (card_name === "南洋奧援") {
    if (tier >= 3) {
      return ["draw", { count: 2 }];
    }
    if (tier === 2) {
      return ["draw", { count: 1 }];
    }
    return ["draw_then_discard", { draw: 1, discard: 1 }];
  }
  if (card_name === "東洋奧援") {
    if (tier >= 3) {
      return ["interactive_build_anywhere_inner", { count: 1 }];
    }
    if (tier === 2) {
      return ["interactive_build_near_inner", { count: 1 }];
    }
    return ["gain_resource", { propaganda: 2 }];
  }
  if (card_name === "北國奧援") {
    if (tier >= 3) {
      return ["interactive_dissolve_many_near", { count: 2 }];
    }
    if (tier === 2) {
      return ["interactive_dissolve_many_near", { count: 1 }];
    }
    return ["interactive_dissolve_self_and_enemy", { count: 1 }];
  }
  if (card_name === "臺灣奧援") {
    if (tier >= 3) {
      return ["interactive_dissolve_and_build", { count: 1 }];
    }
    if (tier === 2) {
      return ["interactive_dissolve_many_near", { count: 1 }];
    }
    return ["gain_resource", { propaganda: 1 }];
  }
  if (card_name === "天方奧援") {
    if (tier >= 3) {
      return ["force_discard_near", { count: 2, random: true }];
    }
    if (tier === 2) {
      return ["force_discard_near", { count: 1, random: true }];
    }
    return ["force_discard_near", { count: 1, random: false }];
  }
  if (card_name === "紅軍奧援") {
    return ["red_support_draw_and_pass", { draw: 1 }];
  }
  return ["text_only", { text }];
}

export function make_support_card(support_taxonomy: Data[], support_name: string, variant_index = 0) {
  const entry = support_taxonomy_entry(support_taxonomy, support_name) ?? {};
  const printed_resources: Record<string, number> =
    support_name === "紅軍奧援" ? { money: 1, propaganda: 1 } : {};
  const card = new Card(support_name, support_card_runtime_type(support_name), printed_resources, {
    support_taxonomy: entry,
  });
  card.variant_index = variant_index;
  return card;
}
