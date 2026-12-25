import { Game } from "../../packages/engine/game.ts";
import type { RandomSource } from "../../packages/engine/random.ts";

type Seat = [name: string, faction: string, base: string];
const red: Seat = ["red", "red_army", "北京"];
const fourPlayers: Seat[] = [
  ["tibet", "tibet_dharamsala", "達蘭薩拉"],
  ["manchuria", "manchuria", "東京"],
  ["kazakh", "kazakh", "阿拉木圖"],
  red,
];

export const scenarios = {
  "2p": { cycles: 16, seats: [["anti", "hong_kong", "香港城"], red] },
  faction_abilities: { cycles: 12, seats: fourPlayers },
  generic_activated_abilities: {
    cycles: 12,
    seats: [["liberals", "liberals", "三亞"], ["minyun", "minyun", "巴黎"], ["aomen", "aomen", "澳門"], red],
  },
  red_army_actions: { cycles: 20, seats: fourPlayers },
} satisfies Record<string, { cycles: number; seats: Seat[] }>;

type Scenario = keyof typeof scenarios;
type Player = Game["players"][number];
type Checkpoint = (game: Game, label: string, extra: Record<string, unknown>) => Game;

function selectBases(game: Game) {
  for (const id of Object.keys(game.pending_base_choices)) {
    const choice = game.pending_base_choices[id];
    labels: for (const label of choice.labels ?? []) {
      for (const town of choice.resolved?.[label] ?? []) {
        if (game.set_base_choice(id, town, label).success) break labels;
      }
    }
  }
}

function setup(game: Game, scenario: Scenario) {
  for (const [i, [name, faction, base]] of scenarios[scenario].seats.entries()) {
    const player = game.players[i];
    player.name = name;
    player.faction_id = faction;
    player.base = base;
    player.organizations = { [base]: 1 };
  }
  game.current_player_index = 0;
  game.game_phase = "main";
  game.turn_phase = "event";

  if (scenario === "faction_abilities") {
    const give = (seat: number, name: string) => {
      const card = game.purchase_area.find((c) => c.name === name);
      if (card) game.players[seat].hand.push(game._copy_purchase_card(card));
    };
    give(0, "資助者");
    give(2, "宣傳家");
    for (const name of ["資助者", "宣傳家", "資本家"]) give(1, name);
  } else if (scenario === "generic_activated_abilities") {
    game.players[1].resources = { money: 1, propaganda: 1 };
  } else if (scenario === "red_army_actions") {
    game.players[0].organizations["天津"] = 1;
  }
}

function playBuildOrResource(game: Game, player: Player) {
  for (const [index, card] of player.hand.entries()) {
    const entry = game.structured_cards.find((c: { name: string }) => c.name === card.name);
    if (entry?.effect?.some((effect: { type?: string }) => effect?.type === "build")) {
      game.play_card(index, "action");
      return;
    }
  }
  game.play_card(0, "resource");
}

function playNonStarter(game: Game, player: Player) {
  const starter = (card: { name: string }) => ["追隨者", "樂捐者"].includes(card.name);
  const action = player.hand.findIndex((card) => !starter(card));
  if (action !== -1 && !game.play_card(action, "action").error) return;
  const fallback = player.hand.findIndex(starter);
  if (fallback !== -1) game.play_card(fallback, "resource");
}

function move(game: Game, player: Player) {
  for (const from of Object.keys(player.organizations)) {
    if (from === player.base && player.organizations[from] <= 1) continue;
    const town = game.map.towns[from];
    for (const mode of ["road", "rail"] as const) {
      if (town?.[mode]?.length) {
        game.move_organization(from, town[mode][0], mode);
        return;
      }
    }
  }
}

export function runScenario(scenario: Scenario, rng: RandomSource, checkpoint: Checkpoint) {
  const { cycles, seats } = scenarios[scenario];
  const players = seats.map(([name], i): [string, string] => [`p${i + 1}`, name]);
  let game = new Game(players, "sample_53", null, rng);
  function capture(label: string, extra: Record<string, unknown> = {}) {
    game = checkpoint(game, label, extra);
  }

  function resolve(label: string) {
    const choice = game.pending_choice!;
    const count = Number(("min_count" in choice ? choice.min_count : choice.count) || 0);
    const index = choice.type === "multi_card_choice" ? Array.from({ length: count }, (_, i) => i) : 0;
    game.resolve_pending_choice(choice.player_id, index);
    capture(label, { choice_key: choice.choice_key ?? null, choice_type: choice.type });
  }

  function drain(label: string) {
    for (let i = 0; game.pending_choice && i < 6; i++) resolve(`${label}_choice_${i}`);
  }

  if (game.game_phase === "base_selection") {
    selectBases(game);
    capture("base_selection_resolved");
  }
  setup(game, scenario);
  capture("init");

  let redTurn = 0;
  for (let i = 1; i <= cycles; i++) {
    const cycle = `cycle_${i}`;
    for (let n = 0; game.turn_phase === "event" && n < 8; n++) {
      if (game.pending_choice) resolve(`${cycle}_event_choice`);
      else {
        game.advance_turn_phase();
        capture(`${cycle}_advance_event_step`);
      }
    }

    // A checkpoint can replace every object. Keep the seat, not the player.
    const seat = game.players.indexOf(game.current_player());
    const player = () => game.players[seat];
    if (scenario === "2p" || scenario === "faction_abilities") {
      const two = scenario === "2p";
      const play = two ? playBuildOrResource : playNonStarter;
      for (let n = 1; player().hand.length && n <= (two ? 3 : 4); n++) {
        play(game, player());
        drain(`${cycle}_play_${n}`);
      }
      capture(`${cycle}_play_card`, two ? {} : { triggered_by: player().name });
      if (two) {
        move(game, player());
        capture(`${cycle}_move`);
      }
      const affordable: number[] = [];
      for (const [index, card] of game.purchase_area.entries()) {
        if (game._player_can_afford_purchase(player(), card)) affordable.push(index);
      }
      if (affordable.length) {
        game.buy_cards(affordable.slice(0, 2));
        drain(`${cycle}_buy`);
      }
      capture(`${cycle}_buy`);
    } else if (scenario === "generic_activated_abilities" && seat !== 3) {
      const action = ["立場試探", "民主陣線", "賭徒耳語"][seat];
      const label = `${cycle}_${seats[seat][0]}_action`;
      game._activated_faction_action(player(), action, seat === 2 ? { guess: "odd" } : {});
      drain(label);
      capture(`${label}_attempted`);
    } else if (scenario === "red_army_actions" && seat === 3) {
      const actions = ["統戰部", "政工部", "國安部", "中紀委"];
      const action = actions[redTurn++ % actions.length];
      const target = ["政工部", "國安部"].includes(action) ? { target_player_id: game.players[0].id } : {};
      game._activated_faction_action(player(), action, target);
      drain(`${cycle}_red_army_action`);
      capture(`${cycle}_red_army_action_attempted`, { action_name: action });
    } else {
      for (let n = 0; player().hand.length && n < 2; n++) game.play_card(0, "resource");
    }

    game.advance_turn_phase();
    drain(`${cycle}_end_turn`);
    capture(`${cycle}_end_turn`);
  }
  if (scenario === "2p") game._check_victory();
  capture("final");
}
