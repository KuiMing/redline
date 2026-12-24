import { ActionCardEngine } from "./action-engine.ts";
import { catalog } from "./catalog.ts";
import { EffectEngine } from "./effect-engine.ts";
import { EraEngine } from "./era-engine.ts";
import { Game } from "./game.ts";
import { Card, Deck, EventDeck, Player } from "./models.ts";
import { GameRandom, type RandomSource } from "./random.ts";
import { VictoryEngine } from "./victory.ts";

const classes = {
  Game,
  Card,
  Deck,
  EventDeck,
  Player,
  ActionCardEngine,
  EffectEngine,
  EraEngine,
  VictoryEngine,
};
type Kind = keyof typeof classes | "Object" | "Array" | "Set";
type Value = null | string | number | boolean | { ref: string } | { data: number } | { random: true };
type Node = { kind: Kind; fields: Record<string, Value> };
type Snapshot = {
  version: 1;
  catalog: string;
  randomState: number | null;
  objects: Record<string, Node>;
};

// Shared catalog entries are immutable. Index in file order so the save contains
// neither the map nor a second copy of every card definition.
const data: object[] = [];
const catalogId = new WeakMap<object, number>();
function indexCatalog(value: unknown) {
  if (!value || typeof value !== "object" || catalogId.has(value)) return;
  catalogId.set(value, data.push(value) - 1);
  for (const child of Object.values(value)) indexCatalog(child);
  Object.freeze(value);
}
indexCatalog(catalog);

/** Internal save, never a player view. Preserve shared references between
 * choices, undo records, turn logs and physical cards in any zone. */
export function snapshot(game: Game): Snapshot {
  const objects: Snapshot["objects"] = {};
  const ids = new WeakMap<object, string>();
  let next = 0;
  function encode(value: unknown): Value {
    if (value == null) return null;
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value !== "object") throw new TypeError("Unsupported game value");
    if (value === game.random) return { random: true };
    const index = catalogId.get(value);
    if (index !== undefined) return { data: index };
    const ref = ids.get(value);
    if (ref) return { ref };
    const id = value instanceof Card ? value.cardInstanceId : String(next++);
    if (Object.hasOwn(objects, id)) throw new Error("Duplicate card instance");
    ids.set(value, id);
    const kind = Object.getPrototypeOf(value).constructor.name as Kind;
    const node: Node = { kind, fields: Object.create(null) };
    objects[id] = node;
    for (const [key, child] of Object.entries(value instanceof Set ? [...value] : value)) {
      if (child !== undefined) node.fields[key] = encode(child);
    }
    return { ref: id };
  }
  encode(game);
  return {
    version: 1,
    catalog: catalog.version,
    randomState: game.random instanceof GameRandom ? game.random.state : null,
    objects,
  };
}

/** Only trusted engine snapshots, never payloads from clients. No constructors
 * are run: that would draw a second event and advance the random stream. */
export function restore(save: Snapshot, source?: RandomSource): Game {
  if (save.version !== 1 || save.catalog !== catalog.version || save.objects["0"]?.kind !== "Game") {
    throw new Error("Unsupported game snapshot");
  }
  if (!source && save.randomState == null) throw new Error("This replay needs its own random source");
  const random = source ?? new GameRandom(save.randomState!);
  const objects = new Map<string, object>();
  function decode(value: Value): unknown {
    if (value === null || typeof value !== "object") return value;
    if ("random" in value) return random;
    if ("data" in value) return data[value.data];
    const obj = objects.get(value.ref);
    if (!obj) throw new Error("Missing snapshot object");
    return obj;
  }
  for (const [key, { kind }] of Object.entries(save.objects)) {
    if (kind === "Set") objects.set(key, new Set());
    else if (kind === "Array") objects.set(key, []);
    else if (kind === "Object") objects.set(key, {});
    else if (Object.hasOwn(classes, kind)) objects.set(key, Object.create(classes[kind].prototype));
    else throw new Error("Unknown snapshot object");
  }
  for (const [key, { fields }] of Object.entries(save.objects)) {
    const obj = objects.get(key)!;
    for (const [field, value] of Object.entries(fields)) {
      if (obj instanceof Set) obj.add(decode(value));
      else
        Object.defineProperty(obj, field, {
          value: decode(value),
          writable: true,
          enumerable: true,
          configurable: true,
        });
    }
  }
  return objects.get("0") as Game;
}
