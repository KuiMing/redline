import { build } from "esbuild";
import { expect, test } from "vitest";
import { catalog } from "./catalog.ts";
import { apply } from "./dispatch.ts";
import { Game } from "./game.ts";
import { Card } from "./models.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";

function start(mode = "sample_53") {
  const game = new Game(
    [
      ["a", "Actor"],
      ["b", "Ally"],
      ["r", "Red"],
    ],
    mode,
    { a: "liberals", b: "minyun", r: "red_army" },
    new GameRandom(42),
  );
  expect(apply(game, "a", { action: "set_base", town: "三亞", label: "任意牆內城鎮" }).success).toBe(true);
  expect(apply(game, "b", { action: "set_base", town: "巴黎", label: "巴黎" }).success).toBe(true);
  return game;
}

function phaseA({ randomState, objects }: ReturnType<typeof snapshot>) {
  // Phase A stored the same graph, but only a release label for the catalog.
  return { version: 1 as const, catalog: "v1.1-factions-v2", randomState, objects };
}

type Bundle = { Game: typeof Game; apply: typeof apply; restore: typeof restore; snapshot: typeof snapshot };

async function minified(replacement?: typeof catalog): Promise<Bundle> {
  const result = await build({
    stdin: {
      contents: `export { Game } from "./game.ts";
        export { apply } from "./dispatch.ts";
        export { snapshot, restore } from "./snapshot.ts";`,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    minify: true,
    platform: "neutral",
    external: ["node:crypto"],
    format: "esm",
    target: "es2023",
    write: false,
    plugins: [
      {
        name: "alternate-catalog",
        setup(builder) {
          if (replacement) {
            builder.onLoad({ filter: /[/\\]catalog\.ts$/ }, () => ({
              contents: `export const catalog = ${JSON.stringify(replacement)};`,
            }));
          }
        },
      },
    ],
  });
  const encoded = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

test("the Phase A graph reads with its original catalog and upgrades only on the next save", () => {
  const game = start();
  const save = snapshot(game);
  const legacy = phaseA(save);
  const original = JSON.stringify(legacy);
  expect(legacy.objects["0"].fields).toMatchObject({
    map: { data: 1 },
    structured_cards: { data: 1932 },
    structured_events: { data: 2355 },
  });
  const copy = restore(legacy);
  expect(copy.map).toBe(catalog.map);
  expect(copy.structured_cards).toBe(catalog.structured_action.cards);
  expect(copy.project("a")).toEqual(game.project("a"));
  expect(snapshot(copy)).toEqual(save);
  expect(save).toMatchObject({
    version: 2,
    rulesVersion: 1,
    catalogHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(JSON.stringify(legacy)).toBe(original);
});

test.each(["order", "content"])(
  "a catalog %s change with the same label rejects v2 and Phase A",
  async (change) => {
    const save = snapshot(start());
    const changed = structuredClone(catalog);
    if (change === "order") {
      Object.assign(changed.map, { towns: Object.fromEntries(Object.entries(changed.map.towns).reverse()) });
    } else {
      changed.map.map_id += "-updated";
    }
    const bundle = await minified(changed);
    for (const input of [save, phaseA(save)]) {
      const original = JSON.stringify(input);
      expect(() => bundle.restore(input)).toThrow("Unsupported game snapshot");
      expect(JSON.stringify(input)).toBe(original);
    }
  },
);

test("a legacy save must match both the catalog roots and its named card definitions", () => {
  const save = snapshot(start());
  const legacy = phaseA(structuredClone(save));
  legacy.objects["0"].fields.map = legacy.objects["0"].fields.structured_cards;
  expect(() => restore(legacy)).toThrow("Unsupported game snapshot");
  const swapped = phaseA(save);
  const definitions = Object.values(swapped.objects).find(({ fields }) => fields.模仿戰術 && fields.領導)!;
  const { fields } = definitions;
  [fields.模仿戰術, fields.領導] = [fields.領導, fields.模仿戰術];
  expect(() => restore(swapped)).toThrow("Unsupported game snapshot");
});

test("incompatible headers fail without changing the save", () => {
  const save = snapshot(start());
  for (const header of [
    { version: 3 },
    { version: 1 },
    { rulesVersion: 2 },
    { catalog: "unknown" },
    { catalogHash: undefined },
    { randomState: -1 },
  ]) {
    const input = JSON.parse(JSON.stringify({ ...save, ...header }));
    const original = JSON.stringify(input);
    expect(() => restore(input)).toThrow(/snapshot/);
    expect(JSON.stringify(input)).toBe(original);
  }
});

test("unregistered prototypes, unknown tags and corrupt references cannot silently lose state", () => {
  const game = start();
  const save = snapshot(game);
  game.turn_log.extra = new Map();
  expect(() => snapshot(game)).toThrow("Unknown game object");
  for (const map of [{ data: -1 }, { data: 1.5 }, { data: 100000 }, { ref: "missing" }]) {
    const input = structuredClone(save);
    input.objects["0"].fields.map = map;
    expect(() => restore(input)).toThrow(/reference|Missing snapshot object/);
  }
  const card = Object.values(save.objects).find((node) => node.kind === "Card")!;
  card.fields.cardInstanceId = "not-the-object-id";
  expect(() => restore(save)).toThrow("Invalid snapshot card identity");
  Object.assign(card, { kind: "x" });
  expect(() => restore(save)).toThrow("Unknown snapshot object");
});

test("a minified build resumes an event, discards the chosen copy and preserves the random stream", async () => {
  const bundle = await minified();
  expect(bundle.Game.name).not.toBe("Game");
  const game = start("all_cards");
  expect(game.current_event.name).toBe("紅軍權貴出逃");
  for (const id of ["a", "b", "r"]) expect(apply(game, id, { action: "advance" }).success).toBe(true);
  const hand = game.players[0].hand;
  const first = hand.findIndex((card) => card.name === "樂捐者");
  const last = hand.findLastIndex((card) => card.name === "樂捐者");
  expect(first).toBeGreaterThanOrEqual(0);
  expect(last).toBeGreaterThan(first);
  const save = snapshot(game);
  const copy = bundle.restore(JSON.parse(JSON.stringify(save)));
  expect(bundle.snapshot(copy)).toEqual(save);
  expect(copy.pending_choice!.cards[last]).toBe(copy.players[0].hand[last]);
  expect(copy.event_deck.random).toBe(copy.random);
  expect(copy.players[0].deck.random).toBe(copy.random);
  const choice_id = game.pending_choice!.choice_id;
  expect(bundle.apply(copy, "a", { action: "resolve_choice", choice_id, index: [last] })).toMatchObject({
    chosen_cards: ["樂捐者"],
    pending_choice: true,
  });
  const next = restore(JSON.parse(JSON.stringify(bundle.snapshot(copy))));
  expect(next.pending_choice!.player_id).toBe("b");
  expect(next.players[0].deck.discard_pile[0].cardInstanceId).toBe(hand[last].cardInstanceId);
  expect(next.players[0].hand[first].cardInstanceId).toBe(hand[first].cardInstanceId);
  expect(next.event_deck.draw_pile).toEqual(game.event_deck.draw_pile);
  expect(snapshot(next).randomState).toBe(save.randomState);
  expect(next.random.randrange(10000)).toBe(game.random.randrange(10000));
});

test("minified saves keep borrowed-card rollback, choice IDs, event progress and AI report state", async () => {
  const bundle = await minified();
  const game = start();
  const [actor, , owner] = game.players;
  actor.organizations["日內瓦"] = 1;
  owner.organizations["慕尼黑"] = 1;
  const def = game.structured_cards.find((card) => card.name === "模仿戰術")!;
  actor.hand = [game._make_support_card("北國奧援", 0), new Card(def.name, def.type, { ...def.resources })];
  const borrowed: Card = game._make_support_card("北國奧援", 1);
  owner.deck.draw_pile.push(borrowed);
  expect(
    apply(game, "a", { action: "play_card", mode: "action", index: 1, target_player_id: "r" }).success,
  ).toBe(true);
  expect(actor.hand[1]).toBe(borrowed);
  const before = structuredClone({
    players: game.players,
    turn: game.turn_log,
    progress: game.event_progress,
  });
  game.ai_red_army_player_id = "r";
  game.ai_red_army_status = { state: "stalled", turn: game.turn };
  game.ai_red_army_public_report = {
    turn: game.turn,
    actor_name: "Red",
    next_seq: 2,
    steps: [{ seq: 1, lines: ["公開"] }],
  };
  game.ai_red_army_public_hold = true;
  game.ai_red_army_ack = { turn: game.turn, deadline: 12345, timeout_seconds: 10, released: false };
  expect(apply(game, "a", { action: "play_card", mode: "action", index: 1 }).pending_choice).toBe(true);
  const first = game.pending_choice!.choice_id;
  const copy = bundle.restore(JSON.parse(JSON.stringify(phaseA(snapshot(game)))));
  expect(copy.pending_choice!.rollback_card).toBe(copy.players[2].deck.draw_pile.at(-1));
  expect(copy.pending_choice!.rollback_card.cardInstanceId).toBe(borrowed.cardInstanceId);
  expect(
    bundle.apply(copy, "a", { action: "resolve_choice", choice_id: first, index: 0 }).pending_choice,
  ).toBe(true);
  const choice_id = copy.pending_choice!.choice_id;
  expect(choice_id).not.toBe(first);
  const next = restore(JSON.parse(JSON.stringify(bundle.snapshot(copy))));
  expect(next.project("a").pending_choice.choice_id).toBe(choice_id);
  expect(next.ai_red_army_status).toEqual(game.ai_red_army_status);
  expect(next.ai_red_army_public_report).toEqual(game.ai_red_army_public_report);
  expect(next.ai_red_army_public_hold).toBe(true);
  expect(next.ai_red_army_ack).toEqual(game.ai_red_army_ack);
  expect(apply(next, "a", { action: "cancel_choice", choice_id }).cancelled).toBe(true);
  expect(next.pending_choice).toBeNull();
  expect(next.players).toEqual(before.players);
  expect(next.turn_log).toEqual(before.turn);
  expect(next.event_progress).toEqual(before.progress);
});
