import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type Page, type WebSocketRoute } from "playwright";
import type { TestContext } from "vitest";

export const runtime = process.env.REDLINE_E2E === "worker" ? "worker" : "node";
const host = "127.0.0.1";
const evidence = mkdtempSync(join(tmpdir(), "redline-e2e-"));
const requests: string[] = [];

async function availablePort() {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, "listening");
  const address = probe.address();
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  if (!address || typeof address === "string" || address.port < 1024 || address.port === 8000) {
    throw new Error("Expected a free high loopback port distinct from the Bridge");
  }
  return address.port;
}

async function verifyServer(response: Response, url: string, startup: string) {
  const info = (await response.json()) as { port: number; base_url: string };
  if (response.status !== 200 || info.port !== Number(new URL(url).port) || info.base_url !== url) {
    throw new Error("Wrong /server-info response");
  }
  const marker = response.headers.get("X-Redline-Runtime");
  if (runtime === "worker" && marker !== "worker") throw new Error("Missing Worker runtime marker");
  const lines = [startup, `GET /server-info ${response.status}`];
  if (runtime === "worker") lines.push(`X-Redline-Runtime: ${marker}`);
  writeFileSync(join(evidence, "server.log"), lines.join("\n") + "\n");
}

export async function startServer({ reaction = false } = {}) {
  console.info(`Local E2E evidence: ${evidence}`);
  if (runtime === "worker") {
    const { startWorker } = await import("../worker/runtime.ts");
    const server = await startWorker({ reaction });
    try {
      const { origin, hostname, protocol } = new URL(server.url);
      if (protocol !== "http:" || (hostname !== host && hostname !== "localhost")) {
        throw new Error("Expected an isolated loopback Worker");
      }
      const response = await fetch(`${origin}/server-info`, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      await verifyServer(response, origin, `Miniflare ${origin} reaction=${reaction}`);
      return { url: origin, stop: () => server.close() };
    } catch (error) {
      await server.close();
      throw error;
    }
  }

  const port = await availablePort();
  const url = `http://${host}:${port}`;
  const args = ["--import", "tsx"];
  if (reaction) args.push("--import", "./tests/e2e/reaction-deal.ts");
  args.push("apps/local/main.ts");
  const server = spawn(process.execPath, args, {
    env: { ...process.env, HOST: host, PORT: String(port), ENABLE_TEST_ROUTES: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let startup = "";
  const record = (chunk: Buffer) => {
    startup = (startup + chunk.toString()).slice(-4096);
  };
  server.stdout.on("data", record);
  server.stderr.on("data", record);
  const closed = once(server, "close");
  async function stop() {
    if (server.exitCode === null && !server.signalCode) server.kill();
    const force = setTimeout(() => server.kill("SIGKILL"), 3000);
    try {
      await closed;
    } finally {
      clearTimeout(force);
    }
  }
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && server.exitCode === null && !server.signalCode) {
      const response = await fetch(`${url}/server-info`, { signal: AbortSignal.timeout(1000) }).catch(
        () => null,
      );
      if (response) {
        const command = `${process.version} node ${args.join(" ")}`;
        await verifyServer(response, url, `${command}\npid=${server.pid} ${url}`);
        return { url, stop };
      }
      await sleep(100);
    }
    throw new Error(`Node server failed to start: ${startup}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

export function launchBrowser() {
  const release = "/proc/sys/kernel/osrelease";
  const wsl =
    process.env.WSL_DISTRO_NAME ||
    process.env.WSL_INTEROP ||
    (existsSync(release) && /microsoft/i.test(readFileSync(release, "utf8")));
  // Headless Chromium needs no Wayland connection, including under WSL.
  const macChrome =
    !wsl && !existsSync(chromium.executablePath()) && existsSync("/Applications/Google Chrome.app");
  return chromium.launch({ headless: true, channel: macChrome ? "chrome" : undefined });
}

export async function openPage(browser: Browser, url: string, bridge?: (socket: WebSocketRoute) => void) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(15_000);
  // Leave authenticated game and map sockets native. Intercept every other socket before navigation.
  await context.routeWebSocket(
    (target) => target.origin !== url.replace("http:", "ws:"),
    (socket) => {
      if (bridge && socket.url() === "ws://127.0.0.1:8000/ws") bridge(socket);
      else void socket.close();
    },
  );
  await context.route("**/*", (route) => {
    const target = new URL(route.request().url());
    if (target.origin !== url || target.pathname.startsWith("/static/audio/")) return route.abort();
    return route.continue();
  });
  const traffic = (browserTraffic ??= newTraffic());
  context.on("response", (response) => {
    const { origin, pathname } = new URL(response.url());
    if (origin !== url) return;
    if (pathname.startsWith("/static/")) {
      traffic.staticResponses++;
      return;
    }
    const path = pathname.replace(/^\/lobby\/.+/, "/lobby/:room").replace(/^\/ws\/.+/, "/ws/:room/:seat");
    const route = `${response.request().method()} ${path}`;
    traffic.httpResponses[route] = (traffic.httpResponses[route] ?? 0) + 1;
    requests.push(`${route} ${response.status()}`);
  });
  const page = await context.newPage();
  page.on("websocket", (socket) => {
    if (socket.url() === `${url.replace("http:", "ws:")}/rooms/ws`) {
      traffic.directoryConnections++;
      socket.on("framereceived", () => traffic.directoryNotifications++);
      return;
    }
    if (!socket.url().startsWith(`${url.replace("http:", "ws:")}/ws/`)) return;
    requests.push("WS /ws/:room/:seat");
    traffic.wsConnections++;
    socket.on("framesent", () => traffic.inboundMessages++);
    socket.on("framereceived", () => traffic.outboundMessages++);
  });
  await page.goto(url);
  await page.locator("#startFlow").waitFor();
  return page;
}

// Client observations, not billed requests or CPU. Directions are relative to the server.
function newTraffic() {
  return {
    httpResponses: {} as Record<string, number>,
    staticResponses: 0,
    directoryConnections: 0,
    directoryNotifications: 0,
    wsConnections: 0,
    inboundMessages: 0,
    outboundMessages: 0,
    actionToAllSeatsMs: [] as number[],
  };
}

let browserTraffic: ReturnType<typeof newTraffic> | undefined;

export function recordAction(ms: number) {
  browserTraffic?.actionToAllSeatsMs.push(Math.round(ms));
}

export function recordScenario(context: TestContext) {
  const started = performance.now();
  browserTraffic = undefined;
  context.onTestFinished(({ task }) => {
    const state = task.result?.state ?? "unknown";
    const durationMs = Math.round(performance.now() - started);
    const usage = { runtime, name: task.name, state, durationMs, browser: browserTraffic ?? null };
    appendFileSync(join(evidence, "usage.jsonl"), JSON.stringify(usage) + "\n");
    appendFileSync(join(evidence, "results.log"), `${state}: ${task.name}\n`);
    if (requests.length) appendFileSync(join(evidence, "requests.log"), requests.splice(0).join("\n") + "\n");
  });
}

export function screenshot(page: Page, name: string) {
  return page.screenshot({ path: join(evidence, `${name}.png`) });
}
