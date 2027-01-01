import { restore, snapshot } from "../../../packages/engine/snapshot.ts";
import { RecordedRandom } from "../../replay/recorded-random.ts";
import { runScenario, scenarios } from "../../replay/scenarios.ts";

function capture(name: keyof typeof scenarios, reload: boolean) {
  const rng = new RecordedRandom(name);
  const steps: unknown[] = [];
  runScenario(name, rng, (game, label, extra) => {
    const states = Object.fromEntries([...game.players.map(p => p.id), null].map(id => {
      const view = structuredClone(game.state(id));
      Reflect.deleteProperty(view, "id");
      if (view.pending_choice) delete view.pending_choice.choice_id;
      return [id ?? "__public__", view];
    }));
    steps.push({ label, extra: structuredClone(extra), states });
    return reload ? restore(JSON.parse(JSON.stringify(snapshot(game))), rng) : game;
  });
  rng.assertConsumed();
  return steps;
}

for (const name of Object.keys(scenarios) as (keyof typeof scenarios)[]) {
  for (const reload of [false, true]) {
    console.log(JSON.stringify({ name, reload, steps: capture(name, reload) }));
  }
}
