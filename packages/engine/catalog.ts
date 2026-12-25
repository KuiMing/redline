import map from "../../data/map.json" with { type: "json" };
import factions from "../../data/factions/all_faction.integrated.v2.json" with { type: "json" };
import structured_action from "../../data/action_cards_structured.v1.1.json" with { type: "json" };
import support_cards from "../../data/cards/support_cards.v1.1.json" with { type: "json" };
import support_taxonomy from "../../data/cards/support_taxonomy.v1.1.json" with { type: "json" };
import era_structured from "../../data/era_structured.v1.1.json" with { type: "json" };
import event_structured from "../../data/events_structured.v1.1.json" with { type: "json" };
import event_card_counts from "../../data/cards/event_and_era_cards.v1.1.json" with { type: "json" };

const townsByRuler: Record<string, string[]> = {};
for (const [town, info] of Object.entries(map.towns)) {
  for (const ruler of info.ruler ?? []) (townsByRuler[ruler] ??= []).push(town);
}
for (const towns of Object.values(townsByRuler)) towns.sort();

export const catalog = {
  version: "v1.1-factions-v2",
  map,
  townsByRuler,
  factions,
  structured_action,
  support_cards,
  support_taxonomy,
  era_structured,
  event_structured,
  event_card_counts,
};
