import { contains, integer, intersection, listOf, present, size, type Data } from "./collections.ts";
import { player_has_ability } from "./faction-rules.ts";
import { town_matches_region_alias, towns_within_steps } from "./map-rules.ts";
import { type Player } from "./models.ts";
import { organization_towns_for_player, shared_origin_owner } from "./organization-scope-rules.ts";

export function can_dissolve_base_target(target_owner: any, town: string) {
  if (town !== (target_owner?.base ?? null)) {
    return [true, null];
  }
  if ((target_owner?.faction_id ?? null) === "red_army") {
    return [true, null];
  }
  return [false, "Non-Red-Army bases cannot be dissolved"];
}

export function _target_owner_has_mongol_shield(
  faction_by_id: Data,
  ability_templates: Data,
  target_owner: any,
) {
  if (ability_templates == null) {
    return false;
  }
  return player_has_ability(
    faction_by_id,
    ability_templates,
    target_owner?.faction_id ?? null,
    target_owner?.base ?? null,
    "盟旗學校",
  );
}

export function target_players_for_interaction(
  players: Player[],
  player: Player,
  target_player_id: string | null = null,
) {
  if (target_player_id != null) {
    const target = listOf(players).find((p) => (p?.id ?? null) === target_player_id) ?? null;
    return target != null && target !== player ? [target] : [];
  }
  return listOf(players).filter((other) => other !== player);
}

export function player_has_org_within_steps_of_player(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  source_player: Player,
  target_player: Player,
  max_steps = 1,
  target_region: string | null = null,
  include_shared_source = true,
) {
  const source_towns = present(include_shared_source)
    ? organization_towns_for_player(map_data, faction_by_id, players, source_player)
    : listOf(source_player.organizations);
  const target_towns = new Set(
    listOf(target_player.organizations).filter((town) =>
      present(town_matches_region_alias(map_data, towns_by_ruler, town, target_region)),
    ),
  );
  if (!present(source_towns) || !present(target_towns)) {
    return false;
  }
  const reachable = towns_within_steps(map_data, source_towns, max_steps);
  return present(intersection(reachable, target_towns));
}

export function find_target_town_within_steps_of_player(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  source_player: Player,
  target_player: Player,
  max_steps = 1,
  target_region: string | null = null,
) {
  const source_towns = organization_towns_for_player(map_data, faction_by_id, players, source_player);
  if (!present(source_towns)) {
    return null;
  }
  const reachable = towns_within_steps(map_data, source_towns, max_steps);
  for (const town of organization_towns_for_player(map_data, faction_by_id, players, target_player)) {
    const target_owner = shared_origin_owner(faction_by_id, players, target_player, town);
    if (
      target_owner != null &&
      contains(reachable, town) &&
      present(town_matches_region_alias(map_data, towns_by_ruler, town, target_region)) &&
      present(can_dissolve_base_target(target_owner, town)[0])
    ) {
      return town;
    }
  }
  return null;
}

export function interactive_support_dissolve_targets(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  require_self_sacrifice = false,
  max_steps = 1,
  target_players: any = null,
  target_region: string | null = null,
  include_shared_source = false,
  ability_templates: Data | null = null,
  pre_reserved_shield_discards = 0,
  exclude_target_keys: any = null,
) {
  const targets: any[] = [];
  const seen_physical_targets = new Set<any>();
  const excluded_keys = new Set(listOf(exclude_target_keys ?? []));
  const opponents =
    target_players != null ? listOf(target_players) : listOf(players).filter((other) => other !== player);
  const source_towns = present(include_shared_source)
    ? organization_towns_for_player(map_data, faction_by_id, players, player)
    : listOf(player.organizations);
  const reachable = towns_within_steps(map_data, source_towns, max_steps);
  let available_shield_discards = Math.max(
    0,
    size(player?.hand ?? []) - integer(pre_reserved_shield_discards || 0),
  );
  for (const other of opponents) {
    if (other == null || other === player) {
      continue;
    }
    for (const town of listOf(other.organizations)) {
      const target_owner = other;
      const target_key = [target_owner?.id ?? null, town];
      if (
        target_owner == null ||
        target_owner === player ||
        contains(seen_physical_targets, target_key) ||
        contains(excluded_keys, target_key) ||
        !contains(reachable, town) ||
        !present(town_matches_region_alias(map_data, towns_by_ruler, town, target_region))
      ) {
        continue;
      }
      if (!present(can_dissolve_base_target(target_owner, town)[0])) {
        continue;
      }
      if (present(_target_owner_has_mongol_shield(faction_by_id, ability_templates ?? {}, target_owner))) {
        if (available_shield_discards <= 0) {
          continue;
        }
        available_shield_discards -= 1;
      }
      seen_physical_targets.add(target_key);
      targets.push({
        id: `${other?.id ?? other.name}::${town}`,
        label: `${other.name}｜${town}`,
        player_id: other?.id ?? null,
        town,
        requires_self_sacrifice: require_self_sacrifice,
      });
    }
  }
  return targets;
}

export function interactive_support_dissolve_targets_near_town(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  origin_town: any,
  max_steps = 1,
  target_players: any = null,
  target_region: string | null = null,
  excluded_target: any = null,
  ability_templates: Data | null = null,
  pre_reserved_shield_discards = 0,
  exclude_target_keys: any = null,
) {
  const reachable = towns_within_steps(map_data, [origin_town], max_steps);
  const targets: any[] = [];
  const seen_physical_targets = new Set<any>();
  const excluded_keys = new Set(listOf(exclude_target_keys ?? []));
  if (excluded_target != null) excluded_keys.add(excluded_target);
  const opponents =
    target_players != null ? listOf(target_players) : listOf(players).filter((other) => other !== player);
  let available_shield_discards = Math.max(
    0,
    size(player?.hand ?? []) - integer(pre_reserved_shield_discards || 0),
  );
  for (const other of opponents) {
    if (other == null || other === player) {
      continue;
    }
    for (const town of listOf(other.organizations)) {
      const target_owner = other;
      const target_key = [target_owner?.id ?? null, town];
      if (
        target_owner == null ||
        target_owner === player ||
        contains(seen_physical_targets, target_key) ||
        contains(excluded_keys, target_key) ||
        !contains(reachable, town) ||
        !present(town_matches_region_alias(map_data, towns_by_ruler, town, target_region))
      ) {
        continue;
      }
      if (!present(can_dissolve_base_target(target_owner, town)[0])) {
        continue;
      }
      if (present(_target_owner_has_mongol_shield(faction_by_id, ability_templates ?? {}, target_owner))) {
        if (available_shield_discards <= 0) {
          continue;
        }
        available_shield_discards -= 1;
      }
      seen_physical_targets.add(target_key);
      targets.push({
        id: `${other?.id ?? other.name}::${town}`,
        label: `${other.name}｜${town}`,
        player_id: other?.id ?? null,
        town,
        sacrifice_town: origin_town,
      });
    }
  }
  return targets;
}

export function interactive_support_discard_targets_near(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  max_steps = 1,
  target_players: any = null,
  target_region: string | null = null,
  include_shared_source = false,
) {
  const targets: any[] = [];
  const opponents = target_players != null ? listOf(target_players) : players;
  for (const other of opponents) {
    if (other === player) {
      continue;
    }
    if (!present(other?.hand ?? null)) {
      continue;
    }
    if (
      !present(
        player_has_org_within_steps_of_player(
          map_data,
          towns_by_ruler,
          faction_by_id,
          players,
          player,
          other,
          max_steps,
          target_region,
          include_shared_source,
        ),
      )
    ) {
      continue;
    }
    targets.push({
      id: other?.id ?? null,
      label: other?.name ?? String(other?.id ?? ""),
      player_id: other?.id ?? null,
    });
  }
  return targets;
}

export function interactive_support_sacrifice_towns(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  faction_by_id: Data,
  players: Player[],
  player: Player,
  max_steps = 1,
  target_players: any = null,
  target_region: string | null = null,
  include_shared_source = false,
) {
  const towns: any[] = [];
  const source_towns = present(include_shared_source)
    ? organization_towns_for_player(map_data, faction_by_id, players, player)
    : listOf(player.organizations);
  for (const town of source_towns) {
    const target_owner = present(include_shared_source)
      ? shared_origin_owner(faction_by_id, players, player, town)
      : player;
    if (target_owner == null) {
      continue;
    }
    if (town === (target_owner?.base ?? null)) {
      continue;
    }
    const targets = interactive_support_dissolve_targets_near_town(
      map_data,
      towns_by_ruler,
      faction_by_id,
      players,
      player,
      town,
      max_steps,
      target_players,
      target_region,
      [target_owner?.id ?? null, town],
    );
    if (!present(targets)) {
      continue;
    }
    towns.push({ town, label: `${town}（可瓦解鄰近敵方組織）`, target_count: size(targets) });
  }
  return towns;
}
