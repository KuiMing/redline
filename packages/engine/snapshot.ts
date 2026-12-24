import { createHash } from "node:crypto";
import { ActionCardEngine } from "./action-engine.ts";
import { catalog } from "./catalog.ts";
import { EffectEngine } from "./effect-engine.ts";
import { EraEngine } from "./era-engine.ts";
import { Game } from "./game.ts";
import { Card, Deck, EventDeck, Player } from "./models.ts";
import { GameRandom, type RandomSource } from "./random.ts";
import { VictoryEngine } from "./victory.ts";

// The keys are wire tags. A bundled class's runtime name is not stable.
const classes = {
  Object,
  Array,
  Set,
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
type Kind = keyof typeof classes;
const kinds = new Map<object, Kind>();
for (const kind of Object.keys(classes) as Kind[]) kinds.set(classes[kind].prototype, kind);

type Value = null | string | number | boolean | { ref: string } | { data: number } | { random: true };
type Node = { kind: Kind; fields: Record<string, Value> };
type SnapshotData = {
  catalog: string;
  randomState: number | null;
  objects: Record<string, Node>;
};
type LegacySnapshot = SnapshotData & { version: 1 };
type Snapshot = SnapshotData & { version: 2; rulesVersion: number; catalogHash: string };

// Bump independently of the wire format for incompatible rules or RNG changes.
const rulesVersion = 1;
const phaseACatalogHash = "4a990e0c273bdeca8b2e27c91e28a625e19b80bdc29c88dd43c3f7de8c6ab85a";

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

function fingerprintCatalog() {
  // Include the actual indices: two equal subtrees can be shared or distinct.
  const indices: number[] = [];
  const json = JSON.stringify(catalog, (_, value) => {
    if (value && typeof value === "object") indices.push(catalogId.get(value)!);
    return value;
  });
  return createHash("sha256").update(json).update(JSON.stringify(indices)).digest("hex");
}
const catalogHash = fingerprintCatalog();

export function compatibleSnapshot(save: Snapshot | LegacySnapshot) {
  if (save.catalog !== catalog.version) return false;
  if (save.version === 2) return save.rulesVersion === rulesVersion && save.catalogHash === catalogHash;
  // A trusted v1 label identifies Phase A. Never reuse it with a new local index.
  return (
    save.version === 1 &&
    !("rulesVersion" in save) &&
    !("catalogHash" in save) &&
    rulesVersion === 1 &&
    catalogHash === phaseACatalogHash
  );
}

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
    const kind = kinds.get(Object.getPrototypeOf(value));
    if (!kind) throw new TypeError("Unknown game object");
    const node: Node = { kind, fields: Object.create(null) };
    objects[id] = node;
    for (const [key, child] of Object.entries(value instanceof Set ? [...value] : value)) {
      if (child !== undefined) node.fields[key] = encode(child);
    }
    return { ref: id };
  }
  encode(game);
  return {
    version: 2,
    rulesVersion,
    catalog: catalog.version,
    catalogHash,
    randomState: game.random instanceof GameRandom ? game.random.state : null,
    objects,
  };
}

/** Only trusted engine snapshots, never payloads from clients. No constructors
 * are run: that would draw a second event and advance the random stream. */
export function restore(save: Snapshot | LegacySnapshot, source?: RandomSource): Game {
  if (!save || !compatibleSnapshot(save) || save.objects?.["0"]?.kind !== "Game") {
    throw new Error("Unsupported game snapshot");
  }
  const { randomState } = save;
  if (randomState === null) {
    if (!source) throw new Error("This replay needs its own random source");
  } else if (!Number.isInteger(randomState) || randomState < 0 || randomState > 0xffff_ffff) {
    throw new Error("Invalid snapshot random state");
  }
  const random = source ?? new GameRandom(randomState!);
  const objects = new Map<string, object>();
  function decode(value: Value): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Object.keys(value).length !== 1) throw new Error("Invalid snapshot reference");
    if ("random" in value) {
      if (value.random !== true) throw new Error("Invalid snapshot reference");
      return random;
    }
    if ("data" in value) {
      if (!Number.isInteger(value.data) || !data[value.data]) throw new Error("Invalid catalog reference");
      return data[value.data];
    }
    const obj = objects.get(value.ref);
    if (!obj) throw new Error("Missing snapshot object");
    return obj;
  }
  for (const [key, { kind }] of Object.entries(save.objects)) {
    if (kind === "Set") objects.set(key, new Set());
    else if (kind === "Array") objects.set(key, []);
    else if (typeof kind === "string" && Object.hasOwn(classes, kind)) {
      objects.set(key, Object.create(classes[kind].prototype));
    } else throw new Error("Unknown snapshot object");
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
    if (obj instanceof Card && obj.cardInstanceId !== key) throw new Error("Invalid snapshot card identity");
  }
  const game = objects.get("0") as Game;
  if (
    game.random !== random ||
    game.map !== catalog.map ||
    game.towns_by_ruler !== catalog.townsByRuler ||
    game.factions_data !== catalog.factions ||
    game.factions !== catalog.factions.factions ||
    game.ability_templates !== catalog.factions.ability_templates ||
    game.structured_cards !== catalog.structured_action.cards ||
    game.structured_eras !== catalog.era_structured.eras ||
    game.structured_events !== catalog.event_structured.events ||
    game.support_cards !== catalog.support_cards ||
    game.support_taxonomy !== catalog.support_taxonomy.cards
  ) {
    throw new Error("Unsupported game snapshot");
  }
  // v1 has no writer digest. Cross-check its named lookups against the decoded indices.
  if (
    save.version === 1 &&
    (game.structured_cards.some((card) => game.action_engine?.cards?.[card.name] !== card) ||
      game.structured_eras.some((era) => game.era_engine?.era_defs?.[era.id] !== era) ||
      game.factions.some((faction) => game.victory_engine?.factions?.[faction.id] !== faction))
  ) {
    throw new Error("Unsupported game snapshot");
  }
  return game;
}
