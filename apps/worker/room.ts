import { DurableObject } from "cloudflare:workers";
import { catalog } from "../../packages/engine/catalog.ts";
import { offersRoomChat } from "../../packages/protocol/index.ts";
import { LobbyService } from "../../packages/room/lobby.ts";
import { Session } from "../../packages/room/session.ts";
import { presentation } from "./assets.ts";
import { directory, type RoomDirectory, type DirectoryUpdate } from "./directory.ts";
import { changeListing, liveListing, projection, publicJoin } from "./listing.ts";
import { commit, load, nextAlarm, type RoomSave } from "./storage.ts";

export const maxBytes = 64 * 1024;
export type Payload = Record<string, unknown>;
type Attachment = { room: string; seat: string; connection: string; chat?: boolean };
type BufferView = (socket: WebSocket) => (view: unknown) => void;
type Input =
  | { kind: "connect"; request: Request }
  | { kind: "message"; socket: WebSocket; value: Payload }
  | { kind: "close"; socket: WebSocket }
  | { kind: "alarm" };

function protocol(request: Request) {
  return request.headers.get("Sec-WebSocket-Protocol")?.split(",", 1)[0].trim() ?? "";
}

function upgrade(socket: WebSocket, token: string) {
  const headers = new Headers();
  if (token) headers.set("Sec-WebSocket-Protocol", token);
  return new Response(null, { status: 101, webSocket: socket, headers });
}

export function denySocket(request: Request) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.send(JSON.stringify({ error: "Resume authentication failed" }));
  server.close(1008);
  return upgrade(client, protocol(request));
}

function send(socket: WebSocket, value: string) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(value);
  } catch {
    socket.close(1011);
  }
}

/** No mutable in-memory authority: every event starts from the committed row.
 * blockConcurrencyWhile serializes room commits and seat publication. Only
 * the versioned directory projection can run outside the critical section. */
export class RoomDO extends DurableObject<{ MESSAGES: RateLimit; DIRECTORY: DurableObjectNamespace<RoomDirectory> }> {
  private get id() {
    return this.ctx.id.toString();
  }

  async command(path: string, body: Payload, expires?: number): Promise<Payload> {
    let update: DirectoryUpdate | undefined;
    const response: Payload = await this.ctx.blockConcurrencyWhile(async (): Promise<Payload> => {
      const { storage } = this.ctx;
      const save = load(storage, this.id);
      // Repair a missing cleanup alarm even when this request is already too late.
      if (save) await this.ensureAlarm(save);
      if ((!save && path !== "/create") || (save?.expiresAt != null && save.expiresAt <= Date.now())) {
        return { error: "Game not found" };
      }
      if (expires != null && Date.now() >= expires) return { error: "Create request expired" };
      let game = save?.session ?? null;
      const lobby = new LobbyService(
        presentation,
        (start) => {
          game = Session.start(start, presentation, () => {}).save();
        },
        this.id,
      );
      if (save) lobby.restore(save.lobby);
      if (path.startsWith("/lobby/")) return lobby.getLobby(this.id);
      const now = Date.now();
      const previous = save && liveListing(save, now);
      let result: Payload;
      if (path === "/listing" && save) result = changeListing(save, lobby, body, now);
      else if (path === "/join-public" && save) result = publicJoin(save, lobby, body, now);
      else result = lobby.handle(path, body);
      if (result.error || (path === "/listing" && body.action === "status")) return result;
      const state = lobby.save(this.id)!;
      if (path !== "/listing" && save && JSON.stringify(state) === JSON.stringify(save.lobby)) return result;
      if (save?.session) Session.restore(save.session, presentation, () => {});
      const next: RoomSave = {
        ...save,
        schemaVersion: 1,
        catalog: catalog.version,
        revision: (save?.revision ?? 0) + 1,
        lobby: state,
        session: game,
        retryUntil: expires ?? save?.retryUntil ?? null,
        expiresAt: save?.expiresAt ?? null,
      };
      if (!liveListing(next, now)) delete next.listing;
      await commit(storage, next);
      const listing = next.listing ?? previous;
      if (listing && path !== "/ready") update = projection(next, listing);
      return result;
    });

    // The directory is a projection, never part of the seat transaction. Other
    // commands may overtake this RPC; the directory checks the room revision.
    if (update) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          directory(this.env).update(update),
          new Promise((_, reject) => { timer = setTimeout(reject, 3000); }),
        ]);
      } catch {
        if (path === "/listing") return { ...response, synced: false };
      } finally {
        clearTimeout(timer);
      }
    }
    return response;
  }

  async fetch(request: Request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const response = await this.process({ kind: "connect", request });
      return response ?? denySocket(request);
    });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string") return socket.close(1003);
    if (message.length > maxBytes || new TextEncoder().encode(message).length > maxBytes)
      return socket.close(1009);
    let value: unknown;
    try {
      value = JSON.parse(message);
    } catch {
      return socket.close(1007);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return socket.close(1007);
    await this.ctx.blockConcurrencyWhile(async () => {
      const attachment: Attachment = socket.deserializeAttachment();
      if (!attachment || attachment.room !== this.id) return socket.close(1008);
      const key = `${this.id}:${attachment.seat}`;
      if (!(await this.env.MESSAGES.limit({ key })).success) return socket.close(1008, "Too many messages");
      await this.process({ kind: "message", socket, value: value as Payload });
    });
  }

  async webSocketClose(socket: WebSocket) {
    socket.close();
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.process({ kind: "close", socket });
    });
  }

  async webSocketError(socket: WebSocket) {
    await this.webSocketClose(socket);
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.process({ kind: "alarm" });
    });
  }

  private async process(input: Input): Promise<Response | undefined> {
    const { storage } = this.ctx;
    const save = load(storage, this.id);
    if (!save) return;
    const now = Date.now();
    const session = save.session && Session.restore(save.session, presentation, () => {});
    if (save.expiresAt != null && save.expiresAt <= now) {
      await storage.deleteAll();
      await storage.sync();
      for (const socket of this.ctx.getWebSockets()) socket.close(1001);
      return;
    }
    let changed = false;
    if (save.retryUntil != null && save.retryUntil <= now) {
      save.retryUntil = null;
      save.lobby.request = null;
      changed = true;
    }
    if (save.joins?.some(r => r.until <= now)) {
      save.joins = save.joins.filter(r => r.until > now);
      if (!save.joins.length) delete save.joins;
      changed = true;
    }
    const outbox: Array<() => void> = [];
    let response: Response | undefined;
    if (session && save.session) {
      if (session.game.id !== this.id) throw new Error("Game ID mismatch");
      const buffer: BufferView = (socket) => (view) => {
        const value = JSON.stringify(view);
        outbox.push(() => send(socket, value));
      };
      const { sender, live } = this.reattach(session, input, buffer);
      // A chat wake only reattaches authenticated sockets. Leave holds, due
      // decisions and the committed snapshot to close, alarm or game events.
      const chat = input.kind === "message" && input.value.action === "chat";
      if (!chat) {
        session.reconcile(live);
        if (session.deadline && session.deadline.at <= now) session.fire(session.deadline);
      }
      if (input.kind === "message") {
        if (sender) sender.message(input.value);
        else input.socket.close(1008);
      } else if (input.kind === "connect") {
        response = this.acceptSeat(session, input.request, save, buffer);
      }
      if (!chat) {
        const previous = save.session;
        save.session = session.save();
        changed ||=
          previous.revision !== session.revision ||
          JSON.stringify(previous.holds) !== JSON.stringify(save.session.holds) ||
          JSON.stringify(previous.deadline) !== JSON.stringify(save.session.deadline);
      }
    }
    if (changed) {
      save.revision++;
      await commit(storage, save);
    } else {
      await this.ensureAlarm(save);
    }
    for (const publish of outbox) publish();
    return response;
  }

  private reattach(session: Session, input: Input, buffer: BufferView) {
    const live = new Set<string>();
    let sender: ReturnType<Session["connect"]> = null;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN || (input.kind === "close" && input.socket === socket))
        continue;
      const tag: Attachment | null = socket.deserializeAttachment();
      if (!tag?.connection || tag.room !== this.id || live.has(tag.connection)) {
        socket.close(1008);
        continue;
      }
      const client = session.connect(tag.seat, buffer(socket), tag.connection, true, tag.chat);
      if (!client) {
        socket.close(1008);
        continue;
      }
      live.add(tag.connection);
      if (input.kind === "message" && socket === input.socket) sender = client;
    }
    return { sender, live };
  }

  private acceptSeat(session: Session, request: Request, save: RoomSave, buffer: BufferView) {
    const seat = new URL(request.url).pathname.split("/").at(-1)!;
    const token = protocol(request);
    const lobby = new LobbyService(presentation, () => {}, this.id);
    lobby.restore(save.lobby);
    if (!lobby.authorize(this.id, seat, token)) return;
    const [client, socket] = Object.values(new WebSocketPair());
    const chat = offersRoomChat(request.headers.get("Sec-WebSocket-Protocol"));
    const tag: Attachment = { room: this.id, seat, connection: crypto.randomUUID(), chat };
    if (!session.connect(seat, buffer(socket), tag.connection, false, chat)) return;
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment(tag);
    return upgrade(client, token);
  }

  private async ensureAlarm(save: RoomSave) {
    const at = nextAlarm(save);
    if (at !== null && at !== (await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(at);
  }
}
