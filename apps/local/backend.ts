import { readFileSync } from "node:fs";
import geo from "../../data/map_geo_coordinates.v1.json" with { type: "json" };
import coordinates from "../../data/town_coordinates.v1.json" with { type: "json" };
import { catalog } from "../../packages/engine/catalog.ts";
import { Game } from "../../packages/engine/game.ts";
import { LobbyService } from "../../packages/room/lobby.ts";
import { buildPresentation } from "../../packages/room/presentation.ts";
import { Session } from "../../packages/room/session.ts";
import type { Backend } from "./server.ts";

function data(path: string) {
  return readFileSync(new URL("../../data/" + path, import.meta.url), "utf8");
}
export const presentation = buildPresentation({
  factions: data("factions/all_faction.integrated.v2.json"),
  map: data("map.json"),
  eras: data("era_structured.v1.1.json"),
  eraCards: data("cards/event_and_era_cards.v1.1.json"),
  actionCsv: data("raw/action_cards.csv"),
  supportCsv: data("raw/support_cards.csv"),
});

const routes = new Map<string, unknown>([
  ["/factions", presentation.factions],
  ["/card-presentation", presentation.cardPresentation],
  ["/map-data", catalog.map],
  ["/town-coordinates", coordinates],
  ["/map-geo-coordinates", geo],
]);
const commands = new Set([
  "/create",
  "/join",
  "/resume",
  "/choose-faction",
  "/ready",
  "/ai-red-army",
  "/market-mode",
  "/start",
]);

export class LocalBackend implements Backend {
  private readonly rooms = new Map<string, Session>();
  private readonly lobby = new LobbyService(presentation, (start) => {
    const game = new Game(start.players, start.marketMode, start.factions, undefined, start.bases);
    game.id = start.gameId;
    game.ai_red_army_player_id = start.aiPlayerId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.rooms.set(
      start.gameId,
      new Session(game, presentation, (deadline) => {
        clearTimeout(timer);
        if (deadline) timer = setTimeout(deadline.run, Math.max(0, deadline.at - Date.now()));
      }),
    );
  });

  http(method: string, path: string, body: Record<string, unknown>) {
    if (method === "GET") {
      const match = /^\/lobby\/([^/]+)$/.exec(path);
      return match ? this.lobby.getLobby(match[1]) : routes.get(path);
    }
    if (method === "POST" && commands.has(path)) return this.lobby.handle(path, body);
  }

  connect(gameId: string, playerId: string, token: string, send: (data: unknown) => void) {
    if (!this.lobby.authorize(gameId, playerId, token)) return null;
    return this.rooms.get(gameId)?.connect(playerId, send) ?? null;
  }

  dispose() {
    for (const [gameId, session] of this.rooms) {
      session.dispose();
      this.lobby.forget(gameId);
    }
    this.rooms.clear();
  }
}
