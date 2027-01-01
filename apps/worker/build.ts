import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "../../packages/engine/catalog.ts";
import cards from "../../static/card-art-half-height/manifest.json" with { type: "json" };
import victory from "../../static/victory-art/manifest.json" with { type: "json" };
import { presentation } from "../local/backend.ts";

const dist = join(import.meta.dirname, "dist");
const publicRoot = join(dist, "public");
const staticRoot = join(import.meta.dirname, "../../static");
const leafletRoot = dirname(fileURLToPath(import.meta.resolve("leaflet")));

// Use the art lists, not directory contents: neither the manifests nor local drafts belong in public.
const staticFiles = [
  "index.html",
  "map_test.html",
  "leaflet_game_map.html",
  "leaflet_full_map.html",
  "app.js",
  "room_directory.js",
  "room_timeline.js",
  "room_timeline.css",
  "controller_core.js",
  "controller_living_room.js",
  "controller_map_adapter.js",
  "controller_ui.js",
  "event_reveal_core.js",
  "game_music.js",
  "hotseat_core.js",
  "hotseat_ui.js",
  "leaflet_embed_logic.js",
  "leaflet_game_map_logic.js",
  "living_room_core.js",
  "map_data_loader.js",
  "player_messages_zh_tw.js",
  "start_flow_core.js",
  "start_flow_ui.js",
  "start_screen_fx.js",
  "style.css",
  "war_background.jpg",
  "audio/redline-theme.m4a",
  "help/joycon-connect-guide.jpg",
  "help/joycon-function-table.jpg",
  "vendor/maplibre-gl/5.7.1/LICENSE.txt",
  "vendor/maplibre-gl/5.7.1/maplibre-gl.css",
  "vendor/maplibre-gl/5.7.1/maplibre-gl.js",
  "vendor/maplibre-gl-leaflet/0.1.3/LICENSE",
  "vendor/maplibre-gl-leaflet/0.1.3/leaflet-maplibre-gl.js",
  ...cards.flatMap(({ path }) => [`card-art/${path}`, `card-art-half-height/${path}`]),
  ...catalog.era_structured.eras.map(({ name }) => `card-art/era/${name}.png`),
  ...catalog.event_structured.events
    .filter(({ name }) => !name.includes("（副本）"))
    .map(({ name }) => `card-art/events/${name}.png`),
  ...Object.keys(victory.scenes).map((name) => `victory-art/${name}.png`),
];
const leafletFiles = [
  "leaflet.js",
  "leaflet.css",
  "images/layers.png",
  "images/layers-2x.png",
  "images/marker-icon.png",
  "images/marker-icon-2x.png",
  "images/marker-shadow.png",
];

function workerHome(html: string) {
  const begin = "<!-- local-lan:start -->";
  const end = "<!-- local-lan:end -->";
  for (const marker of ["<html>", begin, end]) {
    if (html.split(marker).length !== 2) throw new Error(`Expected exactly one ${marker}`);
  }
  const start = html.indexOf(begin);
  const stop = html.indexOf(end);
  if (stop <= start) throw new Error("Invalid LAN block");
  return (html.slice(0, start) + html.slice(stop + end.length)).replace("<html>", '<html data-runtime="worker">');
}

async function publish(root: string, prefix: string, files: string[]) {
  for (const name of files) {
    const source = join(root, name);
    if (name.split("/").some((part) => part.startsWith(".")) || (await realpath(source)) !== source) {
      throw new Error(`Invalid asset path: ${name}`);
    }
    const target = join(publicRoot, prefix, name);
    await mkdir(dirname(target), { recursive: true });
    if (name.endsWith(".html")) {
      const raw = await readFile(source, "utf8");
      const html = name === "index.html" ? workerHome(raw) : raw;
      await writeFile(target, html.replaceAll("https://unpkg.com/leaflet@1.9.4/dist/", "/leaflet/"));
    } else {
      await copyFile(source, target);
    }
  }
}

await rm(publicRoot, { recursive: true, force: true });
await publish(staticRoot, "static", staticFiles);
await publish(leafletRoot, "leaflet", leafletFiles);
await writeFile(join(dist, "presentation.json"), JSON.stringify(presentation));
