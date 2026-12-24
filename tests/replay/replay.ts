import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";
import type { Game } from "../../packages/engine/game.ts";
import type { RandomSource } from "../../packages/engine/random.ts";
import { RecordedRandom } from "./recorded-random.ts";
import { runScenario, scenarios } from "./scenarios.ts";

type State = Record<string, unknown>;
type Views = Record<string, State>;
type Step = { label: string; extra: Record<string, unknown>; states: Views };

function normalize(state: object): State {
  const view: State = { ...state };
  delete view.id;
  const choice = view.pending_choice;
  if (choice && typeof choice === "object" && !Array.isArray(choice)) {
    const copy: State = { ...choice };
    delete copy.choice_id;
    view.pending_choice = copy;
  }
  return view;
}

function views(game: Game): Views {
  const states: Views = {};
  for (const player of game.players) states[player.id] = normalize(game.state(player.id));
  states.__public__ = normalize(game.state(null));
  return states;
}

function compareViews(actual: Views, expected: Views, step: string) {
  expect(Object.keys(actual).sort(), `${step}: viewers`).toStrictEqual(Object.keys(expected).sort());
  for (const viewer of Object.keys(expected)) {
    const a = actual[viewer];
    const b = expected[viewer];
    for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
      const context = `${step}: viewer ${viewer} key ${key}`;
      if (!Object.hasOwn(a, key)) throw new Error(`${context} is missing`);
      if (!Object.hasOwn(b, key)) throw new Error(`${context} is unexpected`);
      if (!isDeepStrictEqual(a[key], b[key])) expect(a[key], context).toStrictEqual(b[key]);
    }
  }
}

// Python's capture_step makes shallow copies and serializes only after the scenario.
// Resources, organizations and per-player event progress stay live until replaced.
// Follow those same references across restores without changing the restored game.
function rebind(links: WeakMap<object, object>, before: Game, after: Game) {
  for (const [i, player] of before.players.entries()) {
    links.set(player.resources, after.players[i].resources);
    links.set(player.organizations, after.players[i].organizations);
  }
  if (before.event_progress?.player_progress) {
    links.set(before.event_progress.player_progress, after.event_progress!.player_progress);
  }
}

type RoundTrip = (game: Game, rng: RandomSource) => Game;
export const scenarioNames = Object.keys(scenarios) as Array<keyof typeof scenarios>;

export function verifyReplay(scenario: keyof typeof scenarios, roundTrip?: RoundTrip) {
  const rng = new RecordedRandom(scenario);
  const steps: Step[] = [];
  const links = new WeakMap<object, object>();
  runScenario(scenario, rng, (game, label, extra) => {
    const states = views(game);
    steps.push({ label, extra, states });
    if (!roundTrip) return game;

    const before = JSON.parse(JSON.stringify(states));
    const next = roundTrip(game, rng);
    expect(next).not.toBe(game);
    const after = JSON.parse(JSON.stringify(views(next)));
    compareViews(after, before, `step ${steps.length - 1} (${label}) after restore`);
    rebind(links, game, next);
    return next;
  });
  rng.assertConsumed();
  const actual: Step[] = JSON.parse(
    JSON.stringify(steps, (_key, value) => {
      while (links.has(value)) value = links.get(value);
      return value;
    }),
  );

  const url = new URL(`../../scripts/tests/fixtures/game_replay_${scenario}_baseline.json`, import.meta.url);
  const expected: Step[] = JSON.parse(readFileSync(url, "utf8"));
  expect(actual.length, "checkpoint count").toBe(expected.length);
  for (const [i, step] of expected.entries()) {
    const context = `step ${i} (${step.label})`;
    expect(actual[i].label, context).toBe(step.label);
    expect(actual[i].extra, `${context}: extra`).toStrictEqual(step.extra);
    compareViews(actual[i].states, step.states, context);
  }
}
