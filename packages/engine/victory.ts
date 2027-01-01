import type { Data } from "./collections.ts";
import type { Player } from "./models.ts";
import { contains, entries, integer, isRecord, listOf, lookup, sum } from "./collections.ts";
import { type Game } from "./game.ts";

const SURVIVAL_ROUNDS = 20;
const TAIWAN_OVERRIDE_TARGET = 14;

export const WAN_EXPANSION_TOWNS = new Set([
  "南陽",
  "十堰",
  "丹江口",
  "老河口",
  "襄陽",
  "棗陽",
  "西峽",
  "淅川",
  "內鄉",
  "鎮平",
  "南召",
  "臥龍",
  "鄧州",
  "新野",
  "博望",
  "方城",
  "社旗",
  "唐河",
  "泌陽",
  "桐柏",
  "舞陽",
]);

export class VictoryEngine {
  factions!: Data[];
  constructor(factions_data: any) {
    this.factions = Object.fromEntries(listOf(factions_data).map((f) => [f.id, f]));
  }

  _towns_for_ruler(game: Game, ruler: any) {
    const towns_by_ruler = game.towns_by_ruler ?? {};
    return new Set(listOf(lookup(towns_by_ruler, ruler, [])));
  }

  evaluate(game: Game): Player | null {
    for (const player of game.players) {
      if (this._check_player_conditions(player, game)[0]) return player;
    }
    return game.turn > SURVIVAL_ROUNDS ? game.players.find((p) => p.faction_id === "red_army") ?? null : null;
  }

  // Share effective counts and location gates with the view. Survival is a separate fallback.
  private *_organization_goals(player: Player, game: Game) {
    const faction = lookup(this.factions, player.faction_id);
    for (const cond of faction?.win_conditions ?? []) {
      const type: string = cond.type;
      let scope: string = cond.scope ?? "牆內";
      let target: number = cond.count ?? 0;
      let current: number;
      let groups: string[][] = [];
      if (type === "count_only" || type === "count_and_required") {
        current = this._count_scope(player, scope, game);
        if (type === "count_and_required") {
          groups = [
            ...(cond.required_locations ?? []).map((town: string) => [town]),
            ...(cond.required_any_of ?? []),
          ];
        }
      } else if (type === "map_specific_count") {
        scope = "全圖";
        current = player.total_organizations();
      } else if (type === "taiwan_override" && player.faction_id === "red_army" && this._taiwan_faction_present(game)) {
        scope = "臺灣";
        target = TAIWAN_OVERRIDE_TARGET;
        current = this._count_taiwan_orgs(player, game);
      } else {
        continue;
      }
      const requirements = groups.map((towns) => ({
        towns,
        met: towns.some((town) => game._shared_org_count(player, town) > 0),
      }));
      yield { type, scope, current, target, requirements };
    }
  }

  _check_player_conditions(player: Player, game: Game): [boolean, string | null] {
    let met = false;
    for (const goal of this._organization_goals(player, game)) {
      if (goal.current >= goal.target && goal.requirements.every((r) => r.met)) {
        if (goal.type === "taiwan_override") return [true, "red_army"];
        met = true;
      }
    }
    return [met, met ? player.name : null];
  }

  victory_progress(player: Player, game: Game) {
    const progress = Array.from(this._organization_goals(player, game), (goal) => ({
      type: goal.type,
      label: `${goal.scope}組織`,
      current: goal.current,
      target: goal.target,
      requirements: goal.requirements.map(({ towns, met }) => ({ label: towns.join("或"), met })),
    }));
    if (player.faction_id === "red_army") {
      // The turn counter can advance before mandatory era choices and the victory check.
      const unsettled = game._era_turn_preincremented || (game.winner && this.evaluate(game) !== player);
      progress.unshift({
        type: "default_survival",
        label: "無人達標的回合",
        current: Math.max(0, game.turn - 1 - (unsettled ? 1 : 0)),
        target: SURVIVAL_ROUNDS,
        requirements: [],
      });
    }
    return progress;
  }

  condition_progress(player: Player, game: Game) {
    let cond_type, required;

    const faction = lookup(this.factions, player?.faction_id ?? null) ?? {};
    let best = 0.0;
    for (const cond of faction.win_conditions ?? []) {
      cond_type = cond.type ?? null;
      required = integer(cond.count ?? 0);
      if (required <= 0) {
        continue;
      }
      if (["count_only", "count_and_required"].includes(cond_type)) {
        best = Math.max(best, this._count_scope(player, cond.scope ?? "牆內", game) / required);
      } else if (cond_type === "map_specific_count") {
        best = Math.max(best, player.total_organizations() / required);
      }
    }
    return best;
  }

  co_winners(game: Game, winner_player: Player) {
    if (winner_player.faction_id === "red_army") {
      return [];
    }
    const threshold = 2.0 / 3.0 - 1e-9;
    const names: any[] = [];
    for (const p of game.players) {
      if (p === winner_player || (p?.faction_id ?? null) === "red_army") {
        continue;
      }
      if (this.condition_progress(p, game) >= threshold) {
        names.push(p.name);
      }
    }
    return names;
  }

  _count_scope(player: Player, scope: any, game: Game) {
    let scope_counts, counts;
    const shared_count = (towns: any): any => {
      return sum(
        listOf(towns)
          .filter((town) => game._shared_org_count(player, town) > 0)
          .map((town) => 1),
      );
    };
    const all_org_towns = new Set(
      listOf(game.players).flatMap((p) =>
        entries(p.organizations)
          .filter(([town, count]) => count > 0)
          .map(([town, count]) => town),
      ),
    );
    if (scope === "牆內") {
      scope_counts = game._player_organization_scope_counts.bind(game) ?? null;
      if (typeof scope_counts === "function") {
        counts = scope_counts(player, true);
        if (isRecord(counts)) {
          return integer(counts.inside_wall ?? 0);
        }
      }
      const china_towns = this._towns_for_ruler(game, "紅軍");
      return shared_count(china_towns);
    }
    if (scope === "牆內與牆外") {
      return shared_count(all_org_towns);
    }
    if (scope === "宛地") {
      return shared_count(WAN_EXPANSION_TOWNS);
    }
    return shared_count(all_org_towns);
  }

  _taiwan_faction_present(game: Game) {
    return listOf(game.players).some(
      (player) => ((lookup(this.factions, player?.faction_id ?? null) ?? {}).camp ?? null) === "taiwan",
    );
  }

  _count_taiwan_orgs(player: Player, game: Game) {
    const taiwan_towns = this._towns_for_ruler(game, "臺灣");
    return sum(
      entries(player.organizations)
        .filter(([town, count]) => contains(taiwan_towns, town) && count > 0)
        .map(([town, count]) => 1),
    );
  }
}
