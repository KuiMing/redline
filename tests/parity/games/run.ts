import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtime, startServer } from "../../e2e/local.ts";
import { startWorker } from "../../worker/runtime.ts";
import { play, scenarios } from "./play.ts";

assert.equal(runtime, "node", "Unset REDLINE_E2E: this command starts both runtimes");
const dir = mkdtempSync(join(tmpdir(), "redline-games-"));
console.log("Transcripts:", dir);

async function run(target: "node" | "worker") {
  const server = target === "node" ? await startServer() : await startWorker();
  try {
    assert.equal(new URL(server.url).hostname, "127.0.0.1");
    const info = await fetch(server.url + "/server-info", {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    assert(info.ok);
    assert.equal(info.headers.get("X-Redline-Runtime") === "worker", target === "worker");
    for (const scenario of scenarios) {
      const size = scenario.humans.length + Number(scenario.ai_red_army);
      await play(server.url, scenario, join(dir, `${target}-${size}.jsonl`));
    }
  } finally {
    if ("stop" in server) await server.stop();
    else await server.close();
  }
}

// Independent ports and stores. The real AI clocks run concurrently, without rebuilding assets.
const results = await Promise.allSettled([run("node"), run("worker")]);
for (const result of results) {
  if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
