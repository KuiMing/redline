import { contains, entries, listOf, lookup, present, type Data } from "./collections.ts";

export const REGION_ALIAS_TO_RULER: Data = {
  china: "紅軍",
  taiwan: "臺灣",
  hong_kong: "紅軍",
  southeast_asia: "南洋",
  manchuria: "滿洲",
  outer_manchuria: "北國",
  mongolian_plateau: "蒙古",
  inner_mongolia: "紅軍",
  turkestan: "紅軍",
  tibet_region: "藏國",
  india: "印度",
  middle_east: "天方",
  japan: "東洋",
  korean_peninsula: "東洋",
  trans_siberian: "北國",
  anglo_america: "英美",
  europe: "歐洲",
};

export function is_inside_wall_town(map_data: Data, town: string): boolean {
  const town_data = lookup(map_data.towns ?? {}, town, {});
  return contains(town_data.ruler ?? [], "紅軍");
}

export function town_neighbors(map_data: Data, town: string) {
  if (!present(town)) {
    return new Set<any>();
  }
  const entry = lookup(map_data.towns ?? {}, town, {}) ?? {};
  return new Set([...new Set(listOf(entry.road ?? [])), ...new Set(listOf(entry.rail ?? []))]);
}

export function towns_within_steps(map_data: Data, origins: any, max_steps = 1) {
  let town, dist;
  origins = listOf(origins ?? []).filter((town) => contains(map_data.towns ?? {}, town));
  if (max_steps < 0 || !present(origins)) {
    return new Set<any>();
  }
  const seen = new Set(listOf(origins));
  const frontier = listOf(origins).map((town) => [town, 0]);
  while (present(frontier)) {
    [town, dist] = frontier.shift()!;
    if (dist >= max_steps) {
      continue;
    }
    for (const nxt of town_neighbors(map_data, town)) {
      if (!contains(seen, nxt)) {
        seen.add(nxt);
        frontier.push([nxt, dist + 1]);
      }
    }
  }
  return seen;
}

export function towns_for_region_alias(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  region: string,
) {
  const ruler = lookup(REGION_ALIAS_TO_RULER, region, region);
  const towns = listOf(lookup(towns_by_ruler, ruler, []));
  if (present(towns)) {
    return towns;
  }
  const camp_towns = entries(map_data.towns ?? {})
    .filter(([town, info]) => contains(info.camp ?? [], ruler))
    .map(([town, info]) => town);
  camp_towns.sort();
  return camp_towns;
}

export function town_matches_region_alias(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  town: string,
  region: string | null,
): boolean {
  if (!region) {
    return true;
  }
  return contains(new Set(listOf(towns_for_region_alias(map_data, towns_by_ruler, region))), town);
}
