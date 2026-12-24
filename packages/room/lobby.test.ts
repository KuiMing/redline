import { describe, expect, it, vi } from "vitest";
import factions from "../../data/factions/all_faction.integrated.v2.json" with { type: "json" };
import map from "../../data/map.json" with { type: "json" };
import { LobbyService, type StartGame } from "./lobby.ts";
import { buildPresentation } from "./presentation.ts";

const presentation = buildPresentation({
  factions: JSON.stringify(factions),
  map: JSON.stringify(map),
  eras: "{}",
  eraCards: "[]",
  actionCsv: "",
  supportCsv: "",
});
type Seat = { game_id: string; player_id: string; resume_token: string };

function setup(settings = {}) {
  const onStart = vi.fn<(start: StartGame) => void>();
  const lobby = new LobbyService(presentation, onStart);
  const post = lobby.handle.bind(lobby);
  const created = post("/create", settings);
  const game_id = String(created.game_id);
  const host: Seat = {
    game_id,
    player_id: String(created.host_id),
    resume_token: String(created.resume_token),
  };
  function join(name: string, device_id = "") {
    const result = post("/join", { game_id, name, device_id });
    expect(result.resumed).toBe(false);
    return { game_id, player_id: String(result.player_id), resume_token: String(result.resume_token) };
  }
  function choose(seat: Seat, faction_id: string, base_name?: string) {
    return post("/choose-faction", { ...seat, faction_id, base_name });
  }
  function ready(seat: Seat, faction: string, base?: string) {
    expect(choose(seat, faction, base).success).toBe(true);
    expect(post("/ready", { ...seat, ready: true }).success).toBe(true);
  }
  return { lobby, post, host, game_id, join, choose, ready, onStart, state: () => lobby.getLobby(game_id) };
}

describe("room creation and retry", () => {
  it("returns a private credential and only public fields in the default lobby", () => {
    const { host, state } = setup({ name: "   ", device_id: "secret" });
    expect(host.resume_token).toMatch(/^[\w-]{43}$/);
    expect(state()).toEqual({
      players: [[host.player_id, "host"]],
      host_id: host.player_id,
      count: 1,
      factions: {},
      bases: {},
      ready: { [host.player_id]: false },
      started: false,
      market_mode: "sample_53",
      ai_red_army: false,
      control_mode: "computer",
      joycon_count: null,
      required_faction_by_player: {},
    });
  });

  it.each([
    [{ ai_red_army: 1 }, "Invalid value"],
    [{ market_mode: "random" }, "Invalid game difficulty"],
    [{ control_mode: "gamepad" }, "Invalid control mode"],
    [{ joycon_count: 1 }, "Joy-Con count requires Joy-Con control mode"],
    [
      { control_mode: "joycon", joycon_count: 4, ai_red_army: true },
      "AI 紅軍佔用一個席位，最多只能配對 3 支 Joy-Con",
    ],
    [{ create_request_id: "short" }, "Invalid create request id"],
    [{ create_request_id: true }, "Invalid create request id"],
    [{ create_request_id: "x".repeat(201) }, "Invalid create request id"],
  ] as const)("rejects invalid settings: %j", (settings, error) => {
    expect(setup().post("/create", settings)).toEqual({ error });
  });

  it.each([undefined, 0, 5, true, "2", 1.5])("rejects invalid Joy-Con counts: %j", (joycon_count) => {
    expect(setup().post("/create", { control_mode: "joycon", joycon_count })).toEqual({
      error: "Joy-Con count must be between 1 and 4",
    });
  });

  it("replays the exact credential for equivalent requests, but not conflicts or forgotten rooms", () => {
    const payload = { name: "  P1  ", device_id: "  dev ", create_request_id: "retry-browser-00001" };
    const { post, host, lobby, game_id, state } = setup(payload);
    const retry = { ...payload, name: "P1", device_id: "dev", market_mode: "sample_53", ai_red_army: false };
    const replay = post("/create", retry);
    expect(replay).toEqual({ game_id, host_id: host.player_id, resume_token: host.resume_token });
    replay.resume_token = "edited";
    expect(post("/create", payload).resume_token).toBe(host.resume_token);
    expect(post("/create", { ...payload, device_id: "other" })).toEqual({
      error: "Create request payload conflict",
    });
    expect(post("/create", { ...payload, ai_red_army: true })).toEqual({
      error: "Create request payload conflict",
    });
    const other = post("/create", {});
    expect(lobby.authorize(String(other.game_id), host.player_id, host.resume_token)).toBe(false);
    lobby.forget(game_id);
    expect(lobby.authorize(game_id, host.player_id, host.resume_token)).toBe(false);
    expect(state()).toEqual({ error: "Game not found" });
    expect(post("/resume", host)).toEqual({ error: "Game not found" });
    expect(post("/create", payload).game_id).not.toBe(game_id);
    expect(lobby.getLobby(String(other.game_id)).host_id).toBe(other.host_id);
  });

  it("keeps replays at capacity, evicts oldest first, and expires after 15 minutes", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const { post } = setup();
      const create = (index: number) => post("/create", { create_request_id: `retry-request-id-${index}` });
      const first = create(0);
      for (let i = 1; i < 512; i++) create(i);
      expect(create(0)).toEqual(first);
      const last = create(512);
      expect(create(0).game_id).not.toBe(first.game_id);
      clock.mockReturnValue(900_000);
      expect(create(512)).toEqual(last);
      clock.mockReturnValue(900_001);
      expect(create(512).game_id).not.toBe(last.game_id);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("join, resume and authentication", () => {
  it("recovers a lost /join response in a full shared-device room without adding a seat", () => {
    const { post, game_id, state, join, host } = setup({
      name: "P1",
      device_id: "shared",
      control_mode: "joycon",
      joycon_count: 3,
      ai_red_army: true,
      market_mode: "all_cards",
    });
    expect(post("/join", { game_id, name: " " })).toEqual({ error: "Name required" });
    const lost = join("P2", "shared");
    const third = join("P3", "shared");
    const seats = [
      [host.player_id, "P1"],
      [lost.player_id, "P2"],
      [third.player_id, "P3"],
    ];
    expect(state()).toMatchObject({
      players: seats,
      count: 3,
      ai_red_army: true,
      control_mode: "joycon",
      joycon_count: 3,
      market_mode: "all_cards",
    });
    const retry = { game_id, name: "P2", player_id: lost.player_id };
    expect(post("/join", { ...retry, device_id: "other" })).toEqual({ error: "Resume authentication failed" });
    expect(post("/join", { ...retry, device_id: "shared" })).toEqual({
      player_id: lost.player_id,
      resume_token: lost.resume_token,
      resumed: true,
    });
    expect(post("/join", { game_id, name: "P4" })).toEqual({ error: "Room full" });
    expect(state().players).toEqual(seats);
  });

  it("renames in place with the token, preserves choices and ready, and resumes by original device", () => {
    const { join, ready, post, state, game_id } = setup();
    const guest = join("Guest", "phone");
    ready(guest, "liberals", "北京");
    expect(post("/join", { ...guest, name: " Bob ", device_id: "laptop" }).resumed).toBe(true);
    expect(state().ready).toMatchObject({ [guest.player_id]: true });
    const resume = { game_id: ` ${game_id} `, player_id: guest.player_id };
    expect(post("/resume", { ...resume, device_id: "laptop" })).toEqual({
      error: "Resume authentication failed",
    });
    expect(post("/resume", { ...resume, device_id: "phone" })).toEqual({
      ...guest,
      success: true,
      started: false,
      name: "Bob",
      faction_id: "liberals",
      base: "北京",
    });
    expect(post("/resume", { ...guest, player_id: "unknown" })).toEqual({ error: "Player not found in lobby" });
  });

  it("fails closed for missing, malformed, or another seat's credentials without mutation", () => {
    const { post, host, join, state, game_id, lobby } = setup({ device_id: "known" });
    const guest = join("Guest");
    const before = state();
    expect(lobby.authorize(game_id, host.player_id, host.resume_token)).toBe(true);
    expect(lobby.authorize(game_id, guest.player_id, host.resume_token)).toBe(false);
    expect(post("/resume", { game_id, player_id: guest.player_id, device_id: "" })).toEqual({
      error: "Resume authentication failed",
    });
    for (const resume_token of [
      undefined,
      "",
      "wrong",
      "令牌密碼-é",
      guest.resume_token,
      123,
      [host.resume_token],
    ]) {
      const body = { ...host, resume_token, device_id: "known", ready: true, faction_id: "red_army" };
      for (const path of ["/choose-faction", "/ready"]) {
        expect(post(path, body)).toEqual({ error: "Invalid player credentials" });
      }
      for (const path of ["/market-mode", "/ai-red-army", "/start"]) {
        expect(post(path, body)).toEqual({ error: "Host authentication failed" });
      }
    }
    expect(post("/start", guest)).toEqual({ error: "Only host can start" });
    expect(post("/market-mode", guest)).toEqual({ error: "Only host can change game difficulty" });
    expect(post("/ai-red-army", guest)).toEqual({ error: "Only host can change AI Red Army setting" });
    expect(state()).toEqual(before);
  });
});

describe("faction selection and start", () => {
  it("reserves categories and concrete towns, clears stale base and ready on a valid change only", () => {
    const { host, join, choose, ready, state, post } = setup();
    const guest = join("Guest");
    expect(post("/ready", { ...guest, ready: true })).toEqual({ error: "Choose faction before ready" });
    ready(host, "uyghur_family", "阿拉木圖");
    const before = state();
    expect(choose(guest, "uyghur_munich")).toEqual({ error: "Faction category already taken" });
    expect(choose(guest, "kazakh", "阿拉木圖")).toEqual({ error: "Base already taken" });
    expect(choose(guest, "liberals", "任意牆內城鎮")).toEqual({ error: "Invalid base option" });
    expect(choose(host, "hong_kong", "倫敦")).toEqual({ error: "Invalid base option" });
    expect(state()).toEqual(before);
    expect(choose(host, "taiwan_blue")).toEqual({
      success: true,
      bases: {},
      factions: { [host.player_id]: "taiwan_blue" },
    });
    expect(state().ready).toEqual({ [host.player_id]: false, [guest.player_id]: false });
    expect(choose(guest, "taiwan_green")).toEqual({ error: "Faction category already taken" });
    ready(host, "republican", "紐約");
    expect(choose(guest, "liberals")).toEqual({ error: "Faction category already taken" });
    expect(choose(guest, "mongol", "紐約")).toEqual({ error: "Base already taken" });
  });

  it("requires two ready players and exactly one Red Army, starts once in join order", () => {
    const { host, join, ready, post, game_id, state, onStart } = setup({ name: "Host" });
    expect(post("/start", host)).toEqual({ error: "Need at least 2 players" });
    const guest = join("Guest");
    expect(post("/start", host)).toEqual({ error: "All players must be ready before start" });
    ready(guest, "tibet_family", "哲古宗");
    ready(host, "hong_kong", "香港城");
    expect(post("/start", host)).toEqual({ error: "必須有且只能有一名玩家選擇紅軍，才能啟動行動" });
    expect(onStart).not.toHaveBeenCalled();
    ready(host, "red_army", "北京");
    expect(post("/ai-red-army", { ...host, enabled: true })).toEqual({
      error: "請先取消已選擇紅軍的玩家，才能開啟 AI 紅軍",
    });
    expect(post("/market-mode", { ...host, market_mode: "all_cards" })).toEqual({
      success: true,
      market_mode: "all_cards",
    });
    expect(post("/start", { ...host, market_mode: "sample_53" })).toEqual({
      success: true,
      market_mode: "all_cards",
      ai_red_army: false,
    });
    expect(post("/start", host)).toEqual({ success: true, reused: true });
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      gameId: game_id,
      players: [
        [host.player_id, "Host"],
        [guest.player_id, "Guest"],
      ],
      factions: { [host.player_id]: "red_army", [guest.player_id]: "tibet_chogu" },
      bases: { [host.player_id]: "北京", [guest.player_id]: "哲古宗" },
      marketMode: "all_cards",
      aiPlayerId: null,
    });
    expect(state().started).toBe(true);
    expect(post("/resume", guest)).toMatchObject({ started: true, faction_id: "tibet_family", base: "哲古宗" });
    const started = state();
    expect(post("/join", { game_id, name: "Late guest" })).toEqual({ error: "Game already started" });
    expect(post("/join", { ...guest, name: "Retry" })).toMatchObject({
      player_id: guest.player_id,
      resumed: true,
    });
    for (const path of ["/ai-red-army", "/market-mode", "/choose-faction", "/ready"])
      expect(post(path, host)).toEqual({ error: "Game already started" });
    expect(state()).toEqual(started);
  });

  it("keeps the room available for retry if game construction throws", () => {
    const { host, ready, post, state, onStart } = setup({ ai_red_army: true });
    ready(host, "hong_kong", "香港城");
    onStart.mockImplementationOnce((start) => {
      start.players.length = 0;
      delete start.factions[host.player_id];
      throw new Error("setup failed");
    });
    const before = state();
    expect(() => post("/start", host)).toThrow("setup failed");
    expect(state()).toEqual(before);
    expect(post("/start", host).success).toBe(true);
    expect(state().started).toBe(true);
  });

  it("reserves the fourth seat for Red only while no human has chosen it", () => {
    const { host, join, ready, choose, post, state, game_id, onStart } = setup();
    const second = join("B"),
      third = join("C"),
      last = join("D");
    expect(post("/join", { game_id, name: "E" })).toEqual({ error: "Room full" });
    expect(post("/ai-red-army", { ...host, enabled: true })).toEqual({
      error: "房間人數已達上限，無法開啟 AI 紅軍",
    });
    expect(state().required_faction_by_player).toEqual({ [last.player_id]: "red_army" });
    expect(choose(last, "mongol")).toEqual({ error: "房間尚無紅軍；最後一個席位只能選擇紅軍" });
    ready(second, "red_army");
    expect(state().required_faction_by_player).toEqual({});
    ready(last, "mongol", "東京");
    ready(third, "uyghur_family");
    ready(host, "hong_kong");
    expect(post("/start", host).success).toBe(true);
    expect(onStart.mock.calls[0][0]).toMatchObject({
      players: state().players,
      factions: { [third.player_id]: "uyghur_family" },
    });
  });

  it.each([1, 2, 3])("appends an uncredentialed AI after %i human(s) only in the callback", (count) => {
    const { host, join, choose, ready, post, lobby, game_id, state, onStart } = setup();
    expect(post("/ai-red-army", { ...host, enabled: 1 })).toEqual({ error: "Invalid value" });
    expect(post("/ai-red-army", { ...host, enabled: true })).toEqual({ success: true, ai_red_army: true });
    expect(choose(host, "red_army")).toEqual({ error: "AI 紅軍已啟用，紅軍席位由電腦控制，玩家不可選擇" });
    ready(host, "liberals");
    if (count > 1) ready(join("B"), "hong_kong");
    if (count > 2) ready(join("C"), "taiwan_blue");
    const before = state();
    expect(post("/start", host)).toEqual({ success: true, ai_red_army: true, market_mode: "sample_53" });
    const ai = `ai-red-army-${game_id}`;
    const start = onStart.mock.calls[0][0];
    expect(start.players.slice(0, -1)).toEqual(before.players);
    expect(start.players.at(-1)).toEqual([ai, "AI 紅軍"]);
    expect(start.aiPlayerId).toBe(ai);
    expect(start.factions[ai]).toBe("red_army");
    expect(lobby.authorize(game_id, ai, host.resume_token)).toBe(false);
    expect(post("/resume", { ...host, player_id: ai })).toEqual({ error: "Player not found in lobby" });
    expect(state()).toEqual({ ...before, started: true });
  });
});
