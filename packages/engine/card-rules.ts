import type { Card } from "./models.ts";
import { contains, integer, isRecord, listOf, lookup, present } from "./collections.ts";

export function active_event_modifiers(event_modifiers: any) {
  return listOf(event_modifiers ?? []).filter(
    (modifier) => integer(((modifier ?? {}).remaining_turns ?? 1) || 0) > 0,
  );
}

export function event_modifier_active(event_modifiers: any, modifier_type: string) {
  return listOf(active_event_modifiers(event_modifiers)).some(
    (m) => ((m ?? {}).type ?? null) === modifier_type,
  );
}

export function card_matches_types(card: Card, card_types: any): boolean {
  if (!present(card_types)) {
    return true;
  }
  return contains(new Set(listOf(card_types ?? [])), card?.card_type ?? null);
}

export function card_build_effects(action_engine_cards: any, card: Card) {
  const card_name = card?.name ?? String(card);
  const card_def = lookup(action_engine_cards ?? {}, card_name) ?? {};
  return listOf(card_def.effect ?? []).filter(
    (effect) => isRecord(effect) && (effect.type ?? null) === "build",
  );
}

export function card_dissolve_effects(action_engine_cards: any, card: Card) {
  const card_name = card?.name ?? String(card);
  const card_def = lookup(action_engine_cards ?? {}, card_name) ?? {};
  const found: any[] = [];
  const collect = (value: any): void => {
    let nested;
    if (isRecord(value)) {
      if ((value.type ?? null) === "dissolve") {
        found.push(value);
      }
      for (nested of listOf(Object.values(value))) {
        collect(nested);
      }
    } else if (Array.isArray(value)) {
      for (nested of value) {
        collect(nested);
      }
    }
  };
  collect(card_def.effect ?? []);
  return found;
}

export function card_can_queue_build(action_engine_cards: any, card: Card) {
  return present(card_build_effects(action_engine_cards, card));
}
