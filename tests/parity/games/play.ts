import assert from "node:assert/strict";
import { on } from "node:events";
import { appendFileSync } from "node:fs";
import { WebSocket } from "ws";
import type { ChoiceView, PlayerView, SeatView } from "../../../packages/protocol/state.ts";

const miao = { faction_id: "miao", base_name: "貴陽" };
const red = { faction_id: "red_army", base_name: "北京" };
const taiwan = { faction_id: "taiwan_green", base_name: "臺北" };
const manchuria = { faction_id: "manchuria", base_name: "東京" };
const mongol = { faction_id: "mongol", base_name: "烏蘭巴托" };
export const scenarios = [
  { ai_red_army: true, market_mode: "sample_53", humans: [miao] },
  { ai_red_army: false, market_mode: "all_cards", humans: [miao, manchuria, red], expected: "P1" },
  { ai_red_army: false, market_mode: "sample_53", humans: [taiwan, manchuria, mongol, red], expected: "red_army" },
];

type Scenario = (typeof scenarios)[number];
type Seat = { game_id: string; player_id: string; resume_token: string };
type View = Omit<PlayerView, "players" | "pending_choice"> & {
  players: (SeatView & { base: string; orgs: Record<string, number> })[];
  pending_choice: (ChoiceView & { min_count: number | null }) | null;
  purchase_area: string[];
  purchase_area_affordable: boolean[];
  faction_action_used: boolean;
  co_winners: string[];
};

// Miao starts in 貴陽. Fill the other three required towns before expanding to nine.
const preferred = ["重慶", "昆明", "長沙", "南寧", "桂林", "成都", "德宏", "西雙版納", "河內"];
const builders = ["組織經驗乙", "宣傳家", "組織經驗丙", "思想家"];

function move(view: View) {
  const choice = view.pending_choice;
  if (choice) {
    assert(choice.choice_id);
    const towns = choice.towns as { town: string }[];
    const town = preferred.find((name) => towns.some((t) => t.town === name));
    let index: number | number[] = town ? towns.findIndex(t => t.town === town) : 0;
    if (choice.type === "multi_card_choice") {
      index = Array.from({ length: choice.min_count ?? choice.count ?? 0 }, (_, i) => i);
    } else if (choice.choice_key === "guess_ability_bottom_card") {
      index = Math.max(0, choice.cards.findIndex(card => ["內鬥", "分神", "樂捐者"].includes(String(card))));
    }
    return { action: "resolve_choice", index, choice_id: choice.choice_id };
  }
  const me = view.players.find(p => p.id === view.current_player_id)!;
  if (me.faction === "miao" && view.turn_phase === "action") {
    const build = me.hand.findIndex(
      (name, i) => builders.includes(name) && (me.hand_action_legality[i] as { playable: boolean }).playable,
    );
    if (build >= 0) return { action: "play_card", index: build, mode: "action" };
    if (me.hand.length && !view.faction_action_used) {
      return { action: "faction_action", name: "民族祭儀", guess: "even" };
    }
    if (me.hand.length) return { action: "play_card", index: 0, mode: "resource" };
    for (const name of builders) {
      const index = view.purchase_area.findIndex((card, i) => card === name && view.purchase_area_affordable[i]);
      if (index >= 0) return { action: "buy_card", index };
    }
  }
  return { action: "advance" };
}

async function startRoom(url: string, { humans, ai_red_army, market_mode }: Scenario) {
  async function post(path: string, body: object) {
    const response = await fetch(url + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    assert(response.ok, `${path}: HTTP ${response.status}`);
    const result = await response.json() as Record<string, string | boolean>;
    assert(!result.error, `${path}: ${result.error}`);
    return result;
  }
  const host = await post("/create", { name: "P1", ai_red_army, market_mode });
  const game_id = host.game_id;
  assert(typeof game_id === "string" && game_id);
  const seats: Seat[] = [];
  for (const [i, faction] of humans.entries()) {
    const seat = i ? await post("/join", { game_id, name: `P${i + 1}` }) : host;
    const player_id = seat.player_id ?? seat.host_id;
    const { resume_token } = seat;
    assert(typeof player_id === "string" && typeof resume_token === "string");
    const auth = { game_id, player_id, resume_token };
    seats.push(auth);
    assert((await post("/choose-faction", { ...auth, ...faction })).success);
    assert((await post("/ready", { ...auth, ready: true })).success);
  }
  assert((await post("/start", seats[0])).success);
  return seats;
}

export async function play(url: string, config: Scenario, file: string) {
  const record = (data: unknown) => appendFileSync(file, JSON.stringify(data) + "\n");
  record({ config });
  const { humans, ai_red_army, market_mode } = config;
  const seats = await startRoom(url, config);
  const { game_id } = seats[0];
  const clients = seats.map((s) => {
    const socket = new WebSocket(`${url.replace("http:", "ws:")}/ws/${game_id}/${s.player_id}`, s.resume_token);
    return { socket, frames: on(socket, "message", { close: ["close"] }) };
  });
  let lastStep = "";
  try {
    for (let rev = 0; rev < 1000; rev++) {
      // Consume one committed frame per seat, including autonomous AI and settlement steps.
      const deadline = setTimeout(() => clients.forEach((c) => c.socket.terminate()), 30_000);
      const views = await Promise.all(
        clients.map(async ({ frames }, i) => {
          const frame = await frames.next();
          assert(!frame.done, `P${i + 1} disconnected before revision ${rev}`);
          const v = JSON.parse(frame.value[0].toString()) as View;
          assert(!v.error, `P${i + 1} revision ${rev}: ${v.error}`);
          assert.equal(v.revision, rev);
          return v;
        }),
      ).finally(() => clearTimeout(deadline));
      const state = views[0];
      const { turn, ai_red_army: ai } = state;
      if (rev === 0) {
        const roster = ai_red_army ? [...humans, red] : humans;
        for (const v of views) {
          assert.equal(v.turn, 1);
          assert.equal(v.game_phase, "main");
          assert.equal(v.market_mode, market_mode);
          assert.equal(v.ai_red_army.enabled, ai_red_army);
          assert.deepEqual(v.players.map(p => ({ faction_id: p.faction, base_name: p.base })), roster);
          assert(v.players.every((p, i) => p.id === (seats[i]?.player_id ?? ai.player_id)));
        }
      }
      const report = ai.public_report as { turn: number; steps: { seq: number; lines: string[] }[] } | undefined;
      const step = report?.steps.at(-1);
      if (report && step && lastStep !== `${report.turn}:${step.seq}`) {
        lastStep = `${report.turn}:${step.seq}`;
        const lines = step.lines.map(line => line.replaceAll(game_id, "[room]"));
        record({ after: rev - 1, aiTurn: report.turn, step: step.seq, lines });
      }
      assert(!["error", "stalled"].includes(ai.status.state), `AI ${ai.status.state} at ${rev}`);
      if (state.game_phase === "finished") {
        const results = views.map((v, i) => ({
          seat: `P${i + 1}`,
          turn: v.turn,
          phase: v.game_phase,
          winner: v.winner,
          co_winners: v.co_winners,
        }));
        const players = state.players.map(({ name, faction, base, orgs }) => ({ name, faction, base, orgs }));
        record({ rev, results, players });
        assert(state.winner === "red_army" || state.winner === "P1");
        if (config.expected) assert.equal(state.winner, config.expected);
        if (ai.enabled) assert(lastStep, "Missing public AI activity");
        if (state.winner === "red_army") assert.equal(turn, 21);
        else {
          assert.equal(players[0].faction, "miao");
          assert(Object.values(players[0].orgs).filter(n => n > 0).length >= 9);
          for (const town of ["貴陽", "重慶", "昆明", "長沙"]) assert(players[0].orgs[town] > 0);
        }
        for (const v of views) {
          assert.equal(v.game_phase, "finished");
          assert.equal(v.winner, state.winner);
          assert.equal(v.turn, turn);
          assert.deepEqual(v.co_winners, state.co_winners);
          assert.deepEqual(v.players.map(p => p.orgs), players.map(p => p.orgs));
        }
        console.log(file, state.winner, turn, rev);
        return state.winner;
      }
      const actor = state.pending_choice?.player_id ?? state.current_player_id;
      const i = seats.findIndex(s => s.player_id === actor);
      if (i < 0) {
        assert.equal(actor, ai.player_id);
        record({ rev, turn, actor: "AI", choice: state.pending_choice?.choice_key });
        continue;
      }
      const view = views[i];
      const { choice_id, ...action } = move(view);
      const index = Number(action.index);
      const cards = action.action === "buy_card" ? view.purchase_area : view.players[i].hand;
      record({
        rev, turn, actor: `P${i + 1}`, ...action,
        choice: view.pending_choice?.choice_key,
        card: ["buy_card", "play_card"].includes(action.action) ? cards[index] : undefined,
        town: (view.pending_choice?.towns[index] as { town?: string } | undefined)?.town,
      });
      clients[i].socket.send(JSON.stringify({ ...action, choice_id }));
    }
    throw new Error("Game did not finish in 1000 revisions");
  } finally {
    clients.forEach(c => c.socket.close());
  }
}
