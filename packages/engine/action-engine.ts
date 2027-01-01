import type { Player } from "./models.ts";
import { entries, indexed, isRecord, listOf, lookup, present, type Data } from "./collections.ts";
import { EffectEngine } from "./effect-engine.ts";
import { type Game } from "./game.ts";

export class ActionCardEngine {
  cards!: Data;
  effect_engine!: EffectEngine;
  constructor(structured_cards: Data[]) {
    this.cards = Object.fromEntries(listOf(structured_cards).map((c) => [c.name, c]));
    this.effect_engine = new EffectEngine();
  }

  execute(
    card_name: string,
    player: Player,
    game: Game,
    context: any = null,
    include_resources = true,
  ): Data | null {
    let k, v, idx, effect, result;
    const card = lookup(this.cards, card_name);
    if (!present(card)) {
      return null;
    }
    if (present(include_resources)) {
      for ([k, v] of entries(card.resources ?? {})) {
        player.resources[k] += v;
      }
    }
    context = context ?? {};
    const effects = card.effect ?? [];
    for ([idx, effect] of indexed(effects)) {
      context.remaining_effects = effects.slice(idx + 1);
      result = this.effect_engine.execute(effect, player, game, context);
      if (isRecord(result) && present(result.pending_choice ?? null)) {
        return result;
      }
    }
    return null;
  }
}
