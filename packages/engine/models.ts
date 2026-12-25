import type { RandomSource } from "./random.ts";
import type { Data } from "./collections.ts";

export const GamePhase = {
  SETUP: "setup",
  BASE_SELECTION: "base_selection",
  MAIN: "main",
  FINISHED: "finished",
} as const;
export const TurnPhase = { EVENT: "event", ACTION: "action", END: "end" } as const;

export class Card {
  readonly cardInstanceId = crypto.randomUUID();
  name: string;
  card_type: string;
  resources: Record<string, number>;
  effect: Data | null;
  declare variant_index?: number;
  declare _return_to_owner_topdeck?: string;
  declare _return_to_purchase_area_index?: number;

  constructor(
    name: string,
    card_type: string,
    resources: Record<string, number> = {},
    effect: Data | null = null,
  ) {
    this.name = name;
    this.card_type = card_type;
    this.resources = Object.keys(resources).length ? resources : { money: 0, propaganda: 0 };
    this.effect = effect;
  }
}

class Pile<T> {
  draw_pile: T[];
  discard_pile: T[] = [];
  random: RandomSource;
  constructor(cards: T[], random: RandomSource) {
    this.draw_pile = cards.slice();
    this.random = random;
    random.shuffle(this.draw_pile);
  }

  _reshuffle() {
    if (this.discard_pile.length) {
      this.draw_pile = this.discard_pile;
      this.discard_pile = [];
      this.random.shuffle(this.draw_pile);
    }
  }

  protected take(): T | undefined {
    if (!this.draw_pile.length) this._reshuffle();
    return this.draw_pile.pop();
  }
}

export class EventDeck extends Pile<Data> {
  draw(): Data | null {
    const event = this.take();
    if (!event) return null;
    this.discard_pile.push(event);
    return event;
  }
}

export class Deck extends Pile<Card> {
  draw(n = 1): Card[] {
    const drawn: Card[] = [];
    for (let i = 0; i < n; i++) {
      const card = this.take();
      if (!card) break;
      drawn.push(card);
    }
    return drawn;
  }

  discard(cards: Card[]) {
    this.discard_pile.push(...cards);
  }
}

export class Player {
  id = "";
  name: string;
  faction_id: string;
  organizations: Record<string, number> = {};
  base: string | null = null;
  resources: Record<string, number> = { money: 0, propaganda: 0 };
  moves_left = 0;
  hand: Card[] = [];
  deck!: Deck;
  build_range_bonus = 0;

  constructor(name: string, faction: string) {
    this.name = name;
    this.faction_id = faction;
  }

  total_organizations() {
    return Object.values(this.organizations).reduce((a, b) => a + b, 0);
  }
  draw_to_five() {
    this.hand.push(...this.deck.draw(5 - this.hand.length));
  }
  discard_hand() {
    this.deck.discard(this.hand);
    this.hand = [];
  }
  reset_turn() {
    this.resources = { money: 0, propaganda: 0 };
    this.moves_left = this.build_range_bonus = 0;
  }
}
