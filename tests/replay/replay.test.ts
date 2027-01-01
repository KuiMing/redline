import { test } from "vitest";
import { scenarioNames, verifyReplay } from "./replay.ts";

test.each(scenarioNames)("%s: continuous play matches Python", (scenario) => {
  verifyReplay(scenario);
});
