import { candidates } from "../ai/index.ts";
import type { Data } from "../engine/collections.ts";
import { apply } from "../engine/dispatch.ts";
import { Game } from "../engine/game.ts";
import type { StartGame } from "./lobby.ts";
import { snapshot, restore } from "../engine/snapshot.ts";
import { parseAction, parseSocketMessage, type GameAction } from "../protocol/index.ts";
import type { PlayerView } from "../protocol/state.ts";
import type { Presentation } from "./presentation.ts";

type Client = { playerId: string; send(view: Data): void; chat: boolean };
export type Deadline = Readonly<{
  kind: "reaction" | "ai" | "ack";
  revision: number;
  at: number;
  key: string;
}>;
export type Reschedule = (next: Deadline | null) => void;
export type SessionSave = {
  version: 1;
  game: ReturnType<typeof snapshot>;
  revision: number;
  holds: string[];
  nextDecision: number;
  reaction: { key: string; at: number } | null;
  deadline: Deadline | null;
};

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
  private readonly clients = new Map<string, Client>();
  private readonly holds: Set<string>;
  private reaction: SessionSave["reaction"];
  private scheduled: Deadline | null = null;
  private readonly reschedule: Reschedule;
  private nextDecision: number;
  private disposed = false;
  revision: number;
  game: Game;
  private readonly presentation: Presentation;

  constructor(game: Game, presentation: Presentation, reschedule: Reschedule, saved?: SessionSave) {
    this.reschedule = reschedule;
    this.game = game;
    this.presentation = presentation;
    this.revision = saved?.revision ?? 0;
    this.holds = new Set(saved?.holds);
    this.nextDecision = saved?.nextDecision ?? Date.now();
    this.reaction = saved?.reaction ? { ...saved.reaction } : null;
    if (saved) this.setDeadline(saved.deadline);
    else this.schedule();
  }

  static start(start: StartGame, presentation: Presentation, reschedule: Reschedule) {
    const game = new Game(start.players, start.marketMode, start.factions, undefined, start.bases);
    game.id = start.gameId;
    game.ai_red_army_player_id = start.aiPlayerId;
    return new Session(game, presentation, reschedule);
  }

  static restore(save: SessionSave, presentation: Presentation, reschedule: Reschedule) {
    if (save.version !== 1) throw new Error("Unsupported session save");
    const game = restore(save.game);
    const choice = game.pending_choice;
    // An old shared move could consume the last piece without settling the active build.
    // This is a real continuation: persist the new revision and schedule any follow-up.
    if (!save.deadline && choice?.choice_key === "card_build_organization" &&
        choice.player_id === game.current_player().id && !game._has_org_supply(game.current_player())) {
      game._finish_exhausted_build(game.current_player(), choice);
      const room = new Session(game, presentation, reschedule, save);
      room.publish();
      return room;
    }
    const context = choice?.context;
    if (choice?.step === "target" && choice.choice_id &&
        context?.effect_type === "interactive_dissolve_self_and_enemy" &&
        choice.targets.some((t: Data) => t.player_id === context.sacrifice_owner_player_id &&
          t.town === context.sacrifice_town)) {
      const actor = game.players.find(p => p.id === choice.player_id);
      if (actor) {
        // A read-only Worker wake can reload the same row before any commit.
        // Its corrected indices need a stable ID, distinct from the pre-fix menu.
        choice.targets = game._confirmed_sacrifice(actor, context)?.targets ?? [];
        choice.choice_id += "-filtered";
      }
    }
    // The old timeout could roll back a counter that spent the last discard.
    // Reuse its original expiry; do not open another ten-second response window.
    const stack = choice?.resolution_stack;
    if (!save.deadline && save.reaction && save.reaction.at <= Date.now() &&
        choice?.type === "reaction_choice" && choice.choice_id === save.reaction.key &&
        stack?.length === 3 && stack[0].choice?.action_context?.red_army_action_name === "國安部" &&
        !stack[0].choice.acting_player.hand.length) {
      save = { ...save, deadline: { kind: "reaction", revision: save.revision, ...save.reaction } };
    }
    const id = game.ai_red_army_player_id;
    // Pre-fix rooms can have exhausted their retries on a now unpayable offer.
    // Re-arm just that decision. The AI must select a payable target or cancel via dispatch.
    if (
      !save.deadline &&
      id &&
      game.game_phase === "main" &&
      game.current_player().id === id &&
      game.ai_red_army_status.state === "stalled" &&
      game.ai_red_army_status.last_run_status === "blocked_retry_exhausted"
    ) {
      const view = game.project(id);
      const live = view.red_army_state_security_targets ?? [];
      const staleOffer = choice?.choice_key === "red_army_state_security_target" &&
        choice.player_id === id && choice.choice_id && !game.current_player().hand.length &&
        view.pending_choice?.cancellable && view.pending_choice.targets.some((offer: Data) =>
          !live.some((target: Data) => target.player_id === offer.player_id && target.town === offer.town),
        );
      const staleHand = !choice && game.turn_phase === "action" && game.current_player().hand.some(c =>
        ["派遣間諜", "內應間諜", "武裝者", "武裝小隊", "武裝集團", "離間", "爆料黑幕", "產業滲透"].includes(c.name),
      );
      if (staleOffer || staleHand) {
        save = { ...save, deadline: { kind: "ai", key: id, revision: save.revision, at: save.nextDecision } };
      }
    }
    return new Session(game, presentation, reschedule, save);
  }

  // A second display can add or remove its hold without changing the public revision.
  save(): SessionSave {
    return {
      version: 1,
      game: snapshot(this.game),
      revision: this.revision,
      holds: [...this.holds],
      nextDecision: this.nextDecision,
      reaction: this.reaction && { ...this.reaction },
      deadline: this.scheduled,
    };
  }

  get deadline() {
    return this.scheduled;
  }

  connect(
    playerId: string,
    send: Client["send"],
    connectionId: string = crypto.randomUUID(),
    silent = false,
    chat = false,
  ) {
    const name = this.game.players.find((p) => p.id === playerId)?.name;
    if (this.disposed || playerId === this.game.ai_red_army_player_id || name === undefined) return null;
    const client = { playerId, send, chat };
    if (!silent) send(this.view(playerId));
    this.clients.set(connectionId, client);
    return {
      close: () => {
        if (this.clients.get(connectionId) !== client) return;
        this.clients.delete(connectionId);
        if (this.holds.delete(connectionId)) this.syncHold();
      },
      message: (value: unknown) => {
        if (this.clients.get(connectionId) !== client) return;
        const action = parseSocketMessage(value);
        if (!action) return send({ ...this.view(playerId), error: "Invalid action" });
        if (action.action === "chat") {
          if (!client.chat || !action.text) return;
          const frame = { type: "chat", player_id: playerId, name, text: action.text };
          for (const peer of this.clients.values()) if (peer.chat) peer.send(frame);
          return;
        }
        if (action.action === "ai_public_hold") {
          if (action.enabled && this.game.ai_red_army_player_id) this.holds.add(connectionId);
          else this.holds.delete(connectionId);
          return this.syncHold(client);
        }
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

  reconcile(liveIds: Set<string>) {
    for (const id of this.holds) {
      if (!liveIds.has(id)) this.holds.delete(id);
    }
    this.syncHold();
  }

  dispose() {
    this.disposed = true;
    this.setDeadline(null);
    this.clients.clear();
    this.holds.clear();
  }

  private syncHold(client?: Client) {
    const active = this.holds.size > 0;
    if (active === this.game.ai_red_army_public_hold) {
      if (client) client.send(this.view(client.playerId));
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
    this.broadcast(actor, result);
    if (actor && actor === this.game.ai_red_army_player_id) this.nextDecision = Date.now() + 3000;
    this.schedule();
  }

  private broadcast(actor?: string, result?: Data) {
    this.revision++;
    const views = new Map<string, PlayerView>();
    for (const client of this.clients.values()) {
      const id = client.playerId;
      let view = views.get(id);
      if (!view) {
        view = this.view(id);
        if (result?.purchased_cards && id === actor) {
          // A purchase can also trigger a choice. Only acknowledge the completed payment.
          view.last_action_result = { purchased_cards: result.purchased_cards, payment: result.payment, success: true };
        } else if (result && !result.pending_choice && !view.pending_choice) {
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
        const unchanged = action.action === "advance" && next.game_phase === "main" &&
          next.turn === this.game.turn && next.turn_phase === this.game.turn_phase &&
          next.current_player().id === id && next.current_event?.id === this.game.current_event?.id &&
          !next.pending_choice && !next.hk_free_base_relocation;
        if (unchanged && this.game.ai_red_army_status.last_run_status === "no_progress") {
          return "Repeated advance without progress";
        }
        if (action.action === "advance" && next.ai_red_army_ack) next.ai_red_army_ack.released = true;
        try {
          reportStep(this.game, next, id);
        } catch {
          // Never roll back a legal action or fall back to private logs for a failed display.
          next.ai_red_army_public_report = null;
          console.error("Red Army public report unavailable");
        }
        next.ai_red_army_status = {
          state: next.game_phase === "finished" ? "finished" : "idle",
          steps_taken: 1,
          ...(unchanged ? { last_run_status: "no_progress" } : {}),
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

  private setDeadline(next: Deadline | null) {
    this.scheduled = next && Object.freeze({ ...next });
    this.reschedule(this.scheduled);
  }

  private schedule(allowAi = true) {
    const game = this.game;
    if (this.disposed || game.game_phase === "finished") return this.setDeadline(null);
    const choice = game.pending_choice;
    const key = choice?.type === "reaction_choice" ? choice.choice_id : undefined;
    if (key !== this.reaction?.key) this.reaction = key ? { key, at: Date.now() + 10_000 } : null;

    // Keep both clocks: an AI responder can also have a reaction timeout.
    const revision = this.revision;
    const id = game.ai_red_army_player_id;
    const actor = choice?.player_id ?? game.current_player().id;
    let next: Deadline | null = null;
    if (allowAi && id && id === actor && game.ai_red_army_status.state !== "stalled") {
      const ack = game.ai_red_army_ack;
      next =
        ack && !ack.released
          ? { kind: "ack", key: id, revision, at: ack.deadline }
          : { kind: "ai", key: id, revision, at: this.nextDecision };
    }
    if (this.reaction && (!next || this.reaction.at <= next.at)) {
      next = { kind: "reaction", revision, ...this.reaction };
    }
    this.setDeadline(next);
  }

  fire(deadline: Deadline) {
    const current = this.scheduled;
    if (
      !current ||
      deadline.revision !== this.revision ||
      deadline.revision !== current.revision ||
      deadline.kind !== current.kind ||
      deadline.key !== current.key ||
      deadline.at !== current.at
    )
      return;
    if (Date.now() < current.at) return this.reschedule(current);

    if (current.kind === "reaction") {
      const choice = this.game.pending_choice;
      if (choice?.choice_id !== current.key) return;
      this.submit(choice.player_id, { action: "resolve_choice", choice_id: current.key, index: 0 }, true);
    } else {
      this.decide(current.key);
    }
    // A blocked timer with no legal action must not keep waking the room.
    if (this.revision === current.revision) this.setDeadline(null);
  }

  private decide(id: string) {
    const game = this.game;
    const view = {
      ...game.project(id),
      purchased_cards_this_turn_count: game.turn_log.purchased_cards_this_turn?.length ?? 0,
    };
    const { factions, cardPresentation } = this.presentation;
    let actions;
    try {
      actions = candidates(view, id, factions, cardPresentation.cards);
    } catch {
      game.ai_red_army_status = { state: "error", steps_taken: 0 };
      this.broadcast();
      // Preserve the reaction timeout, but wait for a state change before trying the policy again.
      this.schedule(false);
      return;
    }
    for (const candidate of actions.slice(0, 3)) {
      const action = parseAction(candidate);
      if (!action) continue;
      if (
        action.action === "advance" &&
        game.turn_phase === "action" &&
        game.ai_red_army_public_hold &&
        game.ai_red_army_ack?.turn !== game.turn
      ) {
        game.ai_red_army_ack = {
          turn: game.turn,
          timeout_seconds: 10,
          deadline: Date.now() + 10_000,
          released: false,
        };
        this.publish();
        return;
      }
      if (!this.submit(id, action)) return;
    }
    if (actions.length) {
      game.ai_red_army_status = {
        state: "stalled",
        last_run_status: game.ai_red_army_status.state === "stalled" ? "recovery_exhausted" : "blocked_retry_exhausted",
        steps_taken: 0,
      };
      this.publish();
    }
  }
}
