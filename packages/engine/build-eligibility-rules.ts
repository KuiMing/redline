import {
  comparePair,
  contains,
  entries,
  integer,
  listOf,
  lookup,
  present,
  size,
  type Data,
} from "./collections.ts";
import { camp_token_for_faction_id, player_has_ability, player_matches_camp } from "./faction-rules.ts";
import { town_matches_region_alias, towns_for_region_alias, towns_within_steps } from "./map-rules.ts";
import { type Player } from "./models.ts";
import { organization_towns_for_player, town_blocks_movement_for_player } from "./organization-scope-rules.ts";

export const ANTI_COMMUNIST_ORG_SUPPLY = 22;

export const RED_ARMY_ORG_SUPPLY = 40;

export function camp_token_for_player(faction_by_id: Data, player: Player) {
  return camp_token_for_faction_id(faction_by_id, player?.faction_id ?? null);
}

export function red_army_base_build_blocked(turn_log: any, faction_id: string, town: string) {
  return (
    faction_id === "red_army" &&
    contains(new Set(listOf((turn_log ?? {}).red_army_base_build_blocks ?? [])), town)
  );
}

export function can_faction_develop_in_town(
  map_data: Data,
  faction_by_id: Data,
  turn_log: any,
  faction_id: string,
  town: string,
): boolean {
  const town_data = lookup(map_data.towns ?? {}, town);
  if (!present(town_data)) {
    return false;
  }
  const camp_tags = town_data.camp ?? [];
  const faction_token = camp_token_for_faction_id(faction_by_id, faction_id);
  if (faction_id === "red_army") {
    if (present(red_army_base_build_blocked(turn_log, faction_id, town))) {
      return false;
    }
    return contains(camp_tags, "紅軍");
  }
  if (!present(camp_tags)) {
    return true;
  }
  return contains(camp_tags, faction_token);
}

export function organization_entries_at(players: Player[], town: string) {
  return listOf(players)
    .filter((player) => integer(lookup(player.organizations ?? {}, town, 0) || 0) > 0)
    .map((player) => [player, integer(lookup(player.organizations ?? {}, town, 0) || 0)]);
}

export function town_has_physical_organization(players: Player[], town: string) {
  return present(organization_entries_at(players, town));
}

export function organization_occupancy_violations(map_data: Data, players: Player[]) {
  const violations: any[] = [];
  for (const town of Object.keys(map_data.towns ?? {})) {
    const entries = organization_entries_at(players, town);
    if (size(entries) > 1 || listOf(entries).some(([_, count]) => count !== 1)) {
      violations.push({
        town,
        entries: listOf(entries).map(([owner, count]) => ({
          player_id: owner?.id ?? null,
          player: owner.name,
          count,
        })),
      });
    }
  }
  return violations;
}

export function rail_reachable_within_three(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  from_town: string,
  to_town: string,
) {
  let town, distance;
  const movement_rules = map_data.movement_rules ?? {};
  const rail_range = Math.max(1, integer(movement_rules.rail_range ?? 3));
  const inner_towns = new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, "china")));
  const origin_side_inner = contains(inner_towns, from_town);
  const visited = new Set([from_town]);
  const queue: [string, number][] = [[from_town, 0]];
  while (present(queue)) {
    [town, distance] = queue.shift()!;
    if (distance >= rail_range) {
      continue;
    }
    for (const neighbor of lookup(map_data.towns ?? {}, town, {}).rail ?? []) {
      if (!contains(map_data.towns ?? {}, neighbor)) {
        continue;
      }
      if (contains(inner_towns, neighbor) !== origin_side_inner) {
        continue;
      }
      const next_distance = distance + 1;
      if (neighbor === to_town) {
        return !present(town_blocks_movement_for_player(faction_by_id, players, player, neighbor));
      }
      if (contains(visited, neighbor)) {
        continue;
      }
      if (present(town_blocks_movement_for_player(faction_by_id, players, player, neighbor))) {
        continue;
      }
      visited.add(neighbor);
      queue.push([neighbor, next_distance]);
    }
  }
  return false;
}

export function rail_route_edges(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  from_town: string,
  to_town: string,
) {
  let town, previous, previous_distance;
  const towns = map_data.towns ?? {};
  if (from_town === to_town || !contains(towns, from_town) || !contains(towns, to_town)) {
    return [];
  }
  if (contains(towns[from_town].rail ?? [], to_town)) {
    return [[from_town, to_town]];
  }
  const movement_rules = map_data.movement_rules ?? {};
  const rail_range = Math.max(1, integer(movement_rules.rail_range ?? 3));
  const inner_towns = new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, "china")));
  const origin_side_inner = contains(inner_towns, from_town);
  if (contains(inner_towns, to_town) !== origin_side_inner) {
    return [];
  }
  if (present(town_blocks_movement_for_player(faction_by_id, players, player, to_town))) {
    return [];
  }
  const distance: Data = { [from_town]: 0 };
  const queue = [from_town];
  while (present(queue)) {
    town = queue.shift()!;
    if (distance[town] >= rail_range || town === to_town) {
      continue;
    }
    for (const neighbor of lookup(towns, town, {}).rail ?? []) {
      if (!contains(towns, neighbor) || contains(distance, neighbor)) {
        continue;
      }
      if (contains(inner_towns, neighbor) !== origin_side_inner) {
        continue;
      }
      if (
        neighbor !== to_town &&
        present(town_blocks_movement_for_player(faction_by_id, players, player, neighbor))
      ) {
        continue;
      }
      distance[neighbor] = distance[town] + 1;
      queue.push(neighbor);
    }
  }
  if (!contains(distance, to_town)) {
    return [];
  }
  const edges: any[] = [];
  const seen = new Set<any>();
  const frontier = [to_town];
  while (present(frontier)) {
    town = frontier.pop()!;
    for ([previous, previous_distance] of entries(distance)) {
      if (previous_distance !== distance[town] - 1 || !contains(towns[previous].rail ?? [], town)) {
        continue;
      }
      if (!contains(seen, [previous, town])) {
        seen.add([previous, town]);
        edges.push([previous, town]);
        frontier.push(previous);
      }
    }
  }
  edges.sort((a: any, b: any) => distance[a[0]] - distance[b[0]] || comparePair(a, b));
  return edges;
}

export function org_supply_limit(player: Player) {
  return (player?.faction_id ?? null) === "red_army" ? RED_ARMY_ORG_SUPPLY : ANTI_COMMUNIST_ORG_SUPPLY;
}

export function has_org_supply(player: Player, count = 1): boolean {
  return player.total_organizations() + count <= org_supply_limit(player);
}

export function can_develop_in_town(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  turn_log: any,
  player: Player,
  town: string,
) {
  if (present(town_has_physical_organization(players, town))) {
    return false;
  }
  if (!has_org_supply(player)) {
    return false;
  }
  return can_faction_develop_in_town(map_data, faction_by_id, turn_log, player.faction_id, town);
}

export function player_is_nonviolent(faction_by_id: Data, ability_templates: Data, player: Player) {
  return player_has_ability(faction_by_id, ability_templates, player.faction_id, player.base, "非暴力");
}

export function player_is_distance_restricted(faction_by_id: Data, ability_templates: Data, player: Player) {
  return player_has_ability(faction_by_id, ability_templates, player.faction_id, player.base, "新疆社會管控");
}

export function faction_restricts_ignore_distance_build(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  ability_templates: Data,
  player: Player,
  town: string,
): boolean {
  if (!present(player_is_distance_restricted(faction_by_id, ability_templates, player))) {
    return false;
  }
  return contains(new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, "china"))), town);
}

export function era_restricts_ignore_distance_build(
  active_era_effects_list: any,
  faction_by_id: Data,
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  player: Player,
  target_town: string,
): boolean {
  for (const [, , effect] of active_era_effects_list) {
    if (((effect ?? {}).type ?? null) !== "restrict_ignore_distance_build") {
      continue;
    }
    if (!present(player_matches_camp(faction_by_id, player, effect.target_camp ?? null))) {
      continue;
    }
    const scope = effect.scope ?? null;
    if (present(scope) && !present(town_matches_region_alias(map_data, towns_by_ruler, target_town, scope))) {
      continue;
    }
    return true;
  }
  return false;
}

export function ignore_distance_build_restricted(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  ability_templates: Data,
  active_era_effects_list: any,
  player: Player,
  town: string,
) {
  if (
    present(
      faction_restricts_ignore_distance_build(
        map_data,
        towns_by_ruler,
        faction_by_id,
        ability_templates,
        player,
        town,
      ),
    )
  ) {
    return true;
  }
  return era_restricts_ignore_distance_build(
    active_era_effects_list,
    faction_by_id,
    map_data,
    towns_by_ruler,
    player,
    town,
  );
}

export function restricted_build_fallback_towns(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  ability_templates: Data,
  player: Player,
  fallback_range: any,
  include_shared = true,
) {
  fallback_range = integer(fallback_range || 0);
  if (fallback_range <= 0) {
    return new Set<any>();
  }
  const source_towns = present(include_shared)
    ? organization_towns_for_player(map_data, faction_by_id, players, player)
    : listOf(Object.keys(player?.organizations ?? {}));
  if (!present(source_towns)) {
    return new Set<any>();
  }
  let max_steps = fallback_range + integer(player?.build_range_bonus ?? 0);
  if (present(player_has_ability(faction_by_id, ability_templates, player.faction_id, player.base, "安全屋"))) {
    max_steps += 1;
  }
  return towns_within_steps(map_data, source_towns, max_steps);
}

export function active_era_effects(active_era_details: any) {
  let side, effect;
  const effects: any[] = [];
  for (const detail of active_era_details) {
    for ([side, effect] of entries(detail.effects ?? {})) {
      effects.push([detail, side, effect ?? {}]);
    }
  }
  return effects;
}
