import { readFileSync } from "node:fs";
import { Game } from "../../../packages/engine/game.ts";
import { Card } from "../../../packages/engine/models.ts";
import { restore, snapshot } from "../../../packages/engine/snapshot.ts";
import { REGION_ALIAS_TO_RULER } from "../../../packages/engine/map-rules.ts";
import type { RandomSource } from "../../../packages/engine/random.ts";
import type { Data } from "../../../packages/engine/collections.ts";

// Preserve the order of every pile; Python consumes the same first indices.
const fixed: RandomSource = {
  shuffle() {},
  choice: xs => xs[0],
  sample: (xs, count) => xs.slice(0, count),
  randrange: () => 0,
};

function prepare(c: Data) {
  const seats: [string, string][] = [["a", "A"], ["r", "R"]];
  if (c.shared) seats.splice(1, 0, ["b", "B"]);
  const g = new Game(seats, c.mode, {
    a: c.faction ?? "liberals", r: c.defender ?? "red_army", b: "taiwan_green",
  }, fixed);
  if (c.setup) return g;
  const a = g.players[0], r = g.players.at(-1)!;
  a.base = c.hk ? "香港城" : "三亞";
  if (c.shared) {
    a.base = "梅州";
    const b = g.players[1];
    b.base = "臺北";
    b.organizations = { 臺北: 1, 天津: 1 };
    b.hand = [];
  }
  r.base = c.defender ? "臺北" : "北京";
  a.organizations = c.own ?? { 三亞: 1, 天津: 1 };
  r.organizations = c.enemy ?? { 北京: 1 };
  a.moves_left = c.moves ?? 3;
  a.resources = { money: c.funds ?? 20, propaganda: c.funds ?? 20 };
  g.current_player_index = 0;
  g.game_phase = "main";
  g.turn_phase = "action";
  g.pending_base_choices = {};
  g.pending_choice = null;
  g.hk_free_base_relocation = c.hk ?? false;
  g.current_event = { ...g._event_by_name("歲月靜好") };
  g.event_progress = { count: 0, required: 0, succeeded: true, settled: true, status: "idle" };
  g.event_notification = g._event_display_payload();
  g.turn_log = g._new_turn_log();
  function card(name: string) {
    const item = g.structured_cards.find(d => d.name === name)!;
    return new Card(name, item.type, { ...item.resources });
  }
  a.hand = (c.hand ?? []).map(card);
  r.hand = (c.other ?? []).map(card);
  if (c.market) {
    g.purchase_area = [...g._static_purchase_cards(),
      ...c.market.map((n: string) => n.endsWith("奧援") ? g._make_support_card(n) : card(n))];
    if (c.name === "sold-out") g.static_purchase_supply.宣傳家 = 0;
  }
  if (c.name === "empty-supply") g.static_purchase_supply[g.purchase_area[0].name] = 0;
  return g;
}

function apply(g: Game, [op, x, y, z]: any[]) {
  const a = g.players[0], r = g.players.at(-1)!;
  switch (op) {
    case "select-origin": {
      const options = g.pending_choice!.targets.map((t: Data) => t.town);
      if (options.includes("天津")) g.resolve_pending_choice("a", options.indexOf("天津"));
      return { options, 天津: String(g.players[1].organizations.天津) };
    }
    case "init": return {};
    case "routes": return {
      towns: Object.fromEntries(Object.keys(g.map.towns).map(t => [
        t, [g._is_inside_wall_town(t), [...g._town_neighbors(t)].sort(), [...g._towns_within_steps([t], 2)].sort()],
      ])),
      aliases: Object.fromEntries(Object.keys(REGION_ALIAS_TO_RULER).map(k => [k, g._towns_for_region_alias(k)])),
    };
    case "bases": return Object.fromEntries(Object.entries(g.faction_by_id).map(([id, f]) => [id, g._candidate_base_names(f)]));
    case "return": return g._return_removed_card_to_purchase_supply(g.purchase_area[0]);
    case "dissolve": return g.dissolve_organization(a, r, x);
    case "discard": return g._apply_event_effect_discard_self(a, 2, "failure");
    case "set_base_choice": return g.set_base_choice(x, y);
    case "relocate_hong_kong_base": return g.relocate_hong_kong_base(x, y);
    case "build_organization": return g.build_organization(x);
    case "build_organization_with_support": return g.build_organization_with_support(x, y);
    case "move_organization": return g.move_organization(x, y, z);
    case "play_card": return g.play_card(x, y);
    case "buy_cards": return g.buy_cards(x);
    case "cancel_pending_choice": return g.cancel_pending_choice(x);
    case "resolve_pending_choice": return g.resolve_pending_choice(x, y);
    default: throw new Error(op);
  }
}

function play(c: Data, reload: boolean) {
  let g = prepare(structuredClone(c));
  return [["init"], ...c.ops].map(op => {
    if (reload && op[0] !== "init") g = restore(snapshot(g), fixed);
    const extra = apply(g, op) ?? {};
    const states = Object.fromEntries([...g.players.map(p => p.id), null].map(id => {
      const view: Data = structuredClone(g.state(id));
      delete view.id;
      if (view.pending_choice) delete view.pending_choice.choice_id;
      return [id ?? "__public__", view];
    }));
    const zones = g.players.flatMap(p =>
      [p.hand, p.deck.draw_pile, p.deck.discard_pile].map(cards => cards.map(card => card.name)));
    return structuredClone({ label: op[0], extra, states, zones });
  });
}
const cases: Data[] = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(cases.map(c => ({ live: play(c, false), restore: play(c, true) }))));
