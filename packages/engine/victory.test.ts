import { expect, test } from "vitest";
import { Game } from "./game.ts";
import { GameRandom } from "./random.ts";
import { restore, snapshot } from "./snapshot.ts";
import { VictoryEngine } from "./victory.ts";

function setup(faction: string, taiwan = false) {
  const factions: Record<string, string> = { a: faction, r: "red_army" };
  if (taiwan) factions.t = "taiwan_green";
  const game = new Game(Object.keys(factions).map(id => [id, "Same"]), "all_cards", factions, new GameRandom(42));
  for (const player of game.players) player.organizations = {};
  return game;
}

test("only the recipient sees their routes, counting distinct towns, shared requirements and scope", () => {
  const game = setup("min", true);
  const [actor, , ally] = game.players;
  actor.organizations = { 福州: 3, 倫敦: 1 };
  ally.organizations = { 廈門: 2, 福州: 1 };
  const before = snapshot(game);
  const view = game.project("a");
  expect(view.victory_progress).toEqual([{
    type: "count_and_required", label: "牆內與牆外組織", current: 3, target: 12,
    requirements: [{ label: "福州", met: true }, { label: "廈門", met: true }],
  }]);
  expect(view.players[2].hand).toEqual(ally.hand.map(() => "未知手牌"));
  for (const player of view.players) expect(player).not.toHaveProperty("victory_progress");
  expect(game.project("t").victory_progress).toEqual([
    { type: "count_only", label: "牆內組織", current: 2, target: 14, requirements: [] },
  ]);
  expect(game.state("a")).not.toHaveProperty("victory_progress");
  expect(game.state()).not.toHaveProperty("victory_progress");
  expect(() => game.project("unknown")).toThrow("Unknown player");
  expect(snapshot(game)).toEqual(before);
  expect(restore(before).project("a").victory_progress).toEqual(view.victory_progress);
});

test("a full count is not enough without both the mandatory town and an alternative outside the wall", () => {
  const game = setup("chaoxian");
  const actor = game.players[0];
  const towns = Object.keys(game.map.towns).filter(t => t !== "延邊" && game._is_inside_wall_town(t));
  actor.organizations = Object.fromEntries(towns.slice(0, 12).map(t => [t, 1]));
  const progress = () => game.project("a").victory_progress[0];
  expect(progress()).toEqual({
    type: "count_and_required", label: "牆內組織", current: 12, target: 12,
    requirements: [{ label: "延邊", met: false }, { label: "平壤或首爾", met: false }],
  });
  actor.organizations.延邊 = 1;
  expect(progress().requirements.map(r => r.met)).toEqual([true, false]);
  expect(game.victory_engine.evaluate(game)).toBeNull();
  actor.organizations.首爾 = 1;
  expect(progress().requirements.map(r => r.met)).toEqual([true, true]);
  expect(progress().current).toBe(13);
  expect(game.victory_engine.evaluate(game)).toBe(actor);
  expect(game.winner).toBeNull();

  // Even a rival named like the saved Red Army result prevents the survival fallback.
  actor.name = "red_army";
  game.turn = 21;
  game._check_victory();
  expect(game.project("r")).toMatchObject({ winner_player_id: actor.id });
  expect(game.project("r").victory_progress[0].current).toBe(19);
});

test("Wan counts only its expansion and Nanyang; alternate routes keep their own counting rules", () => {
  const game = setup("wan");
  game.players[0].organizations = { 南陽: 1, 十堰: 3, 上海: 1 };
  const wan = { type: "count_only", label: "宛地組織", current: 2, target: 14, requirements: [] };
  expect(game.project("a").victory_progress).toEqual([wan]);
  game.victory_engine = new VictoryEngine([{ id: "wan", win_conditions: [
    ...game.faction_by_id.wan.win_conditions, { type: "map_specific_count", count: 5 },
  ] }]);
  expect(game.project("a").victory_progress).toEqual([
    wan, { type: "map_specific_count", label: "全圖組織", current: 5, target: 5, requirements: [] },
  ]);
  expect(game.victory_engine.evaluate(game)).toBe(game.players[0]);
});

test("Red Army survival counts settled rounds only; Taiwan override requires a Taiwan faction", () => {
  const game = setup("liberals");
  const red = game.players[1];
  red.organizations = { 臺北: 14, 北京: 1 };
  game.turn = 20;
  const survival = { type: "default_survival", label: "無人達標的回合", current: 19, target: 20, requirements: [] };
  expect(game.project("r").victory_progress).toEqual([survival]);
  game.players[0].faction_id = "taiwan_blue";
  expect(game.project("r").victory_progress).toEqual([
    survival, { type: "taiwan_override", label: "臺灣組織", current: 1, target: 14, requirements: [] },
  ]);
  game.turn = 21;
  game._era_turn_preincremented = true;
  expect(game.project("r").victory_progress[0]).toEqual(survival);
  game._era_turn_preincremented = false;
  game._check_victory();
  expect(game.project("r").victory_progress[0].current).toBe(20);
  expect(game.winner).toBe("red_army");
});
