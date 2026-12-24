import { catalog } from "../../packages/engine/catalog.ts";
import { compatibleSnapshot } from "../../packages/engine/snapshot.ts";
import type { LobbySave } from "../../packages/room/lobby.ts";
import type { SessionSave } from "../../packages/room/session.ts";

export type Listing = { id: string; published: number; until: number };
export type JoinReceipt = { listing: string; key: string; seat: string; name: string; until: number };

export type RoomSave = {
  listing?: Listing;
  joins?: JoinReceipt[];
  schemaVersion: 1;
  catalog: string;
  revision: number;
  lobby: LobbySave;
  session: SessionSave | null;
  retryUntil: number | null;
  expiresAt: number | null;
};

// A lookup (including a well-formed but unknown ID) must not provision a table.
export function load(storage: DurableObjectStorage, id: string): RoomSave | null {
  const sql = storage.sql;
  if (!sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room'").toArray().length) {
    return null;
  }
  const { state } = sql.exec<{ state: string }>("SELECT state FROM room WHERE slot=1").one();
  const save: RoomSave = JSON.parse(state);
  const session = save.session;
  if (
    save.schemaVersion !== 1 ||
    save.catalog !== catalog.version ||
    save.lobby.room.id !== id ||
    save.lobby.room.started !== Boolean(session) ||
    !Number.isSafeInteger(save.revision) ||
    save.revision < 1 ||
    (session && (session.version !== 1 || !compatibleSnapshot(session.game))) ||
    (session?.deadline && session.deadline.revision !== session.revision) ||
    [save.retryUntil, save.expiresAt, session?.deadline?.at, save.listing?.published,
      save.listing?.until, ...(save.joins ?? []).map(j => j.until)].some(
      (at) => at != null && (!Number.isSafeInteger(at) || at <= 0),
    )
  ) {
    throw new Error("Incompatible room save");
  }
  return save;
}

export function nextAlarm(save: RoomSave) {
  const times = [save.session?.deadline?.at, save.retryUntil, save.expiresAt, ...(save.joins ?? []).map(j => j.until)].filter(
    (at): at is number => at != null,
  );
  return times.length ? Math.min(...times) : null;
}

// A single SQLite transaction records both the complete candidate and its
// wakeup. Callers must not send buffered projections until this resolves.
export async function commit(storage: DurableObjectStorage, next: RoomSave) {
  const state = JSON.stringify(next);
  if (new TextEncoder().encode(state).length > 7_900_000) throw new Error("Room save too large");
  const at = nextAlarm(next);
  await storage.transaction(async (tx) => {
    const sql = storage.sql;
    if (next.revision === 1) {
      sql.exec("CREATE TABLE room(slot INTEGER PRIMARY KEY CHECK(slot=1), state TEXT NOT NULL)");
      sql.exec("INSERT INTO room VALUES(1, ?)", state);
    } else {
      const result = sql.exec(
        "UPDATE room SET state=? WHERE slot=1 AND json_extract(state,'$.revision')=?",
        state,
        next.revision - 1,
      );
      if (result.rowsWritten !== 1) throw new Error("Stale room revision");
    }
    if (at !== (await tx.getAlarm())) {
      if (at === null) await tx.deleteAlarm();
      else await tx.setAlarm(at);
    }
  });
  await storage.sync();
}
