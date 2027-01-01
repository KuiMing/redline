import { readFileSync } from 'node:fs';
import { Game } from '../../../packages/engine/game.ts';
import { GamePhase } from '../../../packages/engine/models.ts';
import type { RandomSource } from '../../../packages/engine/random.ts';
import { restore, snapshot } from '../../../packages/engine/snapshot.ts';

type Fixture = {
  id: string;
  players: { id: string; faction: string; orgs: Record<string, number> }[];
  turn: number;
  tape: ['shuffle' | 'sample', number, number[]][];
  steps: ('initial' | 'end' | 'dissolve' | 'wrap' | 'retry')[];
  dissolve: string | null;
};

function setup(fixture: Fixture) {
  let cursor = 0;
  function take<T>(op: 'shuffle' | 'sample', values: T[], count: number) {
    const entry = fixture.tape[cursor++];
    if (!entry || entry[0] !== op || entry[1] !== values.length || entry[2].length !== count) {
      throw new Error(`${fixture.id}: unexpected ${op} at draw ${cursor}`);
    }
    return entry[2].map(i => values[i]);
  }
  const random: RandomSource = {
    shuffle(values) { values.splice(0, values.length, ...take('shuffle', values, values.length)); },
    sample(values, count) { return take('sample', values, count); },
    choice() { throw new Error('Unexpected choice'); },
    randrange() { throw new Error('Unexpected randrange'); },
  };
  const game = new Game(
    fixture.players.map(p => [p.id, p.id]), 'all_cards',
    Object.fromEntries(fixture.players.map(p => [p.id, p.faction])), random,
  );
  if (cursor !== fixture.tape.length) throw new Error(`${fixture.id}: unused draws`);
  game.pending_base_choices = {};
  game.game_phase = GamePhase.MAIN;
  game.era_engine.activated = new Set(Object.keys(game.era_engine.era_defs));
  if (!game.current_event) game._start_event_phase();
  game.players.forEach((player, i) => { player.organizations = { ...fixture.players[i].orgs }; });
  game.open_round_after_red();
  game.turn = fixture.turn;
  return game;
}

function checkpoint(game: Game, result: unknown, checks: number) {
  const ve = game.victory_engine;
  const seats = Object.fromEntries(game.players.map(p => {
    const cond = game.faction_by_id[p.faction_id].win_conditions[0];
    return [p.id, {
      condition: ve._check_player_conditions(p, game),
      count: cond.scope ? ve._count_scope(p, cond.scope, game) : null,
      progress: ve.condition_progress(p, game),
      taiwan: ve._count_taiwan_orgs(p, game),
      orgs: p.organizations,
    }];
  }));
  return structuredClone({
    result, turn: game.turn, phase: game.game_phase, step: game.turn_phase,
    current: game.current_player().id, checks, winner: game.winner, co: game.co_winners,
    eventCards: game.event_deck.draw_pile.length, logs: game.action_log, seats,
    views: Object.fromEntries(game.players.map(p => [p.id, game.state(p.id)])),
  });
}

function run(fixture: Fixture, resume: boolean) {
  let game = setup(fixture);
  let checks = 0;
  return fixture.steps.map(step => {
    // Count real evaluations without saving the observer into the snapshot.
    const ve = game.victory_engine;
    const evaluate = ve.evaluate.bind(ve);
    ve.evaluate = current => { checks++; return evaluate(current); };
    let result = null;
    if (step === 'dissolve') {
      result = game.dissolve_organization(game.current_player(), game.players[0], fixture.dissolve!);
    } else if (step !== 'initial') {
      result = game.advance_turn_phase();
    }
    Reflect.deleteProperty(ve, 'evaluate');
    if (resume) game = restore(snapshot(game), game.random);
    return checkpoint(game, result, checks);
  });
}

const fixtures: Fixture[] = JSON.parse(readFileSync(0, 'utf8'));
const runs = Object.fromEntries(fixtures.map(f => [f.id, { live: run(f, false), restore: run(f, true) }]));
process.stdout.write(JSON.stringify(runs));
