import { describe, expect, it } from "vitest";
import { parseAction } from "../protocol/index.ts";
import { candidates } from "./index.ts";

// Relevant fields from Python's default catalogs. Expected orders come from policy.step
// with each rejected attempted_signature excluded, translated to browser messages.
const abilities = ["統戰部", "政工部", "國安部", "中紀委"].map((name) => ({ name, type: "activated" }));
const factions = { categories: [{ options: [{ id: "red_army", abilities }] }] };
const cards = {
  組織經驗丙: { effect_text: "於己方組織1格內建立1個組織。" },
  派遣間諜: { effect_text: "以瓦解1個己方組織為代價，瓦解該組織1格內的1個對手組織。" },
  合作談判: { effect_text: "選擇任1位玩家，您與該玩家各抽1張牌。您獲得2點宣傳。" },
  走漏風聲: {
    effect_text: "選擇1位玩家棄掉其牌庫頂牌，若該牌購買費用為1點以上，則將1張內鬥放進該玩家棄牌堆。",
  },
  追隨者: { effect_text: "無效果。" },
  樂捐者: { effect_text: "無效果。" },
};
const red = { id: "red", name: "RED", faction: "red_army" };
const view = {
  current_player: "RED",
  game_phase: "main",
  turn_phase: "action",
  players: [
    red,
    { id: "a", name: "A", condition_progress: 0.49, organization_counts: { total: 9 } },
    { id: "b", name: "B", condition_progress: 0.5, organization_counts: { total: 1 } },
    { id: "c", name: "C", condition_progress: 0.5, organization_counts: { total: 2 } },
  ],
  red_army_action_limit: 1,
  red_army_action_count: 0,
  red_army_state_security_targets: [],
};
const rank = (state: Record<string, any>) => candidates(state, "red", factions, cards);

describe("Red Army decisions", () => {
  it("ranks only effective submissions, with catalog modes, targets, and original market indices", () => {
    const state = {
      ...view,
      players: [
        {
          ...red,
          hand: ["組織經驗丙", "派遣間諜", "合作談判", "追隨者", "走漏風聲"],
          hand_action_legality: [null, null, null, null, { playable: false }],
        },
        ...view.players.slice(1),
      ],
      red_army_state_security_targets: [{ player_id: "a", town: "天津" }],
      purchase_area: ["分神", "內鬥", "印度奧援", "思想家", "宣傳家", "資助者"],
      purchase_area_affordable: [true, true, true, false, true],
    };
    const original = structuredClone(state);
    expect(rank(state)).toStrictEqual([
      { action: "faction_action", name: "國安部", target_player_id: "a" },
      { action: "play_card", index: 1, mode: "action", target_player_id: "c" },
      { action: "play_card", index: 0, mode: "action" },
      { action: "play_card", index: 2, mode: "action", target_player_id: "c" },
      { action: "buy_card", index: 4 },
      { action: "buy_card", index: 5 },
      { action: "faction_action", name: "政工部", target_player_id: "c" },
      { action: "faction_action", name: "統戰部" },
      { action: "play_card", index: 3, mode: "resource" },
      { action: "play_card", index: 4, mode: "resource", target_player_id: "c" },
      { action: "faction_action", name: "中紀委" },
      { action: "advance" },
    ]);
    expect(state).toStrictEqual(original);
  });

  it("prefers growth over disruption without opposing organizations and honors the ability limit", () => {
    expect(
      rank({
        ...view,
        red_army_action_count: 1,
        players: [
          { ...red, hand: ["組織經驗丙", "派遣間諜"] },
          { id: "a", condition_progress: 0.1 },
        ],
      }),
    ).toStrictEqual([
      { action: "play_card", index: 0, mode: "action" },
      { action: "play_card", index: 1, mode: "action", target_player_id: "a" },
      { action: "advance" },
    ]);
  });

  it("uses the 50% override only when 國安部 is available and announces the highest legal threat", () => {
    const { red_army_state_security_targets, ...legacy } = view;
    const state = {
      ...legacy,
      players: [{ ...red, hand: ["組織經驗丙"] }, ...view.players.slice(1)],
      purchase_area: ["思想家"],
    };
    expect(rank(state)[0]).toStrictEqual({ action: "faction_action", name: "國安部" });
    const noTargets = rank({ ...state, red_army_state_security_targets });
    expect(noTargets[0]).toStrictEqual({ action: "play_card", index: 0, mode: "action" });
    expect(noTargets.some((action) => action.name === "國安部")).toBe(false);
    const targets = ["a", "b", "c"].map((player_id) => ({ player_id }));
    expect(rank({ ...state, red_army_state_security_targets: targets })[0]).toStrictEqual({
      action: "faction_action",
      name: "國安部",
      target_player_id: "c",
    });
  });

  it("deduplicates retries, preserves ties, and prefers ending after four purchases", () => {
    expect(
      rank({
        ...view,
        players: [{ ...red, hand: ["樂捐者", "追隨者"] }, ...view.players.slice(1)],
        map: {
          legal_organization_moves: {
            北京: {
              road: [
                { town: "天津", cost: 1 },
                { town: "天津", cost: 1 },
              ],
              rail: [
                { town: "上海", cost: 2 },
                { town: "武漢", cost: 5 },
              ],
            },
          },
        },
        pending_topdeck_uses: 1,
        purchased_cards_this_turn_count: 4,
        purchase_area: ["思想家"],
      }),
    ).toStrictEqual([
      { action: "faction_action", name: "政工部", target_player_id: "c" },
      { action: "move", from: "北京", to: "天津", mode: "road" },
      { action: "faction_action", name: "統戰部" },
      { action: "use_topdeck_right" },
      { action: "play_card", index: 0, mode: "resource" },
      { action: "play_card", index: 1, mode: "resource" },
      { action: "move", from: "北京", to: "上海", mode: "rail" },
      { action: "faction_action", name: "中紀委" },
      { action: "move", from: "北京", to: "武漢", mode: "rail" },
      { action: "advance" },
      { action: "buy_card", index: 0 },
    ]);
    expect(
      rank({
        ...view,
        red_army_action_count: 1,
        purchased_cards_this_turn_count: 3,
        purchase_area: ["思想家"],
        topdeck_candidates_count: 3,
      }),
    ).toStrictEqual([{ action: "buy_card", index: 0 }, { action: "advance" }]);
  });

  it("uses catalog activation and never reads the opposing hand", () => {
    const catalog = {
      categories: [
        {
          options: [
            {
              id: "red_army",
              abilities: [
                { name: "統戰部", type: "passive" },
                { name: "安全屋", type: "activated" },
                { name: "中紀委" },
              ],
            },
          ],
        },
      ],
    };
    const other = {
      id: "other",
      get hand() {
        throw new Error("private");
      },
    };
    expect(candidates({ ...view, players: [red, other] }, "red", catalog, cards)).toStrictEqual([
      { action: "faction_action", name: "中紀委" },
      { action: "advance" },
    ]);
  });

  it("uses the seat ID even when names collide and only accepts unambiguous legacy turns", () => {
    const turn = { ...view, turn_phase: "event" };
    const twins = { ...turn, players: [red, { id: "other", name: red.name }] };
    expect(rank({ ...twins, current_player_id: "other" })).toEqual([]);
    expect(rank({ ...twins, current_player_id: "red" })).toEqual([{ action: "advance" }]);
    expect(rank({ ...turn, current_player_id: "red", current_player: "A" })).toEqual([{ action: "advance" }]);
    expect(rank(twins)).toEqual([]);
    expect(rank(turn)).toEqual([{ action: "advance" }]);
    for (const current_player_id of ["missing", "", null, 1]) {
      expect(rank({ ...turn, current_player_id })).toEqual([]);
    }
  });

  it.each([{}, { current_player_id: "red" }])("respects special owners before ordinary turns %j", (ids) => {
    const hk = { id: "hk", name: "HK", faction: "hong_kong" };
    const turn = { ...view, ...ids, players: [red, hk] };
    const relocating = { ...turn, hk_free_base_relocation: true, hk_base_relocation_player_id: "hk" };
    expect(rank(relocating)).toEqual([]);
    expect(candidates(relocating, "hk", factions, cards)).toEqual([{ action: "keep_hong_kong_base" }]);
    const pending_choice = { player_id: "red", choice_id: "ch1", type: "reaction_choice" };
    expect(rank({ ...relocating, pending_choice })).toEqual([
      { action: "resolve_choice", choice_id: "ch1", index: 0 },
    ]);
    expect(rank({ ...relocating, pending_choice, game_phase: "finished" })).toEqual([]);
    expect(rank({ ...relocating, pending_choice, winner: "HK" })).toEqual([]);
    const bases = {
      ...turn,
      game_phase: "base_selection",
      pending_base_choices: { hk: { resolved: { 臺北: ["臺北"] } } },
    };
    expect(rank(bases)).toEqual([]);
    expect(candidates(bases, "hk", factions, cards)).toEqual([
      { action: "set_base", label: "臺北", town: "臺北" },
    ]);
  });

  it("keeps original 國安部 indices in a restored offer and cancels only if permitted", () => {
    const targets = [
      { player_id: "c", town: "天津" },
      { player_id: "b", town: "承德" },
      { player_id: "b", town: "石家莊" },
    ];
    const pending_choice = {
      type: "target_choice",
      choice_key: "red_army_state_security_target",
      player_id: "red",
      choice_id: "old",
      cancellable: true,
      targets,
    };
    const restored = { ...view, pending_choice };
    expect(rank({ ...restored, red_army_state_security_targets: [{ ...targets[2] }] })).toEqual([
      { action: "resolve_choice", choice_id: "old", index: 2 },
    ]);
    expect(rank(restored)).toEqual([{ action: "cancel_choice", choice_id: "old" }]);
    expect(rank({ ...view, pending_choice: { ...pending_choice, cancellable: false } })).toEqual([]);
  });

  it("does not guess a missing choice ID or fall through to an ordinary turn", () => {
    const choice = { player_id: "red", type: "reaction_choice", options: ["不取消", "取消"] };
    for (const pending_choice of [choice, { ...choice, choice_id: null }, { ...choice, choice_id: "" }]) {
      expect(rank({ ...view, pending_choice })).toEqual([]);
    }
    expect(parseAction({ action: "resolve_choice", choice_id: null, index: 0 })).toBeNull();
    expect(parseAction({ action: "resolve_choice", index: 0 })).toBeNull();
  });

  it("submits a concrete label and town, not a set_base options list", () => {
    const resolved = { 北京: ["北京"] };
    const commands = rank({
      ...view,
      game_phase: "base_selection",
      players: [{ ...red, base: null }],
      pending_base_choices: { red: { resolved } },
    });
    expect(commands).toStrictEqual([{ action: "set_base", label: "北京", town: "北京" }]);
    expect(parseAction(commands[0])).toEqual(commands[0]);
    expect(parseAction({ action: "set_base" })).toBeNull();
    expect(parseAction({ action: "set_base", options: [{ label: "北京", town: "北京" }] })).toBeNull();
  });

  it("waits for others, stops after victory, and advances only the event phase", () => {
    expect(rank({ ...view, current_player: "A" })).toEqual([]);
    expect(rank({ ...view, players: [] })).toEqual([]);
    expect(rank({ ...view, pending_choice: { player_id: "a", choice_id: "ch1" } })).toEqual([]);
    expect(
      rank({ ...view, game_phase: "finished", pending_choice: { player_id: "red", choice_id: "ch1" } }),
    ).toEqual([]);
    expect(rank({ ...view, game_phase: "base_selection", pending_base_choices: {} })).toEqual([]);
    expect(rank({ ...view, turn_phase: "event" })).toStrictEqual([{ action: "advance" }]);
  });
});

const targets = [{ id: "a" }, { id: "b" }, { player_id: "c" }, { id: "b" }];
it.each([
  { choice: { type: "target_choice", targets }, answer: 2 },
  { choice: { type: "target_choice", targets, multi_select: true, count: 2 }, answer: [1, 2] },
  { choice: { type: "multi_card_choice", cards: ["x", "y", "z"], count: 2 }, answer: [0, 1] },
  { choice: { type: "multi_card_choice", cards: ["x", "y", "z"], min_count: 2, count: 3 }, answer: [0, 1] },
  { choice: { type: "multi_card_choice", cards: ["x", "y", "z"], min_count: 0, count: 3 }, answer: [] },
  { choice: { type: "reaction_choice", options: ["cancel", "allow"] }, answer: 0 },
  { choice: { type: "town_choice", towns: [{ town: "天津" }], cancellable: true }, answer: 0 },
])("resolves off-turn $choice.type with index $answer and the projected choice ID", ({ choice, answer }) => {
  const pending_choice = { ...choice, player_id: "red", choice_id: "ch1" };
  expect(rank({ ...view, current_player: "A", pending_choice })).toStrictEqual([
    { action: "resolve_choice", choice_id: "ch1", index: answer },
  ]);
});
