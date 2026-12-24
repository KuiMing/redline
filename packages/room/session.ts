import { candidates } from "../ai/index.ts";
import type { Data } from "../engine/collections.ts";
import { apply } from "../engine/dispatch.ts";
import type { Game } from "../engine/game.ts";
import { snapshot, restore } from "../engine/snapshot.ts";
import { parseAction, type GameAction } from "../protocol/index.ts";
import type { PlayerView } from "../protocol/state.ts";
import type { Presentation } from "./presentation.ts";

type Client = { playerId: string; send(view: Data): void };
export type Deadline = { at: number; run: () => void };
type Reschedule = (next: Deadline | null) => void;
const publicResults = new Set(["立場試探", "賭徒耳語", "民族祭儀", "統戰部", "政工部", "國安部", "中紀委"]);

function publicResult(result: Data): Data | undefined {
  if (result.canceled && result.reaction_card) {
    return { canceled: true, canceled_card: result.canceled_card, reaction_card: result.reaction_card };
  }
  if (!publicResults.has(result.name)) return;
  const visible: Data = { name: result.name };
  for (const key of [
    "revealed_card",
    "cost_total",
    "destination",
    "static_supply_empty",
    "target_player_name",
    "topdecked_card",
    "town",
    "guess",
    "hit",
    "success",
  ]) {
    const value = result[key];
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "string")
      visible[key] = value;
  }
  const reward = result.reward;
  if (typeof reward?.money === "number" && typeof reward?.propaganda === "number") {
    visible.reward = { money: reward.money, propaganda: reward.propaganda };
  }
  for (const key of ["drawn", "discarded"]) {
    const value = result[key];
    if (typeof value === "number") visible[key] = value;
    if (Array.isArray(value)) visible[key] = value.length;
  }
  return visible;
}

function reportStep(before: Game, after: Game, playerId: string) {
  const previous = before.players.find((player) => player.id === playerId)!;
  const player = after.players.find((player) => player.id === playerId)!;
  const lines = after
    .public_action_log_since(before._log_seq)
    .slice(-12)
    .map((s: string) => s.slice(0, 200));
  const { money, propaganda } = player.resources;
  const delta = {
    money: money - previous.resources.money,
    propaganda: propaganda - previous.resources.propaganda,
  };
  if (!lines.length && !delta.money && !delta.propaganda) return;
  const report =
    after.ai_red_army_public_report?.turn === before.turn
      ? after.ai_red_army_public_report
      : { turn: before.turn, actor_name: player.name, next_seq: 1, steps: [] };
  report.steps.push({ seq: report.next_seq++, lines, resources: { money, propaganda }, delta });
  report.steps = report.steps.slice(-40);
  after.ai_red_army_public_report = report;
}

/** All inputs (including timers) use the same synchronous commit boundary.
 * A rejected move cannot consume a card, a choice or the next random draw. */
export class Session {
  private readonly clients = new Set<Client>();
  private readonly holds = new Set<Client>();
  private reaction?: { key: string; at: number };
  private scheduled?: Deadline;
  private readonly reschedule: Reschedule;
  private nextDecision = 0;
  private disposed = false;
  revision = 0;
  game: Game;
  private readonly presentation: Presentation;

  constructor(game: Game, presentation: Presentation, reschedule: Reschedule) {
    this.reschedule = reschedule;
    this.game = game;
    this.presentation = presentation;
    this.schedule();
  }

  connect(playerId: string, send: Client["send"]) {
    if (
      this.disposed ||
      playerId === this.game.ai_red_army_player_id ||
      !this.game.players.some((p) => p.id === playerId)
    )
      return null;
    const client = { playerId, send };
    send(this.view(playerId));
    this.clients.add(client);
    return {
      close: () => {
        if (!this.clients.delete(client)) return;
        if (this.holds.has(client)) this.hold(client, false);
      },
      message: (value: unknown) => {
        if (!this.clients.has(client)) return;
        const action = parseAction(value);
        if (!action) return send({ ...this.view(playerId), error: "Invalid action" });
        if (action.action === "ai_public_hold") return this.hold(client, action.enabled);
        if (action.action === "ack_ai_red_army") {
          const ack = this.game.ai_red_army_ack;
          if (!ack || ack.released) return send(this.view(playerId));
          ack.released = true;
          this.publish();
          return;
        }
        const error = this.submit(playerId, action);
        if (error) send({ ...this.view(playerId), error });
      },
    };
  }

  dispose() {
    this.disposed = true;
    this.scheduled = undefined;
    this.reschedule(null);
    this.clients.clear();
    this.holds.clear();
  }

  private hold(client: Client, enabled: boolean) {
    if (enabled && this.game.ai_red_army_player_id) this.holds.add(client);
    else this.holds.delete(client);
    const active = this.holds.size > 0;
    if (active === this.game.ai_red_army_public_hold) {
      if (this.clients.has(client)) client.send(this.view(client.playerId));
      return;
    }
    this.game.ai_red_army_public_hold = active;
    if (!active) this.game.ai_red_army_ack = null;
    this.publish();
  }

  private view(playerId: string): PlayerView {
    return { ...this.game.project(playerId), revision: this.revision };
  }

  private publish(actor?: string, result?: Data) {
    this.revision++;
    this.schedule();
    const views = new Map<string, PlayerView>();
    for (const client of this.clients) {
      const id = client.playerId;
      let view = views.get(id);
      if (!view) {
        view = this.view(id);
        if (result && !result.pending_choice && !view.pending_choice) {
          const visible = id === actor ? result : publicResult(result);
          if (visible) view.last_action_result = visible;
        }
        views.set(id, view);
      }
      client.send(view);
    }
  }

  private submit(id: string, action: GameAction, timeout = false): string | null {
    if (this.game.game_phase === "finished") return "Game already finished";
    let next: Game, result: Data;
    try {
      next = restore(snapshot(this.game));
      if (timeout && next.pending_choice)
        next.log(
          `${next.pending_choice.played_card_name ?? "card"} cancel reaction timed out after 10 seconds; treated as no cancel`,
        );
      if (next.game_phase === "base_selection" && action.action !== "set_base") return "Choose a base first";
      result = apply(next, id, action);
      if (result.error) return result.error;
      if (next.ai_red_army_status.state === "stalled") next.ai_red_army_status = { state: "idle" };
      if (id === next.ai_red_army_player_id) {
        reportStep(this.game, next, id);
        this.nextDecision = Date.now() + 3000;
        next.ai_red_army_status = {
          state: next.game_phase === "finished" ? "finished" : "idle",
          steps_taken: 1,
        };
      }
    } catch (error) {
      console.error("Game action failed", action.action, error instanceof Error ? error.name : "Error");
      return "Action unavailable";
    }
    this.game = next;
    this.publish(id, result.result ?? result);
    return null;
  }

  private schedule() {
    const game = this.game;
    const choice = game.pending_choice;
    const key = choice?.type === "reaction_choice" ? choice.choice_id : undefined;
    if (key !== this.reaction?.key) this.reaction = key ? { key, at: Date.now() + 10_000 } : undefined;

    this.scheduled = undefined;
    if (this.disposed || game.game_phase === "finished") return this.reschedule(null);
    const id = game.ai_red_army_player_id;
    const actor = choice?.player_id ?? game.current_player().id;
    const ack = game.ai_red_army_ack;
    const aiAt =
      id && id === actor && game.ai_red_army_status.state !== "stalled"
        ? ack && !ack.released
          ? ack.deadline
          : this.nextDecision
        : Infinity;
    const at = Math.min(this.reaction?.at ?? Infinity, aiAt);
    if (!Number.isFinite(at)) return this.reschedule(null);

    // Each callback owns exactly one revision. A reconnect or a public-window
    // update must not reset the reaction deadline or replay an old timer.
    const deadline = {
      at,
      run: () => {
        if (this.scheduled !== deadline) return;
        this.scheduled = undefined;
        if (this.reaction && at === this.reaction.at && choice && choice.choice_id === key) {
          this.submit(choice.player_id, { action: "resolve_choice", choice_id: key, index: 0 }, true);
        } else if (id) {
          this.decide(id);
        }
      },
    };
    this.scheduled = deadline;
    this.reschedule(deadline);
  }

  private decide(id: string) {
    const game = this.game;
    const view = {
      ...game.project(id),
      purchased_cards_this_turn_count: game.turn_log.purchased_cards_this_turn?.length ?? 0,
    };
    const { factions, cardPresentation } = this.presentation;
    const actions = candidates(view, id, factions, cardPresentation.cards);
    for (const candidate of actions.slice(0, 3)) {
      const action = parseAction(candidate);
      if (!action) continue;
      if (action.action === "advance" && game.turn_phase === "action" && game.ai_red_army_public_hold) {
        if (game.ai_red_army_ack?.turn !== game.turn) {
          game.ai_red_army_ack = {
            turn: game.turn,
            timeout_seconds: 10,
            deadline: Date.now() + 10_000,
            released: false,
          };
          this.publish();
          return;
        }
        game.ai_red_army_ack.released = true;
      }
      if (!this.submit(id, action)) return;
    }
    if (actions.length) {
      game.ai_red_army_status = {
        state: "stalled",
        last_run_status: "blocked_retry_exhausted",
        steps_taken: 0,
      };
      this.publish();
    }
  }
}
