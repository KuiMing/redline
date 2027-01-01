import { readFileSync } from "node:fs";
import { presentation } from "../../../apps/local/backend.ts";
import { candidates } from "../../../packages/ai/index.ts";
import { apply } from "../../../packages/engine/dispatch.ts";
import { Game } from "../../../packages/engine/game.ts";
import { Card } from "../../../packages/engine/models.ts";
import { Session } from "../../../packages/room/session.ts";

type Input = {
  projections: Record<string, unknown>[];
  runs: { name: string; ticks: number }[];
  answers: number[][];
};

function resource(name: string) {
  const type = name === "追隨者" ? "propaganda" : "money";
  return new Card(name, type, { [type]: 1 });
}

function fixture(name: string) {
  // A deferred Mongol base prevents any random opening event before setup.
  const game = new Game([["red", "Red"], ["a", "A"]], "sample_53", { red: "red_army", a: "mongol" });
  if (game.game_phase !== "base_selection") throw new Error("Unexpected opening phase");
  const [red, other] = game.players;
  other.base = "烏蘭巴托";
  other.organizations = { 烏蘭巴托: 1 };
  game.pending_base_choices = {};
  game.game_phase = "main";
  game.current_event = { name: "Idle", type: "idle" };
  game.current_player_index = game.round_start_player_index = 0;
  game.ai_red_army_player_id = red.id;
  game.purchase_area = [];
  game.purchase_deck.draw_pile = [];
  for (const p of game.players) {
    p.moves_left = 0;
    p.resources = { money: 0, propaganda: 0 };
    p.hand = [];
    p.deck.draw_pile = Array.from({ length: 6 }, () => resource("追隨者"));
    p.deck.discard_pile = [];
  }
  if (["handoff", "budget", "refresh", "discard", "optional"].includes(name)) {
    red.hand = ["追隨者", "樂捐者", "追隨者"].map(resource);
  }
  if (["handoff", "budget", "refresh"].includes(name)) game.turn_log.red_army_action_count = 1;
  if (name === "handoff") game.turn_phase = "event";
  if (name === "fallback") Object.assign(game.static_purchase_supply, { 內鬥: 0, 分神: 0 });
  if (name === "security" || name === "blocked") other.organizations.天津 = 1;
  if (name === "security") red.hand = [resource("追隨者")];
  if (name === "reaction") other.hand = [new Card("爆料黑幕", "action")];
  if (name === "discard") game._apply_event_effect_discard_self(red, 2, "failure");
  if (name === "optional") game._activated_faction_action(red, "中紀委", {});
  if (game.pending_choice) game.pending_choice.choice_id = "ch1";
  return game;
}

function trace({ name, ticks }: Input["runs"][number]) {
  const room = new Session(fixture(name), presentation, () => {});
  const attempts: unknown[] = [];
  // Observe real dispatch, including rejected alternatives, without replacing the AI loop.
  const submit = room["submit"].bind(room);
  let rejectOnce = name === "refresh";
  room["submit"] = (id, action, timeout) => {
    const error = name === "budget" || rejectOnce ? "test rejection" : submit(id, action, timeout);
    rejectOnce = false;
    attempts.push({ ...action, result: error || "accepted" });
    return error;
  };
  const now = Date.now;
  try {
    return Array.from({ length: ticks }, () => {
      if (room.game.pending_choice?.player_id === "red") room.game.pending_choice.choice_id = "ch1";
      const deadline = room.deadline;
      if (deadline?.kind === "ai") {
        Date.now = () => deadline.at;
        room.fire(deadline);
      }
      const game = room.game;
      const red = game.players[0];
      return {
        attempts: attempts.splice(0), actor: game.current_player().id, phase: game.turn_phase,
        hand: red.hand.map((card) => card.name), resources: red.resources,
        used: game.turn_log.red_army_action_count, pending: game.pending_choice?.player_id ?? null,
        choice: game.pending_choice?.choice_key ?? null, organizations: game.players[1].organizations,
        stalled: game.ai_red_army_status.state === "stalled",
      };
    });
  } finally {
    Date.now = now;
    room.dispose();
  }
}

function pacing(acknowledge: boolean) {
  const now = Date.now;
  let time = 0;
  Date.now = () => time;
  try {
    const room = new Session(fixture("handoff"), presentation, () => {});
    const display = room.connect("a", () => {})!;
    display.message({ action: "ai_public_hold", enabled: true });
    const events: string[] = [];
    while (room.deadline && events.length < 10) {
      if (room.deadline.kind === "ack" && acknowledge) {
        time += 200;
        display.message({ action: "ack_ai_red_army" });
      }
      const next = room.deadline;
      if (!next) break;
      time = Math.max(time, next.at);
      room.fire(next);
      const ack = room.game.ai_red_army_ack;
      const state = ack && !ack.released ? "hold" : room.game.current_player().id;
      events.push(`${time}:${state}`);
    }
    room.dispose();
    return events.join(" → ");
  } finally {
    Date.now = now;
  }
}

const { projections, runs, answers }: Input = JSON.parse(readFileSync(0, "utf8"));
const { factions, cardPresentation } = presentation;
process.stdout.write(JSON.stringify({
  rankings: projections.map((state) => candidates(state, "red", factions, cardPresentation.cards)),
  traces: runs.map(trace),
  pacing: { ack: pacing(true), timeout: pacing(false) },
  legality: answers.map((index) => {
    const game = fixture("discard");
    const result = apply(game, "red", { action: "resolve_choice", choice_id: "ch1", index });
    return result.error || "accepted";
  }),
}));
