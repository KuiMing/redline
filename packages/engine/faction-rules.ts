import { contains, entries, isRecord, listOf, lookup, present, type Data } from "./collections.ts";
import { type Player } from "./models.ts";

export const _CAMP_TOKEN_BY_CAMP: Data = {
  red_army: "紅軍",
  taiwan: "臺灣",
  hong_kong: "香港",
  manchuria: "滿洲",
  mongol: "蒙古",
  kazakh: "哈薩克",
  tibet: "藏國",
  uyghur: "維吾爾",
  rebel: "反賊",
};

export const _CANONICAL_FACTION_NAME_TO_ID: Data = {
  地下教會: "underground_church",
  性別革命: "gender_revolution",
  客家: "hakka",
  潮汕: "chaoshan",
  閩: "min",
  吳越: "wuyue",
  滇: "dian",
  滬: "hu",
  粵: "yue",
  澳門: "aomen",
  綠線臺灣: "taiwan_green",
  藍線臺灣: "taiwan_blue",
  民國派: "republican",
};

export const _ABILITY_TEXT_ALIAS_MAPPING: Data = {
  商貿組織: { ref: "first_money_draw", name_override: "商貿組織" },
  展現實力: { ref: "combo_three_unique", name_override: "展現實力" },
  殉道者: { ref: "martyr_draw", name_override: "殉道者" },
  青山里: { ref: "martyr_draw", name_override: "青山里" },
  星星之火: { ref: "first_propaganda_draw", name_override: "星星之火" },
  民族調和: { ref: "first_propaganda_draw", name_override: "民族調和" },
  基金會: { ref: "first_money_gain2", name_override: "基金會" },
  共合會: { ref: "first_money_gain2", name_override: "共合會" },
  本土社團: { ref: "on_build_draw_inner", name_override: "本土社團" },
  民國之心: { ref: "on_build_draw_inner_or_nanyang", name_override: "民國之心" },
  還我河山: { ref: "on_build_draw", name_override: "還我河山" },
};

export const _ABILITY_TEXT_DIRECT_MAPPING: Data = {
  華文傳媒: { name: "華文傳媒", type: "passive", effect: "可以用資金支付宣傳。" },
  各界資助: { name: "各界資助", type: "setup", effect: "在遊戲開始時額外將1張資助者洗入起始牌庫。" },
  民主陣線: { name: "民主陣線", type: "activated", effect: "您可以用2點任意資源購買已被移除的任1張牌。" },
  立場試探: {
    name: "立場試探",
    type: "activated",
    effect: "展示牌庫頂牌；若購買費用為奇數則加入手牌，若為偶數則放入棄牌堆。",
  },
  賭徒耳語: {
    name: "賭徒耳語",
    type: "activated",
    effect: "將1張手牌放進牌庫底，猜牌庫頂牌購買費用奇偶；若猜中獲得3點宣傳與3點資金。",
  },
  活動家: { name: "活動家", type: "setup", effect: "在遊戲開始時額外將2張宣傳家洗入起始牌庫。" },
  人同此心: {
    name: "人同此心",
    type: "triggered",
    effect: "當您每回合第1次打出購買費用含宣傳的牌時，獲得2點宣傳。",
  },
  共享組織: { name: "共享組織", type: "passive", effect: "可與指定陣營共用組織。" },
  非暴力: { name: "非暴力", type: "restriction", effect: "禁止持有武裝類卡牌。" },
  民族祭儀: {
    name: "民族祭儀",
    type: "activated",
    effect:
      "將1張手牌放進牌庫底，猜牌庫頂牌購買費用奇偶並展示；猜中獲得2點宣傳與2點資金，沒猜中獲得2點宣傳或2點資金。",
  },
  紅軍派系: {
    name: "紅軍派系",
    type: "activated",
    effect: "每回合可檢視1次牌庫頂3張牌，將其以任意順序放回牌庫頂，並抽1張牌。",
  },
};

export function resolve_ability_ref(ability_templates: Data, ability: Data) {
  let template;
  if (isRecord(ability) && present(ability.ref ?? null)) {
    template = { ...lookup(ability_templates, ability.ref ?? null, {}) };
    Object.assign(template, Object.fromEntries(entries(ability).filter(([k, v]) => k !== "ref")));
    if (present(ability.name_override ?? null)) {
      template.name = ability.name_override;
    }
    return template;
  }
  return isRecord(ability) ? ability : null;
}

export function resolve_ability_text(ability_templates: Data, text: any) {
  if (!(typeof text === "string") || !contains(text, "【") || !contains(text, "】")) {
    return null;
  }
  const name = text.slice(text.indexOf("【") + 1).split("】")[0];
  const mapped = lookup(_ABILITY_TEXT_ALIAS_MAPPING, name);
  if (present(mapped)) {
    return resolve_ability_ref(ability_templates, mapped);
  }
  return lookup(_ABILITY_TEXT_DIRECT_MAPPING, name);
}

export function resolve_faction_abilities(faction_by_id: Data, ability_templates: Data, faction_id: string) {
  let item;
  const faction = lookup(faction_by_id, faction_id, {});
  const resolved: any[] = [];
  for (const ability of faction.abilities ?? []) {
    item = resolve_ability_ref(ability_templates, ability);
    if (present(item)) {
      resolved.push(item);
    }
  }
  for (const text of faction.abilities_text ?? []) {
    item = resolve_ability_text(ability_templates, text);
    if (present(item)) {
      resolved.push(item);
    }
  }
  return resolved;
}

export function player_base_data(faction_by_id: Data, player_faction_id: string, player_base: any) {
  const faction = lookup(faction_by_id, player_faction_id, {});
  for (const base of faction.bases ?? []) {
    if (isRecord(base) && (base.name ?? null) === player_base) {
      return base;
    }
  }
  return null;
}

export function player_effective_abilities(
  faction_by_id: Data,
  ability_templates: Data,
  player_faction_id: string,
  player_base: any,
) {
  const abilities = listOf(resolve_faction_abilities(faction_by_id, ability_templates, player_faction_id));
  const base = player_base_data(faction_by_id, player_faction_id, player_base);
  if (base) {
    abilities.push(...(base.abilities ?? []));
  }
  return abilities;
}

export function player_has_ability(
  faction_by_id: Data,
  ability_templates: Data,
  player_faction_id: string,
  player_base: any,
  name: string,
) {
  const abilities = player_effective_abilities(
    faction_by_id,
    ability_templates,
    player_faction_id,
    player_base,
  );
  return listOf(abilities).some((a) => isRecord(a) && (a.name ?? null) === name);
}

export function camp_token_for_faction_id(faction_by_id: Data, faction_id: string) {
  const faction = lookup(faction_by_id, faction_id, {});
  const camp = faction.camp ?? null;
  return lookup(_CAMP_TOKEN_BY_CAMP, camp);
}

export function canonical_faction_name_to_id(name: string) {
  return lookup(_CANONICAL_FACTION_NAME_TO_ID, name, name);
}

export function player_camp(faction_by_id: Data, player: Player) {
  const faction = lookup(faction_by_id, player?.faction_id ?? null, {});
  return faction.camp || (player?.faction_id ?? null);
}

export function player_matches_camp(faction_by_id: Data, player: Player, camp: string) {
  if (!present(camp)) {
    return true;
  }
  return player_camp(faction_by_id, player) === camp || (player?.faction_id ?? null) === camp;
}

export function players_matching_camp(faction_by_id: Data, players: Player[], camp: string) {
  return listOf(players).filter((player) => present(player_matches_camp(faction_by_id, player, camp)));
}

export function factions_sharing_with(faction_by_id: Data, faction_id: string) {
  const faction = lookup(faction_by_id, faction_id, {});
  const shared = new Set(
    listOf(faction.shared_organizations_with ?? []).map((x) => canonical_faction_name_to_id(x)),
  );
  for (const text of faction.special_rules ?? []) {
    if (contains(text, "共用組織")) {
      if (contains(text, "粵、澳門")) {
        for (const item of ["yue", "aomen"]) {
          shared.add(item);
        }
      }
      if (contains(text, "藍線臺灣")) {
        for (const item of ["taiwan_blue"]) {
          shared.add(item);
        }
      }
      if (contains(text, "綠線臺灣")) {
        for (const item of ["taiwan_green"]) {
          shared.add(item);
        }
      }
      if (contains(text, "香港")) {
        for (const item of ["hong_kong"]) {
          shared.add(item);
        }
      }
    }
  }
  return shared;
}
