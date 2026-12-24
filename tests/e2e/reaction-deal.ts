import { Game } from "../../packages/engine/game.ts";
import { Card } from "../../packages/engine/models.ts";

// Loaded only by the isolated reaction server. Restore both hooks on the first deal.
const deal = Game.prototype._init_decks;
const drawEvents = Game.prototype._draw_event_deck_cards;
Game.prototype._init_decks = function () {
  Game.prototype._init_decks = deal;
  deal.call(this);
  for (const player of this.players) {
    const name = player.faction_id === "red_army" ? "爆料黑幕" : "領導";
    const def = this.structured_cards.find((card) => card.name === name)!;
    player.hand[0] = new Card(name, def.type, def.resources);
  }
};
Game.prototype._draw_event_deck_cards = function () {
  Game.prototype._draw_event_deck_cards = drawEvents;
  return [];
};
