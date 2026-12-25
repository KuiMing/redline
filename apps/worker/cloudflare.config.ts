import { unstable_readConfig } from "wrangler";

// Use the same runtime, bindings and limits as the local Worker.
const config = unstable_readConfig({ config: "wrangler.jsonc" });
const name = "redline";
const assets = config.assets!;

export default {
  worker: {
    name,
    entrypoint: config.main,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    workersDev: true,
    previewUrls: config.preview_urls,
    observability: { enabled: config.observability?.enabled },
    exports: config.exports,
    assets: {
      htmlHandling: assets.html_handling,
      runWorkerFirst: assets.run_worker_first,
    },
    env: {
      [assets.binding!]: { type: "assets" },
      ...Object.fromEntries(
        config.durable_objects.bindings.map(({ name: binding, class_name }) => [
          binding,
          { type: "durable-object", worker: name, exportName: class_name },
        ]),
      ),
      ...Object.fromEntries(
        config.ratelimits.map(({ name, namespace_id, simple }) => [
          name,
          { type: "rate-limit", namespace: namespace_id, simple },
        ]),
      ),
    },
  },
};
