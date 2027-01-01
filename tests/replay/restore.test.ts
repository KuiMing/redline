import { test } from "vitest";
import { restore, snapshot } from "../../packages/engine/snapshot.ts";
import { scenarioNames, verifyReplay } from "./replay.ts";

test.each(scenarioNames)("%s: restoring at every checkpoint matches Python", (scenario) => {
  verifyReplay(scenario, (game, rng) => restore(JSON.parse(JSON.stringify(snapshot(game))), rng));
});
