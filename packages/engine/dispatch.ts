import type { GameAction } from "../protocol/index.ts";
import type { Game } from "./game.ts";
import { TurnPhase } from "./models.ts";

type Result = Record<string, any>;

function errorMessage(result: Result): string | null {
  if (result.error) return typeof result.error === "string" ? result.error : "Action unavailable";
  if (result.success !== false) return null;
  const message = result.result?.message;
  return typeof message === "string" && message ? message : "Action unavailable";
}

function dispatch(game: Game, playerId: string, action: GameAction): Result {
  if (action.action === "set_base") {
    return game.set_base_choice(playerId, action.town, action.label ?? null);
  }
  if (action.action === "ai_public_hold" || action.action === "ack_ai_red_army") {
    return { error: "Unsupported action" };
  }

  const actor = game.current_player();
  const bypassTurn =
    action.action === "relocate_base" ||
    action.action === "keep_hong_kong_base" ||
    (action.action === "resolve_choice" && game.pending_choice?.player_id === playerId);
  if (actor != null && actor.id !== playerId && !bypassTurn) return { error: "Not your turn" };

  switch (action.action) {
    case "advance":
      return game.advance_turn_phase();
    case "use_topdeck_right":
      return game.use_pending_topdeck_right();
    case "play_card":
      return game.play_card(
        action.index,
        action.mode,
        action.target_player_id ?? null,
        action.target_player_ids ?? null,
      );
    case "buy_card":
      return game.buy_card(action.index);
    case "buy_cards":
      return game.buy_cards(action.indices);
    case "build":
      return game.build_organization(action.town);
    case "move":
      return game.move_organization(action.from, action.to, action.mode ?? "road");
    case "dissolve": {
      const defender = game.players.find((p) => p.name === action.defender || p.id === action.defender);
      if (!defender) return { error: "Defender not found" };
      return game.dissolve_organization(actor, defender, action.town, "faction_action");
    }
    case "faction_action": {
      // Red Army abilities can interrupt the event phase. The caller rolls back rejected actions.
      const duringEvent = actor?.faction_id === "red_army" && game.turn_phase === TurnPhase.EVENT;
      if (duringEvent) game.turn_phase = TurnPhase.ACTION;
      try {
        return game._activated_faction_action(actor, action.name, {
          guess: action.guess ?? null,
          target_player_id: action.target_player_id ?? null,
        });
      } finally {
        if (duringEvent) game.turn_phase = TurnPhase.EVENT;
      }
    }
    case "relocate_base":
      return game.relocate_hong_kong_base(playerId, action.town);
    case "keep_hong_kong_base":
      return game.keep_hong_kong_base(playerId);
    case "resolve_choice":
      if (!action.choice_id) return { error: "Missing pending choice id" };
      return game.resolve_pending_choice(
        playerId,
        action.index ?? null,
        action.target_player_ids ?? null,
        action.choice_id,
      );
    case "cancel_choice":
      if (!action.choice_id) return { error: "Missing pending choice id" };
      return game.cancel_pending_choice(playerId, action.choice_id);
    default:
      return { error: "Unsupported action" };
  }
}

export function apply(game: Game, playerId: string, action: GameAction): Result {
  const result = dispatch(game, playerId, action);
  const error = errorMessage(result);
  return error ? { error } : result;
}
