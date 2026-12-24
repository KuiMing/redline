import type { Data } from "./collections.ts";
import type { Player } from "./models.ts";
import { contains, entries, integer, isRecord, listOf, lookup, present, sum } from "./collections.ts";
import { type Game } from "./game.ts";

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

  evaluate(game: Game): [boolean, string | null] {
    let win, winner;
    for (const player of game.players) {
      [win, winner] = this._check_player_conditions(player, game);
      if (present(win)) {
        return [true, winner];
      }
    }
    if (game.turn > 20) {
      const red_player = listOf(game.players).find((p) => p.faction_id === "red_army") ?? null;
      if (present(red_player)) {
        return [true, "red_army"];
      }
    }
    return [false, null];
  }

  _check_player_conditions(player: Player, game: Game): [boolean, string | null] {
    let cond_type;
    const faction = lookup(this.factions, player.faction_id);
    if (!present(faction)) {
      return [false, null];
    }
    const conditions = faction.win_conditions ?? [];
    let met_conditions = 0;
    for (const cond of conditions) {
      cond_type = cond.type ?? null;
      if (cond_type === "count_only") {
        if (this._count_scope(player, cond.scope ?? "牆內", game) >= (cond.count ?? 0)) {
          met_conditions += 1;
        }
      } else if (cond_type === "count_and_required") {
        const required = new Set(listOf(cond.required_locations ?? []));
        const any_of_groups = cond.required_any_of ?? [];
        if (
          this._count_scope(player, cond.scope ?? "牆內", game) >= (cond.count ?? 0) &&
          listOf(required).every((town) => game._shared_org_count(player, town) > 0) &&
          listOf(any_of_groups).every((group) =>
            listOf(group).some((town) => game._shared_org_count(player, town) > 0),
          )
        ) {
          met_conditions += 1;
        }
      } else if (cond_type === "map_specific_count") {
        if (player.total_organizations() >= (cond.count ?? 0)) {
          met_conditions += 1;
        }
      } else if (cond_type === "taiwan_override") {
        if (player.faction_id === "red_army" && present(this._taiwan_faction_present(game))) {
          if (this._count_taiwan_orgs(player, game) >= 14) {
            return [true, "red_army"];
          }
        }
      } else if (cond_type === "default_survival") {
        continue;
      }
    }
    if (present(conditions) && met_conditions >= 1) {
      return [true, player.name];
    }
    return [false, null];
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

  co_winners(game: Game, winner_name: any) {
    const winner_player = listOf(game.players).find((p) => p.name === winner_name) ?? null;
    if (winner_player == null || (winner_player?.faction_id ?? null) === "red_army") {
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
