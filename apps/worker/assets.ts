import map from "../../data/map.json" with { type: "json" };
import geo from "../../data/map_geo_coordinates.v1.json" with { type: "json" };
import coordinates from "../../data/town_coordinates.v1.json" with { type: "json" };
import type { Presentation } from "../../packages/room/presentation.ts";
import built from "./dist/presentation.json" with { type: "json" };

export const presentation = built as Presentation;

const routes = new Map<string, unknown>([
  ["/factions", presentation.factions],
  ["/card-presentation", presentation.cardPresentation],
  ["/map-data", map],
  ["/town-coordinates", coordinates],
  ["/map-geo-coordinates", geo],
]);

function byteRange(header: string, size: number): [number, number] | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

function assetPath(path: string) {
  if (path === "/") return "/static/index.html";
  if (path === "/map-test") return "/static/map_test.html";
  if (!path.startsWith("/static/") && !path.startsWith("/leaflet/")) return null;
  try {
    const decoded = decodeURI(path);
    if (/\/\.|\/\/|[\\%#\x00-\x1f]/.test(decoded)) return null;
    return decoded.split("/").map(encodeURIComponent).join("/");
  } catch {
    return null;
  }
}

export async function serveAssets(
  request: Request,
  assets: { fetch(request: Request): Promise<Response> },
): Promise<Response> {
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET") return new Response(null, { status: 404 });
  const url = new URL(request.url);
  if (url.pathname === "/new-game") {
    return new Response(null, {
      status: 303,
      headers: { Location: "/?new_game=1", "Cache-Control": "no-store" },
    });
  }
  const data =
    url.pathname === "/server-info"
      ? {
          base_url: url.origin,
          lan_ip: url.hostname,
          port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
        }
      : routes.get(url.pathname);
  if (data !== undefined) {
    return new Response(head ? null : JSON.stringify(data), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const path = assetPath(url.pathname);
  if (!path) return new Response(null, { status: 404 });
  url.pathname = path;
  const index = path === "/static/index.html";
  const tag = request.headers.get("If-None-Match");
  const asset = await assets.fetch(
    new Request(url, { headers: tag && !index ? { "If-None-Match": tag } : {} }),
  );
  if (asset.status !== 200) return head ? new Response(null, asset) : asset;
  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  if (index) {
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    headers.set("Pragma", "no-cache");
  }
  if (path.endsWith(".m4a")) headers.set("Content-Type", "audio/mp4");

  // ASSETS ignores Range and can omit Content-Length on HEAD. Stream normal GETs unchanged.
  const range = request.headers.get("Range");
  if (!range && !head) return new Response(asset.body, { headers });
  const body = await asset.blob();
  if (!range) {
    headers.set("Content-Length", String(body.size));
    return new Response(null, { headers });
  }
  const bytes = byteRange(range, body.size);
  if (!bytes) {
    headers.delete("Content-Length");
    headers.set("Content-Range", `bytes */${body.size}`);
    return new Response(null, { status: 416, headers });
  }
  const [start, end] = bytes;
  headers.set("Content-Range", `bytes ${start}-${end}/${body.size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(head ? null : body.slice(start, end + 1), { status: 206, headers });
}
