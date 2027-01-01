import { readFileSync } from 'node:fs';
import type { Data } from '../../../packages/engine/collections.ts';
import { Game } from '../../../packages/engine/game.ts';
import { Card } from '../../../packages/engine/models.ts';
import type { RandomSource } from '../../../packages/engine/random.ts';
import { restore, snapshot } from '../../../packages/engine/snapshot.ts';

type Seat = {
  id: string;
  faction: string;
  base: string | null;
  towns: string[];
  hand: string[];
  draw: string[];
  discard: string[];
};

type Fixture = {
  seats: Seat[];
  steps: Data[];
  phase: Game['turn_phase'];
  moves: number;
  resources: Record<string, number>;
  log: Data;
  supply: Record<string, number>;
  purchased: number;
  market: string[];
  stock: string[];
  support: boolean;
  variant: number;
};

// Identical permutations and indices to run.py, including mid-game reshuffles.
const random: RandomSource = {
  shuffle: xs => xs.reverse(),
  sample: (xs, n) => xs.slice(0, n),
  choice: xs => xs[0],
  randrange: () => 0,
};

function prepare(spec: Fixture) {
  const g = new Game(spec.seats.map(s => [s.id, s.id.toUpperCase()]), 'sample_53',
    { a: 'liberals', b: 'red_army', c: 'qiong', d: 'aomen' }, random);
  function card(name: string, variant = 0): Card {
    if (g._support_taxonomy_entry(name)) return g._make_support_card(name, variant);
    if (['追隨者', '樂捐者'].includes(name)) return g._starter_card(name);
    const c = g.action_engine.cards[name];
    return new Card(name, c.type, c.resources);
  }
  const cards = (names: string[]) => names.map(n => card(n));
  spec.seats.forEach((s, i) => {
    const p = g.players[i];
    p.faction_id = s.faction;
    p.base = s.base;
    p.organizations = Object.fromEntries(s.towns.map(town => [town, 1]));
    p.hand = s.hand.map((n, j) => card(n, i === 0 && j === 0 ? spec.variant : 0));
    p.deck.draw_pile = cards(s.draw);
    p.deck.discard_pile = cards(s.discard);
  });
  const p = g.players[0];
  p.resources = { ...spec.resources };
  p.moves_left = spec.moves;
  g.game_phase = 'main';
  g.turn_phase = spec.phase;
  g.current_player_index = 0;
  g.pending_base_choices = {};
  g.pending_choice = null;
  g.action_log = [];
  g._action_log_visibility = [];
  g.current_event = g.structured_events.find(e => e.id === 'national_people_congress');
  g.event_progress = g._new_event_progress(g.current_event);
  g.turn_log = { ...g._new_turn_log(), ...structuredClone(spec.log) };
  g.turn_log.purchased_cards_this_turn = p.deck.discard_pile.slice(0, spec.purchased);
  Object.assign(g.static_purchase_supply, spec.supply);
  g.purchase_area = cards(spec.market);
  g.purchase_deck.draw_pile = cards(spec.stock);
  g.purchase_deck.discard_pile = [];
  return g;
}

function execute(g: Game, step: Data) {
  const [p, enemy] = g.players;
  switch (step.op) {
    case 'play': return g.play_card(0, step.mode, step.target, step.targets);
    case 'resolve': return g.resolve_pending_choice(step.player, step.index);
    case 'loan': case 'second': return g.play_card(step.index, 'action');
    case 'topdeck': return g.use_pending_topdeck_right();
    case 'activate': return g._activated_faction_action(p, step.name, { guess: step.guess, target_player_id: step.target });
    case 'setup': return g._apply_setup_abilities(p);
    case 'end': return g._apply_turn_end_faction_abilities(p);
    case 'build': return g._record_action_build(p, step.town);
    case 'dissolve': return g.dissolve_organization(p, enemy, Object.keys(enemy.organizations)[0]);
    case 'pay': return g.buy_cards([0]);
    case 'move': return g.move_organization('赤臘角', step.town);
    default: throw new Error(`Unexpected step: ${step.op}`);
  }
}

function observe(g: Game, result: unknown = null, support = false) {
  const p = g.players[0];
  const state: Data = {
    result, phase: g.turn_phase, current: g.current_player().id, turn: g.turn_log,
    supply: g.static_purchase_supply, market: g.purchase_area, stock: g.purchase_deck.draw_pile,
    returned: g.purchase_deck.discard_pile, progress: g.event_progress,
    seats: Object.fromEntries(g.players.map(s => [s.id, {
      hand: s.hand, draw: s.deck.draw_pile, discard: s.deck.discard_pile,
      resources: s.resources, moves: s.moves_left, bonus: s.build_range_bonus,
      towns: s.organizations, choice: g._project_pending_choice(s.id, s), logs: g._project_action_log(s.id),
    }])),
  };
  if (support) {
    const card = p.hand[0];
    const [tier, index, matched] = g._support_card_tier(p, card);
    state.support = [tier, index, matched, g._resolve_support_card_effect(card.name, tier, index)];
  }
  return JSON.parse(JSON.stringify(state, (key, value) => {
    if (key === 'choice_id') return undefined;
    if (value instanceof Card) return [value.name, value.variant_index, value._return_to_owner_topdeck, value._return_to_purchase_area_index];
    return value;
  }));
}

function replay(spec: Fixture, roundTrip: boolean) {
  let g = prepare(spec);
  const trace = [observe(g, null, spec.support)];
  for (const step of spec.steps) {
    if (roundTrip) g = restore(snapshot(g), random);
    trace.push(observe(g, execute(g, step)));
  }
  return trace;
}

const fixtures: Fixture[] = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(fixtures.map(spec => ({ live: replay(spec, false), restore: replay(spec, true) }))));
