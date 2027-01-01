import { describe, expect, it, vi } from "vitest";
import { buildPresentation } from "./presentation.ts";

async function raw(path: string) {
  return (await vi.importActual<{ default: string }>(`../../data/${path}?raw`)).default;
}

const data = {
  factions: await raw("factions/all_faction.integrated.v2.json"),
  eras: await raw("era_structured.v1.1.json"),
  eraCards: await raw("cards/event_and_era_cards.v1.1.json"),
  map: await raw("map.json"),
  actionCsv: await raw("raw/action_cards.csv"),
  supportCsv: await raw("raw/support_cards.csv"),
};
const {
  factions: { categories },
  cardPresentation: { cards },
} = buildPresentation(data);

function faction(id: string) {
  const option = categories.flatMap((c) => c.options).find((o) => o.id === id);
  if (!option) throw new Error(`Missing option: ${id}`);
  return option;
}

describe("GET /factions", () => {
  it("preserves picker order, modes, and resolved ability overrides", () => {
    expect(categories.map((c) => c.id)).toEqual([
      "red_army",
      "taiwan",
      "hong_kong",
      "uyghur",
      "tibet",
      "manchuria",
      "mongol",
      "kazakh",
      "rebel",
    ]);
    expect(categories.filter((c) => c.mode === "variant").map((c) => c.id)).toEqual(["taiwan", "rebel"]);
    expect(categories[1].options.map((o) => o.id)).toEqual(["taiwan_green", "taiwan_blue"]);
    const ability = faction("taiwan_green").abilities?.find((a) => a.name === "本土社團");
    expect(ability).toMatchObject({
      name_override: "本土社團",
      type: "triggered",
      tags: ["engine", "build", "draw"],
    });
    expect(ability).not.toHaveProperty("ref");
  });

  it("nests family variants by base and attaches the printed era to both levels", () => {
    const family = faction("uyghur_family");
    expect(family.base_options).toEqual(["伊斯坦堡", "慕尼黑", "華盛頓", "阿拉木圖"]);
    expect(family.bases).toContainEqual({ name: "慕尼黑", variant_faction: "uyghur_munich" });
    expect(family.era_stage).toMatchObject({
      id: "uyghur",
      name: "[維吾爾]莎車大屠殺",
      trigger_text: "[突厥戰士踏遍七城]維吾爾在牆內擁有至少7個有效組織",
    });
    expect(family.variant_details?.慕尼黑).toMatchObject({ id: "uyghur_munich", era_stage: family.era_stage });
    expect(family.variant_details?.慕尼黑).not.toHaveProperty("base_options");
    expect(faction("tibet_family").variant_details?.哲古宗.id).toBe("tibet_chogu");
    expect(faction("red_army")).not.toHaveProperty("era_stage");
  });

  it("limits starting bases and expands both spellings of semantic pools in map order", () => {
    expect(faction("hong_kong").base_resolved).toEqual({ 香港城: ["香港城"] });
    const inside = faction("liberals").base_resolved.任意牆內城鎮;
    expect(inside).toContain("北京");
    expect(inside).not.toContain("臺北");
    expect(faction("republican").base_resolved.任意牆內).toEqual(inside);
    expect(faction("republican").base_resolved.任意南洋).toEqual(
      faction("new_left").base_resolved.任意南洋城鎮,
    );
    expect(faction("minyun").base_resolved.任意東洋).toEqual([
      "東京",
      "大阪",
      "福岡",
      "札幌",
      "仙臺",
      "沖繩",
      "首爾",
      "釜山",
    ]);
  });
});

describe("GET /card-presentation", () => {
  it("maps all printed action fields and includes the special starter", () => {
    expect(Object.keys(cards)).toHaveLength(55);
    expect(cards.合作談判).toEqual({
      name: "合作談判",
      color: "藍",
      kind: "指揮",
      strength: "乙級",
      cost_text: "資金2+宣傳2",
      effect_text: "選擇任1位玩家，您與該玩家各抽1張牌。您獲得2點宣傳。",
      resource_text: "宣傳1",
      position_text: "隨機購買區",
      meaning_text: "有建設性的合作提議",
      count_text: "5",
    });
    expect(cards.紅軍奧援).toMatchObject({
      count_text: "1",
      position_text: "起始牌",
      resource_text: "提供1資金+1宣傳；打出後依陣營放入對應棄牌堆",
    });
  });

  it("retains each support printing rather than merging its tier II regions", () => {
    const supports = Object.values(cards).filter((card) => card.support_variants);
    expect(supports).toHaveLength(8);
    for (const card of supports) {
      expect(card.count_text).toBe("8");
      expect(card.support_variants).toHaveLength(2);
    }
    expect(cards.英美奧援.effect_text).toBe(
      [
        "III級（英美主導）：獲得3點資金。",
        "II級（歐洲/天方其一主導，此變體4張）：獲得2點資金。",
        "II級（東洋/臺灣其一主導，此變體4張）：獲得2點資金。",
        "I級（皆未主導）：獲得1點資金。",
      ].join("\n"),
    );
  });

  it("handles quoted CSV cells, missing count, and short or unnamed rows", () => {
    const result = buildPresentation({
      ...data,
      actionCsv: 'header\r\n1,short\r\n2,card,red,kind,III,cost,"two,\r\n""lines""",money,here,meaning\r\n',
      supportCsv:
        "header\n,cost,place,text,regions,second,,first,1\nAid,cost,place,text, A 、 、B ,second,,first,3",
    }).cardPresentation.cards;
    expect(Object.keys(result)).toEqual(["card", "Aid", "紅軍奧援"]);
    expect(result.card).toMatchObject({ effect_text: 'two,\n"lines"', count_text: "" });
    expect(result.Aid.support_variants?.[0].tier2_regions).toEqual(["A", "B"]);
  });
});
