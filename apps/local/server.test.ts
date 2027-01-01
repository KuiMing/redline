import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { startServer, type Backend } from "./server.ts";

async function setup() {
  const http = vi.fn<Backend["http"]>();
  const connect = vi.fn<Backend["connect"]>();
  const server = await startServer(0, { http, connect });
  onTestFinished(async () => {
    if (server.listening) await server[Symbol.asyncDispose]();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const { port } = address;
  const origin = `http://127.0.0.1:${port}`;
  const ws = `ws://127.0.0.1:${port}/ws/room-1/player_2`;
  return { http, connect, server, port, origin, ws };
}

// fetch normalizes dot segments and can rewrite the Host header.
async function raw(port: number, path: string, headers: Record<string, string> = {}, chunks?: string[]) {
  const req = request({ host: "127.0.0.1", port, path, headers, method: chunks ? "POST" : "GET" });
  const response = once(req, "response");
  for (const chunk of chunks ?? []) req.write(chunk);
  req.end();
  const [res] = (await response) as [IncomingMessage];
  return { status: res.statusCode, body: await text(res) };
}

async function message(socket: WebSocket) {
  const [data] = await once(socket, "message");
  return JSON.parse(data.toString());
}

it("binds only IPv4 loopback, reports the assigned port and leaves occupied ports alone", async () => {
  const { server, port, origin, http, connect } = await setup();
  expect(server.address()).toMatchObject({ address: "127.0.0.1", port });
  expect(port).toBeGreaterThan(0);
  await expect(startServer(port, { http, connect })).rejects.toMatchObject({ code: "EADDRINUSE" });
  await expect(startServer(-1, { http, connect })).rejects.toMatchObject({ code: "ERR_SOCKET_BAD_PORT" });
  const info = await fetch(`${origin}/server-info`, {
    headers: { "X-Forwarded-Host": "remote.invalid", "X-Forwarded-Proto": "https" },
  });
  expect(await info.json()).toEqual({ base_url: origin, lan_ip: "127.0.0.1", port });
  const local = await raw(port, "/server-info", { Host: `localhost:${port}` });
  expect(JSON.parse(local.body).base_url).toBe(`http://localhost:${port}`);
  expect(http).not.toHaveBeenCalled();
});

it("serves the existing UI, versioned and Unicode assets, and restart redirect", async () => {
  const { origin, http } = await setup();
  const page = await fetch(`${origin}/?new_game=1`);
  expect(page.headers.get("cache-control")).toContain("no-store");
  const html = await page.text();
  expect(html).toContain("/static/app.js");
  expect(html).toContain("/leaflet/leaflet.js");
  expect(html).not.toContain("unpkg.com/leaflet");
  expect((await fetch(origin + "/leaflet/leaflet-src.js")).status).toBe(404);
  const redirect = await fetch(`${origin}/new-game`, { redirect: "manual" });
  expect(redirect.status).toBe(303);
  expect(redirect.headers.get("location")).toBe("/?new_game=1");
  for (const [path, type] of [
    ["/map-test", "text/html"],
    ["/leaflet/leaflet.js", "javascript"],
    ["/leaflet/leaflet.css", "text/css"],
    ["/static/app.js?v=1", "javascript"],
    ["/static/card-art/actions/宣傳家.png", "image/png"],
    ["/static/audio/redline-theme.m4a", "audio/mp4"],
  ]) {
    const asset = await fetch(origin + path, { method: "HEAD" });
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain(type);
    expect(Number(asset.headers.get("content-length"))).toBeGreaterThan(0);
  }
  expect((await fetch(`${origin}/static/missing`)).status).toBe(404);
  expect(http).not.toHaveBeenCalled();
});

it("serves exact byte ranges and rejects malformed or unsatisfiable ranges", async () => {
  const { origin } = await setup();
  const range = (value: string) => fetch(`${origin}/static/index.html`, { headers: { Range: value } });
  const first = await range("bytes=0-0");
  expect(first.status).toBe(206);
  expect(first.headers.get("content-range")).toMatch(/^bytes 0-0\/\d+$/);
  expect(await first.text()).toBe("<");
  expect((await (await range("bytes=-5")).arrayBuffer()).byteLength).toBe(5);
  for (const value of ["bytes=10-5", "bytes=999999-999999", "bytes=foo-123"]) {
    const invalid = await range(value);
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toMatch(/^bytes \*\/\d+$/);
  }
});

it("rejects unsafe or malformed paths before routing or filesystem access", async () => {
  const { port, http } = await setup();
  for (const path of [
    "/static/../server-info",
    "/static/%2E%2E/server/main.py",
    "/static/..%2Fpackage.json",
    "/static/%252e%252e%252fTODO.md",
    "/static/..%5cTODO.md",
    "/static/%00",
    "/static/%zz",
    "//remote.invalid/path",
    "http://remote.invalid/server-info",
  ]) {
    expect((await raw(port, path)).status, path).toBe(400);
  }
  expect(http).not.toHaveBeenCalled();
});

it("delegates JSON GET and POST by path only, including chunked and empty requests", async () => {
  const { origin, port, http } = await setup();
  http.mockReturnValueOnce(["catalog"]).mockReturnValueOnce({ ok: true }).mockReturnValueOnce(null);
  const catalog = await fetch(`${origin}/factions?cache=1`);
  expect(await catalog.json()).toEqual(["catalog"]);
  const lobby = await raw(port, "/join?ignore=1", { Origin: origin }, ['{"name":', '"紅"}']);
  expect(JSON.parse(lobby.body)).toEqual({ ok: true });
  const create = await fetch(`${origin}/create`, { method: "POST" });
  expect(create.headers.get("cache-control")).toContain("no-store");
  expect(await create.json()).toBeNull();
  expect((await fetch(`${origin}/lobby/missing`)).status).toBe(404);
  expect((await fetch(`${origin}/join`, { method: "DELETE" })).status).toBe(404);
  expect(http.mock.calls).toEqual([
    ["GET", "/factions", {}],
    ["POST", "/join", { name: "紅" }],
    ["POST", "/create", {}],
    ["GET", "/lobby/missing", {}],
  ]);
});

it("rejects foreign browser origins and invalid hosts on both transports before authentication", async () => {
  const { http, connect, origin, port, ws } = await setup();
  const invalid: Record<string, string>[] = [
    { Origin: "null" },
    { Origin: `${origin}.invalid` },
    { Origin: `http://localhost:${port}` },
    { Host: `remote.invalid:${port}` },
    { Host: "127.0.0.1:0" },
    { Host: `127.0.0.1:${port}@remote.invalid` },
  ];
  for (const headers of invalid) {
    expect((await raw(port, "/create", headers, ["{}"])).status).toBe(403);
    const socket = new WebSocket(ws, "secret", { headers });
    await expect(once(socket, "open")).rejects.toThrow("Unexpected server response: 403");
  }
  expect(http).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

it("bounds both fixed and chunked input and rejects malformed UTF-8 or non-object JSON", async () => {
  const { origin, port, http } = await setup();
  const post = (body: string | Uint8Array<ArrayBuffer>) => fetch(`${origin}/resume`, { method: "POST", body });
  for (const body of ["[1]", "null", "123", '{"secret":', Uint8Array.of(123, 34, 255, 34, 58, 49, 125)]) {
    const result = await post(body);
    expect(result.status).toBe(400);
    expect(await result.text()).not.toContain("secret");
  }
  const large = JSON.stringify({ name: "紅".repeat(24_000) });
  expect((await post(large)).status).toBe(413);
  expect((await raw(port, "/resume", {}, [large.slice(0, 200), large.slice(200)])).status).toBe(413);
  expect(http).not.toHaveBeenCalled();
});

it("does not expose backend exceptions in HTTP or WebSocket errors", async () => {
  const { http, origin, ws, connect } = await setup();
  const fail = () => {
    throw new Error("private secret");
  };
  http.mockImplementation(fail);
  const response = await fetch(`${origin}/resume`, { method: "POST", body: "{}" });
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("secret");
  connect.mockImplementationOnce(fail).mockReturnValueOnce({ message: fail, close: fail });
  for (const send of [false, true]) {
    const socket = new WebSocket(ws, "secret");
    const received = vi.fn();
    socket.on("message", received);
    const closed = once(socket, "close");
    if (send) {
      await once(socket, "open");
      socket.send("{}");
    }
    const [code, reason] = await closed;
    expect(code).toBe(1011);
    expect(reason.toString()).toBe("");
    expect(received).not.toHaveBeenCalled();
  }
});

it("uses the first protocol and keeps same-seat browser, map and MCP connections independent", async () => {
  const { origin, ws, connect, server } = await setup();
  const close = vi.fn();
  connect.mockImplementation((gameId, playerId, token, send) => {
    send({ gameId, playerId });
    return { message: (data) => send({ data }), close: () => close(token) };
  });
  const page = new WebSocket(ws, ["first", "ignored", "redline.chat.v1"], { origin });
  const map = new WebSocket(ws, "first", { origin });
  const mcp = new WebSocket(ws, "mcp");
  const initial = await Promise.all([page, map, mcp].map(message));
  expect(initial).toEqual(Array(3).fill({ gameId: "room-1", playerId: "player_2" }));
  expect(page.protocol).toBe("first");
  expect(connect.mock.calls.map(args => args[4]).sort()).toEqual([false, false, true]);
  expect(connect.mock.calls.map((args) => args[2]).sort()).toEqual(["first", "first", "mcp"]);
  const replies = [page, map, mcp].map(message);
  [page, map, mcp].forEach((socket, n) => socket.send(JSON.stringify({ n })));
  expect(await Promise.all(replies)).toEqual([0, 1, 2].map((n) => ({ data: { n } })));
  const replacement = new WebSocket(ws, "first", { origin });
  await message(replacement);
  page.close();
  await once(page, "close");
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  const answer = message(replacement);
  replacement.send('{"ready":true}');
  expect(await answer).toEqual({ data: { ready: true } });
  const disconnected = [replacement, map, mcp].map((socket) => once(socket, "close"));
  await server[Symbol.asyncDispose]();
  expect(close).toHaveBeenCalledTimes(4);
  await Promise.all(disconnected);
});

it("isolates a failed broadcast and keeps the replacement socket live", async () => {
  const { ws, connect } = await setup();
  const closed = vi.fn();
  connect.mockImplementation((_game, _seat, token) => ({ message: vi.fn(), close: () => closed(token) }));
  const old = new WebSocket(ws, "old");
  await once(old, "open");
  const live = new WebSocket(ws, "replacement");
  await once(live, "open");
  const failure = once(old, "close");
  const view = message(live);
  const send = vi.spyOn(WebSocket.prototype, "send").mockImplementationOnce(() => { throw new Error("disconnected"); });
  try {
    for (const [, , , publish] of connect.mock.calls) publish({ revision: 1 });
  } finally {
    send.mockRestore();
  }
  expect((await failure)[0]).toBe(1011);
  expect(await view).toEqual({ revision: 1 });
  await vi.waitFor(() => expect(closed.mock.calls).toEqual([["old"]]));
  live.close();
});

it("rejects invalid socket paths and never forwards private data on failed or missing authentication", async () => {
  const { ws, connect } = await setup();
  for (const suffix of ["/extra", "%2Fhidden", "x".repeat(129)]) {
    const socket = new WebSocket(ws + suffix, "secret");
    await expect(once(socket, "open")).rejects.toThrow("Unexpected server response: 403");
  }
  connect.mockImplementation((_game, _player, _token, send) => {
    send({ hand: ["private"] });
    return null;
  });
  for (const protocols of [[], ["invalid", "secret"]]) {
    const socket = new WebSocket(`${ws}?resume_token=secret`, protocols);
    const received: string[] = [];
    socket.on("message", (data) => received.push(data.toString()));
    const [code] = await once(socket, "close");
    expect(code).toBe(1008);
    expect(received.map((data) => JSON.parse(data))).toEqual([{ error: "Resume authentication failed" }]);
  }
  expect(connect).toHaveBeenCalledExactlyOnceWith("room-1", "player_2", "invalid", expect.any(Function), false);
});

it.each([
  ["malformed", "{", 1007],
  ["non-object", "[]", 1007],
  ["binary", Buffer.from("{}"), 1003],
  ["oversized", "x".repeat(65_537), 1009],
] as const)("closes on %s input without forwarding the frame", async (_, data, expected) => {
  const { ws, connect } = await setup();
  const connection = { message: vi.fn(), close: vi.fn() };
  connect.mockReturnValue(connection);
  const socket = new WebSocket(ws, "secret");
  await once(socket, "open");
  socket.send(data);
  const [code] = await once(socket, "close");
  expect(code).toBe(expected);
  expect(connection.message).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(connection.close).toHaveBeenCalledTimes(1));
});
