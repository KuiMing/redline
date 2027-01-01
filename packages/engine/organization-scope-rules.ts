import { contains, entries as pairs, integer, listOf, lookup, present, sum, type Data } from "./collections.ts";
import { factions_sharing_with } from "./faction-rules.ts";
import { is_inside_wall_town, towns_for_region_alias } from "./map-rules.ts";
import { type Player } from "./models.ts";

export function shared_origin_owner(faction_by_id: Data, players: Player[], player: Player, town: string) {
  if (lookup(player.organizations, town, 0) > 0) {
    return player;
  }
  const shared_with = factions_sharing_with(faction_by_id, player.faction_id);
  if (!present(shared_with)) {
    return null;
  }
  for (const other of players) {
    if (other === player) {
      continue;
    }
    if (contains(shared_with, other.faction_id) && lookup(other.organizations, town, 0) > 0) {
      return other;
    }
  }
  return null;
}

export function shared_org_count(faction_by_id: Data, players: Player[], player: Player, town: string) {
  const owner = shared_origin_owner(faction_by_id, players, player, town);
  return owner != null ? 1 : 0;
}

export function town_has_shared_org_access(
  faction_by_id: Data,
  players: Player[],
  player: Player,
  town: string,
): boolean {
  return shared_origin_owner(faction_by_id, players, player, town) != null;
}

export function town_blocks_movement_for_player(
  faction_by_id: Data,
  players: Player[],
  player: Player,
  town: string,
): boolean {
  const friendly_factions = new Set([player.faction_id]);
  for (const item of factions_sharing_with(faction_by_id, player.faction_id)) {
    friendly_factions.add(item);
  }
  for (const other of players) {
    if (contains(friendly_factions, other.faction_id)) {
      continue;
    }
    if (lookup(other.organizations, town, 0) > 0) {
      return true;
    }
  }
  return false;
}

export function organization_towns_for_player(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  player: Player,
) {
  if (player == null) {
    return [];
  }
  return listOf(map_data.towns ?? {}).filter(
    (town) => shared_org_count(faction_by_id, players, player, town) > 0,
  );
}

export function player_organization_scope_counts(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  include_shared = false,
) {
  let entries;

  if (player == null) {
    return { total: 0, inside_wall: 0, outside_wall: 0 };
  }
  if (present(include_shared)) {
    entries = listOf(organization_towns_for_player(map_data, faction_by_id, players, player)).map((town) => [
      town,
      1,
    ]);
  } else {
    entries = pairs(player?.organizations ?? {})
      .filter(([town, count]) => integer(count || 0) > 0)
      .map(([town, count]) => [town, integer(count || 0)]);
  }
  const inside = sum(
    listOf(entries)
      .filter(([town, count]) => is_inside_wall_town(map_data, town))
      .map(([town, count]) => count),
  );
  const total = sum(listOf(entries).map(([_, count]) => count));
  return { total, inside_wall: inside, outside_wall: total - inside };
}

export function player_ruler_organization_counts(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  include_shared = true,
) {
  const counts: Data = {};
  const towns = present(include_shared)
    ? organization_towns_for_player(map_data, faction_by_id, players, player)
    : listOf(Object.keys(player?.organizations ?? {}));
  for (const town of towns) {
    const town_data = lookup(map_data.towns ?? {}, town, {});
    for (const ruler of town_data.ruler ?? []) {
      counts[ruler] = lookup(counts, ruler, 0) + 1;
    }
  }
  return counts;
}

export function player_ruler_leadership(
  map_data: Data,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  include_shared = true,
) {
  let ruler: string, own_count;

  const counts_by_player = Object.fromEntries(
    listOf(players).map((other) => [
      other.id,
      player_ruler_organization_counts(map_data, faction_by_id, players, other, include_shared),
    ]),
  );
  const own_counts = lookup(counts_by_player, player.id, {});
  const leaders = new Set<any>();
  for ([ruler, own_count] of pairs(own_counts)) {
    if (own_count <= 0) {
      continue;
    }
    const maximum = Math.max(
      0,
      ...listOf(Object.values(counts_by_player)).map((counts) => lookup(counts, ruler, 0)),
    );
    if (own_count === maximum) {
      leaders.add(ruler);
    }
  }
  return leaders;
}

export function player_ruler_presence(map_data: Data, faction_by_id: Data, players: Player[], player: Player) {
  return new Set(listOf(player_ruler_organization_counts(map_data, faction_by_id, players, player)));
}

export function player_region_org_count(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  region: string,
) {
  if (["china", "牆內"].includes(region)) {
    return player_organization_scope_counts(map_data, faction_by_id, players, player, false).inside_wall;
  }
  const region_towns = new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, region)));
  return sum(
    listOf(player?.organizations ?? {})
      .filter((town) => contains(region_towns, town))
      .map((town) => 1),
  );
}

export function player_requirement_org_count(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  requirement: any,
) {
  if (present(requirement.region ?? null)) {
    return player_region_org_count(
      map_data,
      towns_by_ruler,
      faction_by_id,
      players,
      player,
      requirement.region ?? null,
    );
  }
  if (present(requirement.ruler ?? null)) {
    const ruler = requirement.ruler ?? null;
    return sum(
      listOf(player?.organizations ?? {})
        .filter((town) => contains(lookup(map_data.towns ?? {}, town, {}).ruler ?? [], ruler))
        .map((town) => 1),
    );
  }
  return 0;
}
