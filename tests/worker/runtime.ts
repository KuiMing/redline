import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const name = "redline-test";

/** The test process controls workerd; no network route can inspect or seed a room. */
export async function startWorker(options: { reaction?: boolean; interrupted?: boolean } = {}) {
  const { workerOptions } = unstable_getMiniflareWorkerOptions("apps/worker/wrangler.jsonc");
  const dir = await mkdtemp(join(tmpdir(), "redline-worker-"));
  let runtime: Miniflare;
  let url: string;

  async function boot(minify: boolean) {
    const bundle = await build({
      entryPoints: [
        options.interrupted
          ? "tests/worker/interrupted.ts"
          : options.reaction
            ? "tests/e2e/reaction-worker.ts"
            : "apps/worker/index.ts",
      ],
      format: "esm",
      target: "es2023",
      bundle: true,
      external: ["cloudflare:*", "node:*"],
      minify,
      write: false,
    });
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        ...workerOptions,
        modulesRules: undefined,
        host: "127.0.0.1",
        port: 0,
        name,
        modules: true,
        script: bundle.outputFiles[0].text,
        resourcePersistencePath: dir,
        logRequests: false,
        unsafeInspectDurableObjects: true,
      }),
    );
    url = (await runtime.ready).origin;
  }
  async function close() {
    await runtime?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
  try {
    await boot(true);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    get url() {
      return url;
    },
    close,
    async restart(minify = false) {
      await runtime.dispose();
      await boot(minify);
    },
    dispatch(url: string, origin: string) {
      return runtime.dispatchFetch(url, { headers: { Origin: origin } });
    },
    async unusedId() {
      const rooms = await runtime.getDurableObjectNamespace("ROOMS", name);
      return rooms.newUniqueId().toString();
    },
    directoryStorage() {
      return runtime.unsafeGetDurableObjectStorage(name, "RoomDirectory", { name: "public" });
    },
    hibernateDirectory() {
      return runtime.unsafeEvictDurableObject(name, "RoomDirectory", { name: "public", webSockets: "hibernate" });
    },
    storage(id: string) {
      return runtime.unsafeGetDurableObjectStorage(name, "RoomDO", { id });
    },
    hibernate(id: string) {
      return runtime.unsafeEvictDurableObject(name, "RoomDO", { id, webSockets: "hibernate" });
    },
  };
}
