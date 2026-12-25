import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInContext, Script } from "node:vm";
import { expect, test } from "vitest";
import { catalog } from "./catalog.ts";
import { Game } from "./game.ts";
import { GameRandom } from "./random.ts";

function gameAt(town = "福岡", moves = 5) {
  const game = new Game(
    [["a", "Actor"], ["r", "Red"]],
    "sample_53",
    { a: "hong_kong", r: "red_army" },
    new GameRandom(42),
    { a: "香港城", r: "北京" },
  );
  game.turn_phase = "action";
  game.current_event = null;
  game.event_progress = null;
  game.pending_choice = null;
  game.event_modifiers = [];
  game.players[0].organizations[town] = 1;
  game.players[0].moves_left = moves;
  return game;
}

function links(mode: "rail" | "road") {
  return Object.entries(catalog.map.towns).flatMap(([from, town]) =>
    town[mode].filter((to) => from < to).map((to) => [from, to]),
  ).sort();
}

const rail = links("rail");
const road = links("road");
const towns = Object.keys(catalog.map.towns).map((name) => ({ name }));

function direct(town: string) {
  return { rail: rail.filter((edge) => edge.includes(town)), road: road.filter((edge) => edge.includes(town)) };
}

function railOnly(edges: string[][]) {
  return { rail: edges.map((edge) => edge.toSorted()).sort(), road: [] };
}

// Keep the CLI harness's layers alive across real marker events without starting Leaflet.
const harnessPath = new URL("../../scripts/tests/js/rail_highlight_harness.js", import.meta.url);
const load = createRequire(harnessPath);
const harness = new Script(`${readFileSync(harnessPath, "utf8")}\n;({ctx, grab, litOf, railLayers, roadLayers})`);

function marker() {
  return {
    addTo() { return this; },
    bindPopup() {},
    setStyle() {},
    on(event: string, handler: () => void) { Object.assign(this, { [event]: handler }); },
  };
}

function select(state: ReturnType<Game["project"]>, town = "福岡", viewer = "a") {
  const input = JSON.stringify({ state, viewer, town, rail, road });
  const { ctx, grab, litOf, railLayers, roadLayers } = harness.runInNewContext({
    require: (id: string) => id === "node:fs"
      ? { readFileSync: (file: string | number) => file === 0 ? input : readFileSync(file, "utf8") }
      : load(id),
    process: { stdout: { write() {} } },
  });
  Object.assign(ctx, {
    towns, byName: new Map(towns.map((t) => [t.name, t])), links: [],
    L: { circleMarker: marker }, currentMarkers: new Map(), markerLayer: {}, highlightLayer: { clearLayers() {} },
    clearLayers() {}, filters() {}, townMatches: () => true, shouldShowLabels: () => false,
    markerStyleForTown: () => ({}), markerRadius: () => 8, townDisplayLatLng() {}, popupHtml() {}, townDetailPopupOptions() {},
    renderParticipatingFactionBaseBadges() {}, updateDynamicStyles() {}, renderSupportChoiceHighlights() {},
    eventBuildChoiceForTown() {}, supportTargetChoiceForTown() {}, showTownDetail() {},
    updateStatusPanel() {}, refreshDirectBuildUi() {}, refreshMoveConfirmUi() {},
    renderMap() {}, applyGameStateToMap() {}, document: { getElementById() {} },
  });
  const functions = [
    "renderMapLayers", "renderMovementHighlights", "moveOptionForTown", "townStateEntries",
    "totalOrganizationsInTown", "resetMoveSelection", "exitMovementSelection",
  ];
  runInContext(functions.map(grab).join("\n"), ctx);
  ctx.renderMapLayers();
  return {
    option: (to: string) => ctx.moveOptionForTown(to),
    lit: () => ({ rail: litOf(railLayers), road: litOf(roadLayers) }),
    fire(to: string, event: "mouseover" | "mouseout" | "click") {
      ctx.currentMarkers.get(to)[event]();
      return ctx.pendingMoveTarget;
    },
    preview(to: string, mode = "rail") {
      ctx.routePreviewTarget = { to, mode };
      ctx.run();
    },
    reset() {
      ctx.resetMoveSelection();
      ctx.renderMovementHighlights(town);
    },
  };
}

const route = [["福岡", "大阪"], ["大阪", "東京"], ["東京", "仙臺"]];

test("福岡 projects exactly one to three rail hops; 札幌 cannot be selected or previewed", () => {
  const game = gameAt();
  const state = game.project("a");
  expect(state.map.legal_organization_moves.福岡.rail).toEqual(
    route.map(([, town], i) => ({ town, cost: 1, edges: route.slice(0, i + 1) })),
  );
  for (const [, town] of route) expect(game._rail_reachable_within_three(game.players[0], "福岡", town)).toBe(true);
  expect(game._rail_route_edges(game.players[0], "福岡", "札幌")).toEqual([]);
  const map = select(state);
  expect(map.lit()).toEqual(direct("福岡"));
  map.preview("札幌");
  expect(map.lit()).toEqual(direct("福岡"));
  expect(map.fire("札幌", "click")).toBeNull();
});

test("own pieces can be passed but not occupied; confirming three hops spends one move", () => {
  const game = gameAt("福岡", 1);
  const actor = game.players[0];
  actor.organizations.東京 = 1;
  const map = select(game.project("a"));
  expect(map.option("東京")).toBeNull();
  const pending = map.fire("仙臺", "click");
  expect(pending).toEqual({ from: "福岡", to: "仙臺", mode: "rail", cost: 1 });
  expect(game.move_organization(pending.from, pending.to, pending.mode)).toEqual({ success: true });
  expect(actor.moves_left).toBe(0);
  expect(actor.organizations).toEqual({ 香港城: 1, 東京: 1, 仙臺: 1 });
});

test("an enemy in 東京 blocks 仙臺 without hiding the remaining legal hop or inspection links", () => {
  const game = gameAt();
  game.players[1].organizations.東京 = 1;
  const state = game.project("a");
  expect(game._rail_route_edges(game.players[0], "福岡", "仙臺")).toEqual([]);
  expect(state.map.legal_organization_moves.福岡.rail).toEqual([{ town: "大阪", cost: 1, edges: [route[0]] }]);
  for (const town of ["福岡", "東京"]) {
    const map = select(state, town);
    expect(map.option("仙臺")).toBeNull();
    map.preview("仙臺");
    expect(map.lit()).toEqual(direct(town));
    if (town === "福岡") expect(map.fire("仙臺", "click")).toBeNull();
  }
});

test("格爾木 → 海北 includes both shortest paths but no detour via 若羌", () => {
  const game = gameAt("格爾木");
  const map = select(game.project("a"), "格爾木");
  map.fire("海北", "mouseover");
  expect(map.lit()).toEqual(railOnly([
    ["格爾木", "西寧"], ["格爾木", "敦煌"], ["西寧", "海北"], ["敦煌", "海北"],
  ]));
  map.fire("西寧", "mouseover");
  expect(map.lit()).toEqual(railOnly([["格爾木", "西寧"]]));
});

test("丹東 → 平壤 is visible with one move, costs two, and cannot continue across the wall to 清津", () => {
  const game = gameAt("丹東", 1);
  const map = select(game.project("a"), "丹東");
  expect(map.option("平壤")).toBeNull();
  expect(map.lit()).toEqual(direct("丹東"));
  expect(game.move_organization("丹東", "平壤", "rail")).toEqual({ error: "Not enough move points" });
  expect(game.players[0].moves_left).toBe(1);
  game.players[0].moves_left = 2;
  const funded = select(game.project("a"), "丹東");
  expect(funded.option("平壤")).toEqual({ town: "平壤", mode: "rail", cost: 2 });
  expect(funded.option("清津")).toBeNull();
  expect(game.move_organization("丹東", "平壤", "rail")).toEqual({ success: true });
  expect(game.players[0].moves_left).toBe(0);
});

test.each(["廣州", "格爾木", "東京", "大阪"])("selecting %s never lights the union of remote segments", (town) => {
  const state = gameAt(town).project("a");
  const moves = state.map.legal_organization_moves[town].rail;
  expect(moves.some((move: { edges: string[][] }) => move.edges.length > 1)).toBe(true);
  expect(select(state, town).lit()).toEqual(direct(town));
});

test("hover overrides a pending route; leaving restores it and clearing restores direct links", () => {
  const state = gameAt().project("a");
  const sendai = state.map.legal_organization_moves.福岡.rail.find((move: { town: string }) => move.town === "仙臺");
  for (const edge of sendai.edges) edge.reverse();
  const map = select(state);
  const path = railOnly(route);
  map.preview("仙臺", "road");
  expect(map.lit()).toEqual(direct("福岡"));
  map.fire("仙臺", "mouseover");
  expect(map.lit()).toEqual(path);
  map.fire("仙臺", "click");
  map.fire("仙臺", "mouseout");
  map.fire("東京", "mouseover");
  expect(map.lit()).toEqual(railOnly(route.slice(0, 2)));
  map.fire("東京", "mouseout");
  expect(map.lit()).toEqual(path);
  map.reset();
  expect(map.lit()).toEqual(direct("福岡"));
});

test.each([
  ["zero moves", 0, "a", "福岡", "仙臺"],
  ["base anchor", 5, "a", "香港城", "觀塘"],
  ["non-current viewer", 5, "r", "福岡", "仙臺"],
] as const)("%s: no clickable targets, only direct links even on preview", (_, moves, viewer, town, to) => {
  const state = gameAt("福岡", moves).project(viewer);
  expect(state.map.legal_organization_moves[town]).toBeUndefined();
  const map = select(state, town, viewer);
  expect(map.option(to)).toBeNull();
  map.preview(to);
  expect(map.lit()).toEqual(direct(town));
});
