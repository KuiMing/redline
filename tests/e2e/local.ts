import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type Page, type WebSocketRoute } from "playwright";

const host = "127.0.0.1";
const evidence = mkdtempSync(join(tmpdir(), "redline-e2e-"));
console.info(`Local E2E evidence: ${evidence}`);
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

export async function startServer() {
  const port = await availablePort();
  const url = `http://${host}:${port}`;
  const args = ["--import", "tsx", "apps/local/main.ts"];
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
    writeFileSync(join(evidence, "requests.log"), requests.join("\n") + "\n");
  }
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && server.exitCode === null && !server.signalCode) {
      const response = await fetch(`${url}/server-info`, { signal: AbortSignal.timeout(1000) }).catch(
        () => null,
      );
      if (response) {
        const info = await response.json();
        if (!response.ok || info.port !== port || info.base_url !== url)
          throw new Error("Wrong /server-info response");
        writeFileSync(
          join(evidence, "server.log"),
          [
            `${process.version} node ${args.join(" ")}`,
            `pid=${server.pid} ${url}`,
            `GET /server-info ${response.status}`,
          ].join("\n") + "\n",
        );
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
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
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
  context.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith("/static/")) {
      requests.push(
        `${response.request().method()} ${pathname.replace(/^\/lobby\/.+/, "/lobby/:room")} ${response.status()}`,
      );
    }
  });
  const page = await context.newPage();
  page.on("websocket", (socket) => {
    if (socket.url().startsWith(`${url.replace("http:", "ws:")}/ws/`)) requests.push("WS /ws/:room/:seat");
  });
  await page.goto(url);
  await page.locator("#startFlow").waitFor();
  return page;
}

export function result(name: string, state: string) {
  appendFileSync(join(evidence, "results.log"), `${state}: ${name}\n`);
}

export function screenshot(page: Page, name: string) {
  return page.screenshot({ path: join(evidence, `${name}.png`) });
}
