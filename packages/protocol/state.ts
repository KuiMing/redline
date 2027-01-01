/** Required wire fields used by the original browser and map. Each viewer
 * receives a separate payload, including on the first frame after reconnect. */
export interface SeatView {
  id: string;
  name: string;
  faction: string;
  hand: string[];
  hand_variants: unknown[];
  hand_action_legality: unknown[];
}

export interface ChoiceView {
  player_id: string;
  choice_id: string | null;
  choice_key: string;
  type: string;
  count: number | null;
  cards: unknown[];
  towns: unknown[];
  targets: unknown[];
  options: unknown[];
}

export interface GameState {
  turn: number;
  turn_phase: string;
  game_phase: string;
  market_mode: string;
  map: {
    towns: Record<string, unknown>;
    shared_access: Record<string, string[]>;
    legal_organization_moves: Record<string, unknown>;
  };
  current_player: string;
  players: SeatView[];
  pending_choice: ChoiceView | null;
  ai_red_army: {
    enabled: boolean;
    player_id: string | null;
    status: { state: string };
    public_hold?: boolean;
    awaiting_ack?: { turn: number; timeout_seconds: number } | null;
    public_report?: { steps: unknown[] };
  };
  winner: string | null;
  action_log: string[];
}

export interface PlayerView extends GameState {
  current_player_id: string;
  purchase_area_restrictions: (string | null)[];
  victory_progress: {
    type: string;
    label: string;
    current: number;
    target: number;
    requirements: { label: string; met: boolean }[];
  }[];
  winner_player_id?: string;
  revision: number;
  error?: string;
  last_action_result?: Record<string, unknown>;
}
