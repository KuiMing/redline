/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import { createTtlMs, validCreateId } from "../../packages/room/lobby.ts";
import { directory, listingPattern, type RoomDirectory } from "./directory.ts";
import { serveAssets } from "./assets.ts";
import { RoomDO, denySocket, maxBytes, type Payload } from "./room.ts";

export { RoomDO };
export { RoomDirectory } from "./directory.ts";

interface Env {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace<RoomDO>;
  CREATES: DurableObjectNamespace<CreateReceipt>;
  DIRECTORY: DurableObjectNamespace<RoomDirectory>;
  REQUESTS: RateLimit;
  CREATIONS: RateLimit;
  MESSAGES: RateLimit;
}

// A retry key is private and short-lived. It must not double as a public room
// ID: after expiry the same key may create a *different* room, even if the
// previous game is still running. Never store host credentials here.
type Receipt = { room: string; expires: number };
export class CreateReceipt extends DurableObject<Env> {
  async allocate(): Promise<Receipt> {
    const storage = this.ctx.storage;
    return storage.transaction(async (tx) => {
      const current = await tx.get<Receipt>("receipt");
      const now = Date.now();
      if (current && current.expires > now) return current;
      const next = { room: this.env.ROOMS.newUniqueId().toString(), expires: now + createTtlMs };
      await tx.put("receipt", next);
      await tx.setAlarm(next.expires);
      return next;
    });
  }

  async alarm() {
    const storage = this.ctx.storage;
    const current = await storage.get<Receipt>("receipt");
    if (current && current.expires > Date.now()) return storage.setAlarm(current.expires);
    await storage.deleteAll();
  }
}

async function readBody(request: Request): Promise<Payload | 400 | 413> {
  if (Number(request.headers.get("content-length")) > maxBytes) return 413;
  if (!request.body) return {};
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return 413;
      }
      text += decoder.decode(value, { stream: true });
    }
    if (!size) return {};
    const body = JSON.parse(text + decoder.decode());
    return body && typeof body === "object" && !Array.isArray(body) ? body : 400;
  } catch {
    return 400;
  }
}

function roomId(env: Env, id: unknown) {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return null;
  try {
    return env.ROOMS.idFromString(id);
  } catch {
    return null;
  }
}

const commands = new Set([
  "/create",
  "/join",
  "/leave",
  "/kick",
  "/listing",
  "/resume",
  "/choose-faction",
  "/ready",
  "/ai-red-army",
  "/market-mode",
  "/start",
]);
const app = new Hono<{ Bindings: Env }>();
app.onError((_, c) => c.json({ error: "Room unavailable" }, 503, { "Cache-Control": "no-store" }));
app.all("*", async (c) => {
  const { env } = c;
  const request = c.req.raw;
  const url = new URL(request.url);
  const { pathname: path, hostname, protocol } = url;
  const origin = request.headers.get("Origin");
  const local = protocol === "http:" && (hostname === "127.0.0.1" || hostname === "localhost");
  if ((!local && protocol !== "https:") || (origin !== null && origin !== url.origin)) {
    return c.body(null, 403);
  }

  const get = request.method === "GET";
  const lobby = get && /^\/lobby\/([\w-]{1,128})$/.exec(path);
  const ws = get && /^\/ws\/([\w-]{1,128})\/([\w-]{1,128})$/.exec(path);
  const command = request.method === "POST" && commands.has(path);
  const list = get && (path === "/rooms" || path === "/rooms/ws");
  if (!list && !command && !lobby && !ws) {
    if (request.headers.has("Upgrade") || (!get && request.method !== "HEAD")) return c.notFound();
    const result = await serveAssets(request, env.ASSETS);
    if (path === "/server-info") result.headers.set("X-Redline-Runtime", "worker");
    return result;
  }
  const key = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !(await env.REQUESTS.limit({ key })).success ||
    (path === "/create" && !(await env.CREATIONS.limit({ key })).success)
  ) {
    return c.json({ error: "Too many requests" }, 429, { "Cache-Control": "no-store" });
  }
  if (list) {
    const upgrade = request.headers.get("Upgrade")?.toLowerCase();
    if (path === "/rooms/ws") {
      if (upgrade !== "websocket" || origin !== url.origin || url.search) return c.body(null, 400);
      return directory(env).fetch(request);
    }
    c.header("Cache-Control", "no-store");
    const cursor = url.searchParams.get("cursor");
    if (upgrade || (cursor !== null && (!/^\d{1,15}:/.test(cursor) ||
        !listingPattern.test(cursor.slice(cursor.indexOf(":") + 1))))) {
      return c.json({ error: "Invalid directory request" }, 400);
    }
    return c.json(await directory(env).list(cursor));
  }
  if (ws) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket" || url.search) return c.body(null, 400);
    const id = roomId(env, ws[1]);
    return id ? env.ROOMS.get(id).fetch(request) : denySocket(request);
  }

  c.header("Cache-Control", "no-store");
  const body = command ? await readBody(request) : {};
  if (body === 413) return c.json({ error: "Request too large" }, 413);
  if (body === 400) return c.json({ error: "Expected a JSON object" }, 400);
  let id: DurableObjectId | null;
  let expires: number | undefined;
  if (path === "/join" && "listing_id" in body) {
    if (typeof body.listing_id !== "string" || !listingPattern.test(body.listing_id) ||
        Object.keys(body).some(k => !["listing_id", "name", "device_id", "join_request_id"].includes(k))) {
      return c.json({ error: "Invalid public join" }, 400);
    }
    const id = roomId(env, await directory(env).resolve(body.listing_id));
    if (!id) return c.json({ error: "Listing unavailable" });
    return c.json(await env.ROOMS.get(id).command("/join-public", body));
  }
  if (path === "/create") {
    const retry = body.create_request_id;
    if (retry == null) {
      id = env.ROOMS.newUniqueId();
    } else {
      if (!validCreateId(retry)) {
        return c.json({ error: "Invalid create request id" });
      }
      const receipt = env.CREATES.idFromName(JSON.stringify(retry));
      const allocated = await env.CREATES.get(receipt).allocate();
      expires = allocated.expires;
      id = env.ROOMS.idFromString(allocated.room);
    }
  } else {
    const gameId =
      path === "/resume" && typeof body.game_id === "string" ? body.game_id.trim() : body.game_id;
    id = roomId(env, lobby ? lobby[1] : gameId);
  }
  if (!id) return c.json({ error: "Game not found" });
  return c.json(await env.ROOMS.get(id).command(path, body, expires));
});

export default app;
