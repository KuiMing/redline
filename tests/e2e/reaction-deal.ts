import { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";

// Loaded only by the isolated reaction server. Restore both hooks on the first deal.
const deal = Game.prototype._init_decks;
const drawEvents = Game.prototype._draw_event_deck_cards;
Game.prototype._init_decks = function () {
  Game.prototype._init_decks = deal;
  deal.call(this);
  const card = (name: string) => {
    const def = this.structured_cards.find((entry) => entry.name === name)!;
    return new Card(name, def.type, def.resources);
  };
  const red = this.players.find((p) => p.faction_id === "red_army")!;
  const [actor, other] = this.players.filter((p) => p !== red);
  if (this.players.length === 4) {
    // Full table: shared private draws, then two consecutive map choices.
    actor.hand[0] = card("合作談判");
    actor.hand[1] = card("組織經驗乙");
    actor.deck.draw_pile.splice(-1, 1, card("交通經驗乙"));
    red.deck.draw_pile.splice(-1, 1, card("點燃熱情"));
  } else {
    red.hand[0] = card("爆料黑幕");
    actor.hand[0] = card("領導");
    actor.deck.draw_pile.splice(-1, 1, card("戰略"));
    if (other) other.hand[0] = card("情報網");
  }
};
Game.prototype._draw_event_deck_cards = function () {
  Game.prototype._draw_event_deck_cards = drawEvents;
  return [];
};
