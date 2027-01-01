import { once } from "node:events";
import { openAsBlob } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { Server, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { getMimeType } from "hono/utils/mime";
import { WebSocket, WebSocketServer } from "ws";
import { offersRoomChat } from "../../packages/protocol/index.ts";

export type Backend = {
  http(method: string, path: string, body: Record<string, unknown>): unknown;
  connect(
    gameId: string,
    playerId: string,
    token: string,
    send: (data: unknown) => void,
    chat: boolean,
  ): { message(data: unknown): void; close(): void } | null;
};

const loopback = "127.0.0.1";
const maxInputBytes = 64 * 1024;
const staticRoot = fileURLToPath(new URL("../../static/", import.meta.url));
const leafletRoot = fileURLToPath(new URL(".", import.meta.resolve("leaflet")));
const leafletFiles = new Set([
  "leaflet.js",
  "leaflet.css",
  "images/layers.png",
  "images/layers-2x.png",
  "images/marker-icon.png",
  "images/marker-icon-2x.png",
  "images/marker-shadow.png",
]);

function isLocal(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  const port = request.socket.localPort;
  if (!host || request.headersDistinct.host?.length !== 1) return false;
  const authority = host.toLowerCase();
  const validHost = [loopback, "localhost"].some(
    (name) => authority === `${name}:${port}` || (port === 80 && authority === name),
  );
  return validHost && (origin === undefined || origin === `http://${authority}`);
}

// Check the original target before URL parsing can normalize away dot segments.
function validPath(target: string): boolean {
  try {
    const path = decodeURI(target.split("?", 1)[0]);
    return path.startsWith("/") && !/\/\.|\/\/|[\\%#\x00-\x1f]/.test(path);
  } catch {
    return false;
  }
}

function byteRange(header: string, size: number): [number, number] | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

async function asset(c: Context, name: string, root = staticRoot) {
  const file = await realpath(join(root, name)).catch(() => null);
  if (!file?.startsWith(root) || !(await stat(file)).isFile()) return c.notFound();
  if (name === "index.html") {
    c.header("Cache-Control", "no-store, no-cache, must-revalidate");
    c.header("Pragma", "no-cache");
  }
  let body = await openAsBlob(file);
  // Keep the shared HTML unchanged for Python. Serve the same Leaflet release
  // locally so towns, game overlays and map commands work without the CDN.
  if (name === "index.html" || name === "leaflet_game_map.html") {
    body = new Blob([(await body.text()).replaceAll("https://unpkg.com/leaflet@1.9.4/dist/", "/leaflet/")]);
  }
  const range = c.req.header("Range");
  c.header("Accept-Ranges", "bytes");
  if (range) {
    const bytes = byteRange(range, body.size);
    if (!bytes) return c.body(null, 416, { "Content-Range": `bytes */${body.size}` });
    const [start, end] = bytes;
    c.header("Content-Range", `bytes ${start}-${end}/${body.size}`);
    body = body.slice(start, end + 1);
  }
  c.header("Content-Length", String(body.size));
  const type = file.endsWith(".m4a") ? "audio/mp4" : getMimeType(file);
  c.header("Content-Type", type ?? "application/octet-stream");
  return c.newResponse(c.req.method === "HEAD" ? null : body, range ? 206 : 200);
}

function parseObject(input: string | Buffer): Record<string, unknown> | null {
  try {
    const text = typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input);
    const data = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

async function readBody(request: IncomingMessage) {
  if (Number(request.headers["content-length"]) > maxInputBytes) return 413;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxInputBytes) return 413;
    chunks.push(chunk);
  }
  return size ? parseObject(Buffer.concat(chunks)) : {};
}

function httpHandler(backend: Backend) {
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.onError((_, c) => c.json({ error: "Internal server error" }, 500));
  app.get("/", (c) => asset(c, "index.html"));
  app.get("/map-test", (c) => asset(c, "map_test.html"));
  app.get("/leaflet/*", (c) => {
    const name = c.req.path.slice("/leaflet/".length);
    return leafletFiles.has(name) ? asset(c, name, leafletRoot) : c.notFound();
  });
  app.get("/static/*", (c) => asset(c, c.req.path.slice("/static/".length)));
  app.get("/new-game", (c) => {
    c.header("Cache-Control", "no-store");
    return c.redirect("/?new_game=1", 303);
  });
  app.get("/server-info", (c) => {
    const { origin, hostname } = new URL(c.req.url);
    return c.json({ base_url: origin, lan_ip: hostname, port: c.env.incoming.socket.localPort });
  });
  app.on(["GET", "POST"], "*", async (c) => {
    const { method, path } = c.req;
    if (method === "HEAD") return c.notFound();
    const body = method === "POST" ? await readBody(c.env.incoming) : {};
    if (body === 413) return c.json({ error: "Request too large" }, 413);
    if (!body) return c.json({ error: "Expected a JSON object" }, 400);
    c.header("Cache-Control", "no-store");
    const result = backend.http(method, path, body);
    return result === undefined ? c.notFound() : c.json(result);
  });
  return getRequestListener(app.fetch, { overrideGlobalObjects: false });
}

function connect(socket: WebSocket, backend: Backend, gameId: string, playerId: string, chat: boolean) {
  socket.on("error", () => socket.close(1011));
  // The backend may push the initial view synchronously. Don't release it until authenticated.
  let pending: unknown[] | undefined = [];
  const send = (data: unknown) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (pending) {
      pending.push(data);
      return;
    }
    try {
      socket.send(JSON.stringify(data));
    } catch {
      socket.close(1011);
    }
  };
  try {
    // ws negotiates the first offered subprotocol, as required by the browser and MCP.
    const connection = socket.protocol && backend.connect(gameId, playerId, socket.protocol, send, chat);
    if (!connection) {
      socket.send(JSON.stringify({ error: "Resume authentication failed" }));
      socket.close(1008);
      return;
    }
    socket.once("close", () => {
      try {
        connection.close();
      } catch {
        // A failed cleanup must not take down the other connections.
      }
    });
    const initial = pending;
    pending = undefined;
    initial.forEach(send);
    socket.on("message", (raw, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (binary) return socket.close(1003);
      const data = parseObject(raw.toString());
      if (!data) return socket.close(1007);
      try {
        connection.message(data);
      } catch {
        socket.close(1011);
      }
    });
  } catch {
    socket.close(1011);
  }
}

class LocalServer extends Server {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: maxInputBytes });

  constructor(backend: Backend) {
    const handle = httpHandler(backend);
    super((request, response) => {
      if (!isLocal(request)) return response.writeHead(403).end();
      if (!validPath(request.url ?? "")) return response.writeHead(400).end();
      return handle(request, response);
    });
    this.on("upgrade", (request, socket, head) => {
      const path = request.url?.split("?", 1)[0];
      const match = path?.match(/^\/ws\/([\w-]{1,128})\/([\w-]{1,128})$/);
      if (!isLocal(request) || !match) {
        socket.on("error", () => socket.destroy());
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
        return;
      }
      const chat = offersRoomChat(request.headers["sec-websocket-protocol"]);
      this.sockets.handleUpgrade(request, socket, head, (ws) => connect(ws, backend, match[1], match[2], chat));
    });
  }

  override close(callback?: (err?: Error) => void): this {
    // Node's HTTP shutdown does not close upgraded sockets.
    const drained = once(this.sockets, "close");
    this.sockets.close();
    for (const socket of this.sockets.clients) socket.terminate();
    return super.close(async (error) => {
      await drained;
      callback?.(error);
    });
  }
}

export async function startServer(port: number, backend: Backend): Promise<Server> {
  const server = new LocalServer(backend);
  server.listen(port, loopback);
  await once(server, "listening");
  return server;
}
