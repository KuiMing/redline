import { contains, isRecord, listOf, lookup, present, size, type Data } from "./collections.ts";
import { towns_for_region_alias } from "./map-rules.ts";

export const _STATIC_SEMANTIC_POOLS: Data = {
  任意英美城鎮: ["華盛頓", "紐約", "多倫多", "卡加利", "溫哥華", "舊金山", "洛杉磯", "倫敦"],
  任意南洋: ["曼谷", "吉隆坡", "新加坡", "雅加達", "河內", "胡志明市", "仰光"],
  任意南洋城鎮: ["曼谷", "吉隆坡", "新加坡", "雅加達", "河內", "胡志明市", "仰光"],
  任意東洋: ["東京", "大阪", "福岡", "札幌", "仙臺", "沖繩", "首爾", "釜山"],
};

export const _REGION_ALIAS_SEMANTIC_LABELS: Data = { 任意牆內: "china", 任意牆內城鎮: "china" };

export function _semantic_base_pool(map_data: Data, towns_by_ruler: Record<string, string[]>, label: any) {
  const region = lookup(_REGION_ALIAS_SEMANTIC_LABELS, label);
  if (region != null) {
    return towns_for_region_alias(map_data, towns_by_ruler, region);
  }
  return lookup(_STATIC_SEMANTIC_POOLS, label, []);
}

export function classify_base_options(faction: Data): [string, string[]] {
  let name;
  const bases = faction.bases ?? [];
  const names: any[] = [];
  for (const b of bases) {
    if (isRecord(b)) {
      name = b.name ?? null;
    } else {
      name = b;
    }
    if (present(name)) {
      names.push(name);
    }
  }
  const tags = new Set(listOf(faction.tags ?? []));
  if ((faction.id ?? null) === "hong_kong") {
    return ["special", names];
  }
  if (listOf(names).some((name) => present(name.startsWith("任意")))) {
    return ["flex", names];
  }
  if (contains(tags, "flex_base")) {
    return ["flex", names];
  }
  const first_base = present(bases) ? bases[0] : null;
  if (size(names) === 1 && isRecord(first_base) && (first_base.type ?? null) === "fixed") {
    return ["fixed", names];
  }
  return ["candidate", names];
}

export function resolve_starting_base(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  can_develop: any,
  faction: Data,
  used: any,
) {
  let kind, names;
  [kind, names] = classify_base_options(faction);
  const towns = map_data.towns ?? {};
  if (["fixed", "candidate", "special"].includes(kind)) {
    for (const name of names) {
      if (contains(towns, name) && !contains(used, name) && can_develop(faction.id ?? null, name)) {
        return name;
      }
    }
    return null;
  }
  if (kind === "flex") {
    for (const label of names) {
      const pool = _semantic_base_pool(map_data, towns_by_ruler, label);
      for (const town of pool) {
        if (contains(towns, town) && !contains(used, town) && can_develop(faction.id ?? null, town)) {
          return town;
        }
      }
    }
    return null;
  }
  return null;
}

export function base_option_to_towns(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  can_develop: any,
  faction: Data,
  option_name: any,
) {
  const towns = map_data.towns ?? {};
  if (contains(towns, option_name)) {
    return can_develop(faction.id ?? null, option_name) ? [option_name] : [];
  }
  const pool = _semantic_base_pool(map_data, towns_by_ruler, option_name);
  const ordered: any[] = [];
  const seen = new Set<any>();
  for (const town of pool) {
    if (contains(towns, town) && !contains(seen, town) && can_develop(faction.id ?? null, town)) {
      seen.add(town);
      ordered.push(town);
    }
  }
  return ordered;
}

export function candidate_base_names(
  map_data: Data,
  towns_by_ruler: Record<string, string[]>,
  can_develop: any,
  faction: Data,
) {
  if (["uyghur_family", "tibet_family"].includes(faction.id ?? null)) {
    return listOf(faction.bases ?? [])
      .filter((b) => present(b.name ?? null))
      .map((b) => b.name ?? null);
  }
  const [, names] = classify_base_options(faction);
  const candidates: any[] = [];
  const seen = new Set<any>();
  for (const option_name of names) {
    for (const town of base_option_to_towns(map_data, towns_by_ruler, can_develop, faction, option_name)) {
      if (!contains(seen, town)) {
        seen.add(town);
        candidates.push(town);
      }
    }
  }
  return candidates;
}
