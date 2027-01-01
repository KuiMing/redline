import { DurableObject } from "cloudflare:workers";
import type { publicSummary } from "../../packages/room/lobby.ts";
import type { Listing } from "./storage.ts";
import { retryMs } from "./listing.ts";

export const listingPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export type DirectoryUpdate = {
  room: string;
  revision: number;
  listing: Listing;
  summary: ReturnType<typeof publicSummary>;
};

export function directory(env: { DIRECTORY: DurableObjectNamespace<RoomDirectory> }) {
  return env.DIRECTORY.getByName("public");
}

// The public cursor and wire projection never contain a RoomDO ID. Hidden rows
// still route lost-response retries; only RoomDO may grant a seat.
export class RoomDirectory extends DurableObject {
  private readonly sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS listings (
      id TEXT PRIMARY KEY, room TEXT NOT NULL, revision INTEGER NOT NULL,
      published INTEGER NOT NULL, expires INTEGER NOT NULL, purge INTEGER NOT NULL, summary TEXT
    );
    CREATE INDEX IF NOT EXISTS by_room ON listings(room,revision);
    CREATE INDEX IF NOT EXISTS visible ON listings(published,id) WHERE summary IS NOT NULL;
    CREATE INDEX IF NOT EXISTS expiration ON listings(expires) WHERE summary IS NOT NULL;
    CREATE INDEX IF NOT EXISTS cleanup ON listings(purge);
    CREATE TABLE IF NOT EXISTS counter (version INTEGER NOT NULL);
    INSERT INTO counter SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM counter);`);
  }

  private version() {
    return this.sql.exec<{ version: number }>("SELECT version FROM counter").one().version;
  }

  list(cursor: string | null) {
    const [published, id] = cursor?.split(":") ?? [Number.MAX_SAFE_INTEGER, ""];
    const rows = this.sql.exec<{ id: string; published: number; summary: string }>(
      `SELECT id,published,summary FROM listings WHERE summary IS NOT NULL AND expires > ?
       AND (published,id) < (?,?) ORDER BY published DESC,id DESC LIMIT 21`,
      Date.now(), Number(published), id,
    ).toArray();
    return {
      version: this.version(),
      next_cursor: rows.length > 20 ? `${rows[19].published}:${rows[19].id}` : null,
      rooms: rows.slice(0, 20).map(row => ({
        listing_id: row.id, label: row.id.slice(0, 6).toUpperCase(), ...JSON.parse(row.summary),
      })),
    };
  }

  resolve(id: string) {
    return this.sql.exec<{ room: string }>("SELECT room FROM listings WHERE id=? AND purge>?", id, Date.now())
      .toArray()[0]?.room ?? null;
  }

  async update({ room, revision, listing, summary }: DirectoryUpdate) {
    const { id, published, until } = listing;
    const now = Date.now();
    const last = this.sql.exec<{ revision: number; summary: string | null; id: string }>(
      "SELECT revision,summary,id FROM listings WHERE room=? ORDER BY revision DESC LIMIT 1", room,
    ).toArray()[0];
    if (until <= now || (last && last.revision >= revision)) return;
    const encoded = summary && JSON.stringify(summary);
    if (last && last.id !== id) this.sql.exec("UPDATE listings SET summary=NULL WHERE id=?", last.id);
    this.sql.exec("INSERT OR REPLACE INTO listings VALUES (?,?,?,?,?,?,?)",
      id, room, revision, published, until, until + retryMs, encoded);
    const changed = (last?.summary ?? null) !== encoded || (last?.id !== id && encoded !== null);
    await this.schedule(changed);
  }

  async alarm() {
    const now = Date.now();
    const expired = this.sql.exec(`UPDATE listings SET summary=NULL WHERE id IN
      (SELECT id FROM listings WHERE summary IS NOT NULL AND expires<=? LIMIT 100)`, now).rowsWritten;
    this.sql.exec("DELETE FROM listings WHERE id IN (SELECT id FROM listings WHERE purge<=? LIMIT 100)", now);
    await this.schedule(expired > 0);
  }

  private async schedule(changed: boolean) {
    if (changed) this.sql.exec("UPDATE counter SET version=version+1");
    const { at } = this.sql.exec<{ at: number | null }>(`SELECT MIN(t) AS at FROM (
      SELECT MIN(expires) AS t FROM listings WHERE summary IS NOT NULL
      UNION ALL SELECT MIN(purge) FROM listings)` ).one();
    if (at !== null && at !== await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(at);
    await this.ctx.storage.sync();
    if (!changed) return;
    const event = JSON.stringify({ version: this.version() });
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      try { socket.send(event); } catch { socket.close(1011); }
    }
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ version: this.version() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket) { socket.close(1008, "Read-only directory"); }
  webSocketClose(socket: WebSocket) { socket.close(); }
}
