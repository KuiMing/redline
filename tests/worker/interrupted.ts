// Test-only entry: exercise real SQLite rollback and publication barriers without
// shipping a fault switch, route or fixture in the application bundle.
import "../e2e/reaction-deal.ts";
import { RoomDO as Room } from "../../apps/worker/index.ts";
export { default, CreateReceipt, RoomDirectory } from "../../apps/worker/index.ts";

export class RoomDO extends Room {
  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    const storage = this.ctx.storage;
    const transaction = storage.transaction.bind(storage);
    const sync = storage.sync.bind(storage);
    if (message === "after-alarm") {
      storage.transaction = (apply) =>
        transaction(async (tx) => {
          await apply(tx);
          if ((await tx.getAlarm()) === null) throw new Error("Missing test alarm");
          throw new Error("Interrupted before commit");
        });
    } else if (message === "after-commit") {
      storage.sync = async () => {
        await sync();
        throw new Error("Interrupted before broadcast");
      };
    }
    try {
      await super.webSocketMessage(socket, JSON.stringify({ action: "play_card", mode: "action", index: 0 }));
    } finally {
      storage.transaction = transaction;
      storage.sync = sync;
    }
  }
}
