import { isRecord } from "./collections.ts";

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
