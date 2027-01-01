import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Presentation } from "./presentation.ts";

export type StartGame = {
  gameId: string;
  players: [string, string][];
  factions: Record<string, string>;
  bases: Record<string, string>;
  marketMode: string;
  aiPlayerId: string | null;
};

type Payload = Record<string, unknown>;
type Settings = {
  ai_red_army: boolean;
  market_mode: "sample_53" | "all_cards";
  control_mode: "computer" | "joycon";
  joycon_count: number | null;
};
type Seat = {
  id: string;
  name: string;
  deviceId: string;
  token: string;
  factionId: string | null;
  base: string | null;
  ready: boolean;
};
type Room = { id: string; seats: Seat[]; settings: Settings; started: boolean };
type CreateRequest = { key: string; createdAt: number; signature: string };
// Private storage only: seats contain credentials and device IDs.
export type LobbySave = { room: Room; request: CreateRequest | null };
type FactionChoice = {
  category: string;
  towns: Set<string>;
  variants: Map<string, string>;
};

export const createTtlMs = 15 * 60 * 1000;
export function validCreateId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = [...value].length;
  return length >= 16 && length <= 200;
}
const createCacheMax = 512;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function settingsFor(payload: Payload): Settings | { error: string } {
  const {
    ai_red_army = false,
    market_mode = "sample_53",
    control_mode = "computer",
    joycon_count = null,
  } = payload;
  if (typeof ai_red_army !== "boolean") return { error: "Invalid value" };
  if (market_mode !== "sample_53" && market_mode !== "all_cards") return { error: "Invalid game difficulty" };
  if (control_mode !== "computer" && control_mode !== "joycon") return { error: "Invalid control mode" };
  if (control_mode === "joycon") {
    if (
      typeof joycon_count !== "number" ||
      !Number.isInteger(joycon_count) ||
      joycon_count < 1 ||
      joycon_count > 4
    ) {
      return { error: "Joy-Con count must be between 1 and 4" };
    }
    if (ai_red_army && joycon_count > 3) return { error: "AI 紅軍佔用一個席位，最多只能配對 3 支 Joy-Con" };
  } else if (joycon_count !== null) {
    return { error: "Joy-Con count requires Joy-Con control mode" };
  }
  return { ai_red_army, market_mode, control_mode, joycon_count };
}

function newSeat(name: string, deviceId: string): Seat {
  return {
    id: randomUUID(),
    name,
    deviceId,
    token: randomBytes(32).toString("base64url"),
    factionId: null,
    base: null,
    ready: false,
  };
}

function createResponse(room: Room) {
  const host = room.seats[0];
  return { game_id: room.id, host_id: host.id, resume_token: host.token };
}

function tokenMatches(seat: Seat | undefined, token: unknown): boolean {
  if (!seat?.token || typeof token !== "string") return false;
  const supplied = Buffer.from(token.trim());
  const expected = Buffer.from(seat.token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function players(room: Room): [string, string][] {
  return room.seats.map((seat) => [seat.id, seat.name]);
}

function choices(room: Room) {
  const factions: Record<string, string> = {};
  const bases: Record<string, string> = {};
  for (const seat of room.seats) {
    if (seat.factionId !== null) factions[seat.id] = seat.factionId;
    if (seat.base) bases[seat.id] = seat.base;
  }
  return { factions, bases };
}

function readiness(room: Room): Record<string, boolean> {
  return Object.fromEntries(room.seats.map((seat) => [seat.id, seat.ready]));
}

function humanCapacity(room: Room) {
  return room.settings.ai_red_army ? 3 : 4;
}

function needsRed(room: Room) {
  return !room.settings.ai_red_army && !room.seats.some((seat) => seat.factionId === "red_army");
}

function requiredRedSeat(room: Room): Seat | undefined {
  return needsRed(room) ? room.seats[humanCapacity(room) - 1] : undefined;
}

export function publicSummary(room: Room) {
  const capacity = humanCapacity(room);
  if (room.started || room.settings.control_mode !== "computer" || room.seats.length >= capacity) return null;
  return {
    ai_red_army: room.settings.ai_red_army,
    market_mode: room.settings.market_mode,
    human_count: room.seats.length,
    human_capacity: capacity,
    requires_red_army: room.seats.length === capacity - 1 && needsRed(room),
  };
}

function joinOrResume(room: Room, path: "/join" | "/resume", payload: Payload): Payload {
  const name = text(payload.name);
  if (path === "/join" && !name) return { error: "Name required" };
  const playerId = text(payload.player_id);
  const deviceId = text(payload.device_id);
  const seat = room.seats.find((s) => s.id === playerId);
  // Hotseat retries a lost /join response with the public seat ID and the same device.
  // Check that seat before capacity; a device can own several separate seats.
  if (seat) {
    if (!tokenMatches(seat, payload.resume_token) && !(deviceId && deviceId === seat.deviceId)) {
      return { error: "Resume authentication failed" };
    }
    if (path === "/join") {
      // Once started, a lost response may be retried but the game's roster is fixed.
      if (!room.started) seat.name = name;
      return { player_id: seat.id, resume_token: seat.token, resumed: true };
    }
    return {
      success: true,
      game_id: room.id,
      player_id: seat.id,
      name: seat.name,
      resume_token: seat.token,
      started: room.started,
      faction_id: seat.factionId,
      base: seat.base,
    };
  }
  // A late rename or retry must not recreate a seat that was released.
  if (path === "/resume" || playerId) return { error: "Player not found in lobby" };
  if (room.started) return { error: "Game already started" };
  if (room.seats.length >= humanCapacity(room)) return { error: "Room full" };
  const guest = newSeat(name, deviceId);
  room.seats.push(guest);
  return { player_id: guest.id, resume_token: guest.token, resumed: false };
}

function setAI(room: Room, enabled: unknown): Payload {
  if (typeof enabled !== "boolean") return { error: "Invalid value" };
  if (enabled && room.seats.some((s) => s.factionId === "red_army")) {
    return { error: "請先取消已選擇紅軍的玩家，才能開啟 AI 紅軍" };
  }
  if (enabled && room.seats.length > 3) return { error: "房間人數已達上限，無法開啟 AI 紅軍" };
  room.settings.ai_red_army = enabled;
  return { success: true, ai_red_army: enabled };
}

export class LobbyService {
  private readonly rooms = new Map<string, Room>();
  private readonly requests = new Map<string, { room: Room; request: CreateRequest }>();
  private readonly options = new Map<string, FactionChoice>();
  private readonly redBase: string | undefined;
  private readonly onStart: (start: StartGame) => void;
  private readonly fixedGameId: string | undefined;

  constructor(presentation: Presentation, onStart: (start: StartGame) => void, fixedGameId?: string) {
    this.onStart = onStart;
    this.fixedGameId = fixedGameId;
    for (const category of presentation.factions.categories) {
      for (const option of category.options) {
        const towns = new Set(Object.values(option.base_resolved).flat());
        const variants = new Map<string, string>();
        for (const [town, variant] of Object.entries(option.variant_details ?? {})) {
          variants.set(town, variant.id);
          this.options.set(variant.id, { category: category.id, towns, variants: new Map() });
        }
        this.options.set(option.id, { category: category.id, towns, variants });
      }
    }
    const redTowns = this.options.get("red_army")?.towns;
    if (redTowns?.size === 1) this.redBase = [...redTowns][0];
  }

  authorize(gameId: string, playerId: string, token: string): boolean {
    const seat = this.rooms.get(gameId)?.seats.find((s) => s.id === playerId);
    return tokenMatches(seat, token);
  }

  save(gameId: string): LobbySave | undefined {
    const room = this.rooms.get(gameId);
    if (!room) return;
    const request = [...this.requests.values()].find((entry) => entry.room === room)?.request;
    return structuredClone({ room, request: request && this.isCurrent(request) ? request : null });
  }

  restore(save: LobbySave): void {
    const { room, request } = structuredClone(save);
    if (this.fixedGameId !== undefined && room.id !== this.fixedGameId) throw new Error("Lobby ID mismatch");
    const active = request && this.isCurrent(request) ? request : null;
    const previous = active && this.requests.get(active.key);
    if (previous && previous.room.id !== room.id && this.isCurrent(previous.request)) {
      throw new Error("Create request belongs to another room");
    }
    if (!room.started) {
      for (const seat of room.seats) {
        if (!this.redBaseConflict(seat.factionId, seat.base)) continue;
        seat.base = null;
        seat.ready = false;
      }
    }
    this.forget(room.id);
    this.addRoom(room, active);
  }

  forget(gameId: string): void {
    this.rooms.delete(gameId);
    for (const [key, { room }] of this.requests) {
      if (room.id === gameId) this.requests.delete(key);
    }
  }

  getLobby(gameId: string): Payload {
    const room = this.rooms.get(gameId);
    if (!room) return { error: "Game not found" };
    const required = requiredRedSeat(room);
    return {
      players: players(room),
      host_id: room.seats[0].id,
      count: room.seats.length,
      ...choices(room),
      ready: readiness(room),
      started: room.started,
      ...room.settings,
      required_faction_by_player: required ? { [required.id]: "red_army" } : {},
    };
  }

  handle(path: string, payload: Payload): Payload {
    if (path === "/create") return this.create(payload);
    const gameId = path === "/resume" ? text(payload.game_id) : payload.game_id;
    const room = typeof gameId === "string" ? this.rooms.get(gameId) : undefined;
    if (!room) return { error: "Game not found" };
    if (path === "/join" || path === "/resume") return joinOrResume(room, path, payload);

    if (path === "/leave" || path === "/kick" || path === "/choose-faction" || path === "/ready") {
      const seat = room.seats.find((s) => s.id === payload.player_id);
      if (!seat) return { error: "Player not found in lobby" };
      if (!tokenMatches(seat, payload.resume_token)) return { error: "Invalid player credentials" };
      if (room.started) return { error: "Game already started" };
      if (path === "/leave" || path === "/kick") {
        if (room.settings.control_mode !== "computer") return { error: "Cannot change Joy-Con seats" };
        if (path === "/kick" && seat !== room.seats[0]) return { error: "Only host can remove a player" };
        const target = path === "/leave" ? seat.id : payload.target_player_id;
        const index = room.seats.findIndex(s => s.id === target);
        if (index < 0) return { error: "Player not found in lobby" };
        if (index === 0) return { error: "Cannot remove the host" };
        room.seats.splice(index, 1);
        return { success: true };
      }
      if (path === "/choose-faction") return this.choose(room, seat, payload);
      if (payload.ready && seat.factionId === null) return { error: "Choose faction before ready" };
      seat.ready = Boolean(payload.ready);
      return { success: true, ready: readiness(room) };
    }

    if (path !== "/start" && path !== "/market-mode" && path !== "/ai-red-army") {
      return { error: "Unknown route" };
    }
    if (path === "/start" && room.seats.length < 2 && !room.settings.ai_red_army) {
      return { error: "Need at least 2 players" };
    }
    const host = room.seats[0];
    if (host.id !== payload.player_id) {
      if (path === "/start") return { error: "Only host can start" };
      if (path === "/market-mode") return { error: "Only host can change game difficulty" };
      return { error: "Only host can change AI Red Army setting" };
    }
    if (!tokenMatches(host, payload.resume_token)) return { error: "Host authentication failed" };
    if (path === "/start") return this.start(room);
    if (room.started) return { error: "Game already started" };
    if (path === "/ai-red-army") return setAI(room, payload.enabled);
    const mode = payload.market_mode;
    if (mode !== "sample_53" && mode !== "all_cards") return { error: "Invalid game difficulty" };
    room.settings.market_mode = mode;
    return { success: true, market_mode: mode };
  }

  private now(): number {
    // Keep local retries monotonic, but store comparable epoch timestamps across restarts.
    return this.fixedGameId === undefined ? performance.timeOrigin + performance.now() : Date.now();
  }

  private isCurrent(request: CreateRequest, now = this.now()): boolean {
    const age = now - request.createdAt;
    return age >= 0 && age <= createTtlMs;
  }

  private addRoom(room: Room, request: CreateRequest | null): void {
    this.rooms.set(room.id, room);
    if (!request) return;
    // Evict only after checking for a replay: the requested key may be the oldest.
    if (this.requests.size >= createCacheMax) this.requests.delete(this.requests.keys().next().value!);
    this.requests.set(request.key, { room, request });
  }

  private create(payload: Payload): Payload {
    const settings = settingsFor(payload);
    if ("error" in settings) return settings;
    const name = text(payload.name);
    const deviceId = text(payload.device_id);
    const key = payload.create_request_id;
    const now = this.now();
    const signature = JSON.stringify({ name, deviceId, ...settings });
    if (key != null) {
      if (!validCreateId(key)) return { error: "Invalid create request id" };
      for (const [id, { request }] of this.requests) {
        if (!this.isCurrent(request, now)) this.requests.delete(id);
      }
      const previous = this.requests.get(key);
      if (previous) {
        return previous.request.signature === signature
          ? createResponse(previous.room)
          : { error: "Create request payload conflict" };
      }
    }
    const id = this.fixedGameId ?? randomUUID();
    if (this.rooms.has(id)) return { error: "Game already exists" };
    const room = { id, seats: [newSeat(name || "host", deviceId)], settings, started: false };
    this.addRoom(room, key == null ? null : { key, createdAt: now, signature });
    return createResponse(room);
  }

  private redBaseConflict(factionId: string | null, base: string | null) {
    if (factionId !== "red_army" && base === this.redBase) {
      return { error: `${base}是紅軍唯一的起始基地，請選擇其他城鎮` };
    }
  }

  private choose(room: Room, seat: Seat, payload: Payload): Payload {
    const id = payload.faction_id;
    const base = payload.base_name || null;
    if (id === "red_army" && room.settings.ai_red_army) {
      return { error: "AI 紅軍已啟用，紅軍席位由電腦控制，玩家不可選擇" };
    }
    if (requiredRedSeat(room) === seat && id !== "red_army") {
      return { error: "房間尚無紅軍；最後一個席位只能選擇紅軍" };
    }
    if (typeof id !== "string") return { error: "Invalid faction" };
    const option = this.options.get(id);
    const category = option?.category ?? "rebel";
    const taken = room.seats.some(
      (s) =>
        s !== seat &&
        s.factionId !== null &&
        (this.options.get(s.factionId)?.category ?? "rebel") === category,
    );
    if (taken) return { error: "Faction category already taken" };
    if (base !== null) {
      if (typeof base !== "string" || !option?.towns.has(base)) return { error: "Invalid base option" };
      const conflict = this.redBaseConflict(id, base);
      if (conflict) return conflict;
      if (room.seats.some((s) => s !== seat && s.base === base)) return { error: "Base already taken" };
    }
    seat.factionId = id;
    seat.base = base;
    seat.ready = false;
    return { success: true, ...choices(room) };
  }

  private start(room: Room): Payload {
    if (room.seats.some((s) => !s.ready)) return { error: "All players must be ready before start" };
    if (room.started) return { success: true, reused: true };
    const { factions, bases } = choices(room);
    if (Object.keys(factions).length !== room.seats.length)
      return { error: "All players must choose factions first" };
    const { ai_red_army, market_mode } = room.settings;
    const redCount = room.seats.filter((s) => s.factionId === "red_army").length;
    if (ai_red_army && redCount) return { error: "AI 紅軍已啟用，紅軍席位不可由玩家選擇" };
    if (!ai_red_army && redCount !== 1) return { error: "必須有且只能有一名玩家選擇紅軍，才能啟動行動" };

    const towns = Object.values(bases);
    const duplicates = new Set(towns.filter((town, i) => towns.indexOf(town) !== i));
    if (duplicates.size) return { error: `Base already taken: ${[...duplicates].sort().join("、")}` };

    const roster = players(room);
    const aiPlayerId = ai_red_army ? `ai-red-army-${room.id}` : null;
    if (aiPlayerId) {
      roster.push([aiPlayerId, "AI 紅軍"]);
      factions[aiPlayerId] = "red_army";
    }
    for (const [playerId, faction] of Object.entries(factions)) {
      // Reserve the fixed town before the engine computes deferred choices in seat order.
      if (faction === "red_army" && this.redBase) bases[playerId] ??= this.redBase;
      const town = bases[playerId];
      if (!town) continue;
      const conflict = this.redBaseConflict(faction, town);
      if (conflict) return conflict;
      const variant = this.options.get(faction)?.variants.get(town);
      if (variant) factions[playerId] = variant;
    }
    this.onStart({ gameId: room.id, players: roster, factions, bases, marketMode: market_mode, aiPlayerId });
    room.started = true;
    return { success: true, market_mode, ai_red_army };
  }
}
