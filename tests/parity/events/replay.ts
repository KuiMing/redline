import { readFileSync } from "node:fs";
import { Game } from "../../../packages/engine/game.ts";
import { Card, GamePhase, TurnPhase } from "../../../packages/engine/models.ts";
import type { RandomSource } from "../../../packages/engine/random.ts";
import { restore, snapshot } from "../../../packages/engine/snapshot.ts";

const fixed: RandomSource = {
  shuffle() {},
  sample: (xs, count) => xs.slice(0, count),
  choice: (xs) => xs[0],
  randrange: () => 0,
};

type Seat = {
  id: string; faction: string; base: string | null; org: Record<string, number>;
  resources: Record<string, number>; moves: number; hand: string[]; draw: string[]; discard: string[];
};
type Input = {
  players: Seat[]; start: number; current: number; supply: Record<string, number>;
  events: string[] | null; sample?: number[]; steps: [keyof Game, ...unknown[]][];
};

function frame(g: Game, result: unknown) {
  const players = Object.fromEntries(g.players.map((p) => {
    const choice = g._project_pending_choice(p.id, p);
    if (choice) delete choice.choice_id;
    return [p.id, {
      hand: p.hand, draw: p.deck.draw_pile, discard: p.deck.discard_pile, resources: p.resources,
      moves: p.moves_left, base: p.base, org: p.organizations, choice, stage: g._project_era_state(p)[1],
    }];
  }));
  const data = {
    result: result ?? null, turn: g.turn, seat: g.current_player().id, phase: g.turn_phase,
    game: g.game_phase, winner: g.winner, boundary: g._is_event_settlement_boundary(),
    event: g.event_notification, progress: g._event_display_payload(),
    queue: g.event_progress?.settlement_queue ?? [], events: g.event_deck.draw_pile.map(c => c.id),
    discarded: g.event_deck.discard_pile.map(c => c.id), modifiers: g.event_modifiers,
    deferred: g._deferred_auto_event, hk: g.hk_free_base_relocation,
    blocked: [g.hk_relocation_blocks_turn_handoff, g.era_blocks_turn_handoff],
    eras: Object.fromEntries(g.era_engine.get_active_era_details().map(e => [e.id, e.remaining])),
    activated: g.era_engine.get_activated_eras().sort(), waiting: g._pending_era_activations,
    notice: g._project_era_state(g.current_player())[2], applied: g.turn_log.era_effects_applied ?? [],
    supply: g.static_purchase_supply, market: g.purchase_area, players, log: g.action_log,
  };
  return JSON.stringify(data, (_, value) => value instanceof Card ? value.name : value);
}

function replay(input: Input, reload: boolean) {
  const indices = input.sample;
  const random: RandomSource = indices ? {
    ...fixed,
    sample(xs, count) {
      if (xs.length !== 25 || count !== indices.length) throw new Error("Unexpected event sample");
      return indices.map(i => xs[i]);
    },
  } : fixed;
  let g = new Game(input.players.map(p => [p.id, p.id]), "all_cards",
    Object.fromEntries(input.players.map(p => [p.id, p.faction])), random);
  const seats = new Map(g.players.map(p => [p.id, p]));
  function card(name: string) {
    const c = g.structured_cards.find(c => c.name === name);
    if (c) return new Card(name, c.type, { ...c.resources });
    if (name === "英美奧援" || name === "北國奧援") {
      return g._make_support_card(name, name === "北國奧援" ? 1 : 0);
    }
    throw new Error(`Unknown card: ${name}`);
  }
  for (const spec of input.players) {
    const p = seats.get(spec.id)!;
    p.base = spec.base;
    p.organizations = spec.org;
    p.resources = spec.resources;
    p.moves_left = spec.moves;
    p.hand = spec.hand.map(card);
    p.deck.draw_pile = spec.draw.map(card);
    p.deck.discard_pile = spec.discard.map(card);
  }
  Object.assign(g.static_purchase_supply, input.supply);
  g.game_phase = GamePhase.MAIN;
  g.turn_phase = TurnPhase.ACTION;
  g.round_start_player_index = input.start;
  g.current_player_index = input.current;
  g.pending_base_choices = {};
  g.pending_choice = null;
  g.turn_log = g._new_turn_log();
  g.action_log = [];
  g.event_modifiers = [];
  if (input.events !== null) {
    g.event_deck.draw_pile = input.events.toReversed().map(id => g._event_by_name(id)!);
    g.event_deck.discard_pile = [];
  }
  const frames: string[] = [];
  for (const [name, ...args] of input.steps) {
    try {
      if (reload) g = restore(snapshot(g), random);
      const values = args.map(arg => {
        if (typeof arg === "string" && arg.startsWith("@")) return g.players.find(p => p.id === arg.slice(1));
        if (typeof arg === "string" && arg.startsWith("#")) return card(arg.slice(1));
        return arg;
      });
      const method = g[name];
      if (typeof method !== "function") throw new Error(`Missing method: ${name}`);
      const result: unknown = Reflect.apply(method, g, values);
      frames.push(frame(g, result));
    } catch (error) {
      frames.push(JSON.stringify({ result: { exception: String(error) } }));
      break;
    }
  }
  return `[${frames.join(",")}]`;
}

const inputs: Input[] = JSON.parse(readFileSync(0, "utf8"));
const rows = inputs.map(input =>
  `{"live":${replay(structuredClone(input), false)},"restore":${replay(input, true)}}`);
process.stdout.write(`[${rows.join(",")}]`);
