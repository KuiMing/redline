import { parse } from "csv-parse/sync";

// Raw contents of the corresponding files under data/.
export type PresentationData = {
  factions: string; // factions/all_faction.integrated.v2.json
  eras: string; // era_structured.v1.1.json
  eraCards: string; // cards/event_and_era_cards.v1.1.json
  map: string; // map.json
  actionCsv: string; // raw/action_cards.csv
  supportCsv: string; // raw/support_cards.csv
};

export type Presentation = {
  factions: { categories: Category[] }; // GET /factions
  cardPresentation: { cards: Record<string, Card> }; // GET /card-presentation
};

type Ability = Record<string, unknown> & { ref?: string; name_override?: string };
type Faction = {
  id: string;
  name: string;
  camp: string;
  variant?: string;
  abilities?: Ability[];
  bases?: (string | { name: string; variant_faction?: string })[];
  variant_details?: Record<string, Faction>;
  era_stage?: EraStage;
};
type Category = {
  id: string;
  label: string;
  mode: "direct" | "variant";
  options: (Faction & { base_options: string[]; base_resolved: Record<string, string[]> })[];
};
type Era = { id: string; name: string; trigger?: { camp?: string } };
type EraStage = {
  id: string;
  name: string;
  summary_text: string;
  trigger_text: string;
  success_text: string;
  fail_text: string;
};
type SupportVariant = {
  tier3_region: string;
  tier3_text: string;
  tier2_regions: string[];
  tier2_text: string;
  tier1_text: string;
  copies: string;
};
type Card = {
  name: string;
  color: string;
  kind: string;
  strength: string;
  cost_text: string;
  effect_text: string;
  resource_text: string;
  position_text: string;
  meaning_text: string;
  count_text: string;
  support_variants?: SupportVariant[];
};

export function buildPresentation(data: PresentationData): Presentation {
  return {
    factions: { categories: buildCategories(data) },
    cardPresentation: { cards: buildCards(data.actionCsv, data.supportCsv) },
  };
}

function eraStages(data: PresentationData) {
  const { eras = [] }: { eras?: Era[] } = JSON.parse(data.eras);
  const cards: string[][] = JSON.parse(data.eraCards);
  const byName = new Map<string, string[]>();
  for (const row of cards) {
    if (Array.isArray(row) && row.length >= 5 && typeof row[0] === "string" && row[0].startsWith("[")) {
      byName.set(row[0], row);
    }
  }
  const stages = new Map<string, EraStage>();
  for (const { id, name, trigger } of eras) {
    if (!trigger?.camp) continue;
    const [, summary_text = "", trigger_text = "", success_text = "", fail_text = ""] = byName.get(name) ?? [];
    stages.set(trigger.camp, { id, name, summary_text, trigger_text, success_text, fail_text });
  }
  return stages;
}

function basePools(map: string) {
  const { towns }: { towns?: Record<string, { ruler?: string[] }> } = JSON.parse(map);
  const inside = Object.entries(towns ?? {})
    .filter(([, info]) => info.ruler?.includes("紅軍"))
    .map(([name]) => name);
  const south = ["曼谷", "吉隆坡", "新加坡", "雅加達", "河內", "胡志明市", "仰光"];
  return new Map([
    ["任意牆內", inside],
    ["任意牆內城鎮", inside],
    ["任意英美城鎮", ["華盛頓", "紐約", "多倫多", "卡加利", "溫哥華", "舊金山", "洛杉磯", "倫敦"]],
    ["任意南洋", south],
    ["任意南洋城鎮", south],
    ["任意東洋", ["東京", "大阪", "福岡", "札幌", "仙臺", "沖繩", "首爾", "釜山"]],
  ]);
}

// Initial choices differ from the full list of bases a faction can use in play.
const initialBases = new Map([
  ["mongol", ["烏蘭巴托", "東京", "紐約"]],
  ["manchuria", ["東京", "舊金山", "海參崴"]],
  ["kazakh", ["阿拉木圖"]],
  ["hong_kong", ["香港城"]],
  ["uyghur_family", ["伊斯坦堡", "慕尼黑", "華盛頓", "阿拉木圖"]],
  ["tibet_family", ["達蘭薩拉", "德拉敦", "哲古宗"]],
]);

function buildCategories(data: PresentationData): Category[] {
  const {
    factions,
    ability_templates: templates = {},
  }: {
    factions: Faction[];
    ability_templates?: Record<string, Ability>;
  } = JSON.parse(data.factions);
  const byId = new Map(factions.map((f) => [f.id, f]));
  const stages = eraStages(data);
  const pools = basePools(data.map);

  function resolve(id: string): Faction {
    const faction = byId.get(id);
    if (!faction) throw new Error(`Missing faction: ${id}`);
    const abilities = (faction.abilities ?? []).map((ability) => {
      if (!ability?.ref) return ability;
      const { ref, ...overrides } = ability;
      const merged = { ...templates[ref], ...overrides };
      if (ability.name_override) merged.name = ability.name_override;
      return merged;
    });
    const era_stage = stages.get(faction.camp);
    return { ...faction, abilities, ...(era_stage && { era_stage }) };
  }

  function family(camp: string, name: string, variants: string[]): Faction {
    const bases = [];
    const variant_details: Record<string, Faction> = {};
    for (const id of variants) {
      const variant = resolve(id);
      const base = variant.bases?.find((b) => typeof b !== "string" && b.name);
      const town = base && typeof base !== "string" ? base.name : variant.variant;
      if (!town) continue;
      bases.push({ name: town, variant_faction: id });
      variant_details[town] = variant;
    }
    const era_stage = stages.get(camp);
    return { id: `${camp}_family`, name, camp, bases, variant_details, ...(era_stage && { era_stage }) };
  }

  function option(faction: Faction) {
    const names = (faction.bases ?? []).map((b) => (typeof b === "string" ? b : b.name)).filter(Boolean);
    const base_options = [...new Set(initialBases.get(faction.id) ?? names)];
    const base_resolved = Object.fromEntries(
      base_options.map((name) => {
        const towns = pools.get(name);
        return [name, towns?.length ? [...towns] : [name]];
      }),
    );
    return { ...faction, base_options, base_resolved };
  }

  function direct(id: string, label: string, faction = resolve(id)): Category {
    return { id, label, mode: "direct", options: [option(faction)] };
  }
  const uyghur = family("uyghur", "維吾爾", [
    "uyghur_istanbul",
    "uyghur_munich",
    "uyghur_washington",
    "uyghur_almaty",
  ]);
  const tibet = family("tibet", "西藏", ["tibet_dharamsala", "tibet_dehradun", "tibet_chogu"]);
  return [
    direct("red_army", "紅軍"),
    {
      id: "taiwan",
      label: "臺灣",
      mode: "variant",
      options: ["taiwan_green", "taiwan_blue"].map(resolve).map(option),
    },
    direct("hong_kong", "香港"),
    direct("uyghur", uyghur.name, uyghur),
    direct("tibet", tibet.name, tibet),
    direct("manchuria", "滿洲"),
    direct("mongol", "蒙古"),
    direct("kazakh", "哈薩克"),
    {
      id: "rebel",
      label: "反賊",
      mode: "variant",
      options: factions.filter((f) => f.camp === "rebel").map((f) => option(resolve(f.id))),
    },
  ];
}

function csvRows(csv: string): string[][] {
  return parse(csv.replace(/\r\n?/g, "\n"), { from: 2, relax_column_count: true });
}

function buildCards(actionCsv: string, supportCsv: string): Record<string, Card> {
  const cards = new Map<string, Card>();
  for (const row of csvRows(actionCsv)) {
    if (row.length < 10 || !row[1]) continue;
    const [
      ,
      name,
      color,
      kind,
      strength,
      cost_text,
      effect_text,
      resource_text,
      position_text,
      meaning_text,
      count_text = "",
    ] = row;
    cards.set(name, {
      name,
      color,
      kind,
      strength,
      cost_text,
      effect_text,
      resource_text,
      position_text,
      meaning_text,
      count_text,
    });
  }

  const supports = new Map<string, { cost: string; variants: SupportVariant[] }>();
  for (const row of csvRows(supportCsv)) {
    if (row.length < 9 || !row[0]) continue;
    const [name, cost, tier3_region, tier3_text, regions, tier2_text, , tier1_text, copies] = row;
    const tier2_regions = regions
      .split("、")
      .map((region) => region.trim())
      .filter(Boolean);
    const support = supports.get(name) ?? { cost, variants: [] };
    support.variants.push({ tier3_region, tier3_text, tier2_regions, tier2_text, tier1_text, copies });
    supports.set(name, support);
  }
  for (const [name, { cost, variants }] of supports) {
    const first = variants[0];
    const effect = [
      `III級（${first.tier3_region}主導）：${first.tier3_text}`,
      ...variants.map(
        (v) => `II級（${v.tier2_regions.join("/")}其一主導，此變體${v.copies}張）：${v.tier2_text}`,
      ),
      `I級（皆未主導）：${first.tier1_text}`,
    ];
    cards.set(name, {
      name,
      color: "奧援",
      kind: "奧援",
      strength: "特殊",
      cost_text: cost,
      effect_text: effect.join("\n"),
      resource_text: "依效果而定",
      position_text: "隨機購買區",
      meaning_text: "奧援卡",
      count_text: String(variants.reduce((sum, v) => sum + Number(v.copies), 0)),
      support_variants: variants,
    });
  }
  cards.set("紅軍奧援", {
    name: "紅軍奧援",
    color: "奧援",
    kind: "奧援",
    strength: "特殊",
    cost_text: "起始牌",
    effect_text:
      "行動：抽1張牌。若您為紅軍，打出後將本牌放進任一反共陣營玩家棄牌堆；若您為反共陣營玩家，打出後將本牌放進紅軍棄牌堆。",
    resource_text: "提供1資金+1宣傳；打出後依陣營放入對應棄牌堆",
    position_text: "起始牌",
    meaning_text: "會轉移至對立陣營棄牌堆的特殊奧援卡",
    count_text: "1",
  });
  return Object.fromEntries(cards);
}
