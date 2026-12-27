import { isRecord } from "./collections.ts";

/** Forced discards whose `cards` are the choice owner's own hand. Mirrors server/game_choice_rules.py. */
export const PRIVATE_FORCED_DISCARD_CHOICE_KEYS = new Set([
  "armed_target_discard", // 武裝者、武裝小隊、武裝集團
  "bait_exhaustion_target_discard", // 誘導虛耗
  "tianfang_support_target_discard", // 天方奧援
  "era_bonus_discard_on_red_card", // Era bonus after a Red Army card
]);

export function choice_is_card_map_interaction(choice: any) {
  if (!isRecord(choice)) {
    return false;
  }
  if ((choice.choice_key ?? null) === "card_build_organization") {
    return true;
  }
  const context = isRecord(choice.context ?? null) ? (choice.context ?? null) : {};
  const effect_type = context.effect_type ?? null;
  return (
    (choice.choice_key ?? null) === "intel_network_dissolve_target" ||
    ((choice.choice_key ?? null) === "support_interaction" &&
      (choice.step ?? null) === "town" &&
      ["interactive_build_anywhere_inner", "interactive_build_near_inner"].includes(effect_type)) ||
    (["support_interaction", "card_dissolve_interaction"].includes(choice.choice_key ?? null) &&
      (choice.step ?? null) === "target" &&
      [
        "interactive_dissolve_many_near",
        "interactive_dissolve_and_build",
        "interactive_dissolve_self_and_enemy",
      ].includes(effect_type))
  );
}
