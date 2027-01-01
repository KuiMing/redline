import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { presentation as local } from "../local/backend.ts";
import { presentation, serveAssets } from "./assets.ts";

const publicRoot = join(import.meta.dirname, "dist/public");
const origin = "https://play.example";
const etag = '"version"';
const content = "0123456789";

// Like ASSETS, this binding streams a full file without a size header or native Range support.
async function file(request: Request) {
  const headers = { ETag: etag, "Cache-Control": "public, max-age=0, must-revalidate" };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : content, { headers });
}

function get(path: string, headers = {}, method = "GET") {
  return serveAssets(new Request(origin + path, { method, headers }), { fetch: file });
}

it("builds the page dependencies and game art without publishing inputs or design metadata", async () => {
  expect(presentation).toEqual(local);
  expect((await readdir(publicRoot)).sort()).toEqual(["leaflet", "static"]);
  const files = await readdir(publicRoot, { recursive: true });
  for (const path of files) expect(path).not.toMatch(/(^|\/)\.|\.(json|csv|map|md|ts|py)$/i);
  for (const page of ["index.html", "leaflet_game_map.html", "leaflet_full_map.html"]) {
    const html = await readFile(join(publicRoot, "static", page), "utf8");
    if (page === "index.html") {
      expect(html).toContain('<html data-runtime="worker">');
      expect(html).not.toMatch(/lanInfoField|lanUrl|copyLanUrl|區網|Wi-Fi/);
    }
    expect(html).toContain("/leaflet/leaflet.js");
    expect(html).not.toContain("unpkg.com/leaflet");
    for (const [, resource] of html.matchAll(/(?:src|href)="\/((?:static|leaflet)\/[^"?]+)/g)) {
      expect(files, page).toContain(resource);
    }
  }
  for (const path of [
    "leaflet/images/layers-2x.png",
    "static/card-art-half-height/actions/宣傳家.png",
    "static/card-art/support/17_紅軍奧援_起始牌.png",
    "static/card-art/events/一帶一路 南洋.png",
    "static/card-art/era/[香港]香港人被自殺.png",
    "static/victory-art/red_army_triumph.png",
  ]) {
    expect(files).toContain(path);
  }
  expect(files).not.toContain("leaflet/leaflet-src.js");
});

it("keeps both index URLs fresh and preserves conditional requests for versioned assets", async () => {
  for (const path of ["/?new_game=1", "/static/index.html"]) {
    const response = await get(path, { "If-None-Match": etag });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
  }
  const path = "/static/app.js?v=1";
  const js = await get(path);
  expect(js.headers.get("cache-control")).toContain("must-revalidate");
  expect(js.headers.get("etag")).toBe(etag);
  expect((await get(path, { "If-None-Match": etag })).status).toBe(304);
});

it("serves HEAD and exact closed, open, suffix and clamped byte ranges", async () => {
  const head = await get("/map-test", {}, "HEAD");
  expect(head.headers.get("accept-ranges")).toBe("bytes");
  expect(head.headers.get("content-length")).toBe("10");
  expect(head.body).toBeNull();
  for (const [range, interval, expected] of [
    ["bytes=0-0", "0-0", "0"],
    ["bytes=6-", "6-9", "6789"],
    ["bytes=-2", "8-9", "89"],
    ["bytes=8-15", "8-9", "89"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await get("/static/index.html", { Range: range }, method);
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe(`bytes ${interval}/10`);
      expect(response.headers.get("content-length")).toBe(String(expected.length));
      expect(await response.text()).toBe(method === "GET" ? expected : "");
    }
  }
});

it("reports the full size for malformed, multiple or unsatisfiable ranges", async () => {
  for (const range of ["bytes=10-", "bytes=5-1", "bytes=-0", "bytes=-", "bytes=0-1,3-4", "items=1-2"]) {
    const response = await get("/", { Range: range });
    expect(response.status, range).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */10");
    expect(response.body).toBeNull();
  }
});

it("reports the request origin, not forwarded headers, and keeps data responses uncached", async () => {
  const info = await get("/server-info", { "X-Forwarded-Host": "other.example" });
  expect(await info.json()).toEqual({ base_url: origin, lan_ip: "play.example", port: 443 });
  const head = await get("/card-presentation?v=1", {}, "HEAD");
  expect(head.status).toBe(200);
  expect(head.headers.get("cache-control")).toBe("no-store");
  expect(head.headers.get("content-type")).toContain("application/json");
  expect(head.body).toBeNull();
});

it("does not send unknown routes, unsafe paths or other methods to ASSETS", async () => {
  const fetch = vi.fn(file);
  for (const path of [
    "/presentation.json",
    "/data/map.json",
    "/static/.env",
    "/static/..%2Fsecret",
    "/leaflet/%zz",
  ]) {
    expect((await serveAssets(new Request(origin + path), { fetch })).status, path).toBe(404);
  }
  expect((await serveAssets(new Request(origin, { method: "POST" }), { fetch })).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
