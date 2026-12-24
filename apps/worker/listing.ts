import { publicSummary, validCreateId, type LobbyService } from "../../packages/room/lobby.ts";
import type { DirectoryUpdate } from "./directory.ts";
import type { Payload } from "./room.ts";
import type { Listing, RoomSave } from "./storage.ts";

export const leaseMs = 90_000;
export const retryMs = 120_000;

export function liveListing(save: Pick<RoomSave, "listing" | "session">, now: number) {
  return save.listing && save.listing.until > now && !save.session ? save.listing : undefined;
}

export function changeListing(save: RoomSave, lobby: LobbyService, body: Payload, now: number): Payload {
  const room = save.lobby.room;
  if (body.player_id !== room.seats[0].id || typeof body.resume_token !== "string" ||
      !lobby.authorize(room.id, room.seats[0].id, body.resume_token)) {
    return { error: "Host authentication failed" };
  }
  if (room.started || room.settings.control_mode !== "computer") return { error: "Listing unavailable" };
  const active = liveListing(save, now);
  if (body.action === "status") {
    return { success: true, listing_id: active?.id ?? null, until: active?.until ?? null };
  }
  if (body.action === "publish") {
    if (!publicSummary(room)) return { error: "Room full" };
  } else {
    if (!active || body.listing_id !== active.id) return { error: "Listing unavailable" };
    if (body.action === "unpublish") {
      delete save.listing;
      return { success: true };
    }
    if (body.action !== "renew") return { error: "Invalid listing action" };
  }
  save.listing = {
    id: active?.id ?? crypto.randomUUID(),
    published: active?.published ?? now,
    until: Math.min(now + leaseMs, save.expiresAt ?? Infinity),
  };
  return { success: true, listing_id: save.listing.id, until: save.listing.until };
}

export function projection(save: RoomSave, listing: Listing): DirectoryUpdate {
  return {
    room: save.lobby.room.id, revision: save.revision, listing,
    summary: save.listing ? publicSummary(save.lobby.room) : null,
  };
}

export function publicJoin(save: RoomSave, lobby: LobbyService, body: Payload, now: number): Payload {
  const { listing_id, join_request_id: key } = body;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const device = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (!validCreateId(key) || !device || !name || typeof listing_id !== "string") {
    return { error: "Invalid public join" };
  }
  const room = save.lobby.room;
  const receipt = save.joins?.find(r => r.key === key);
  if (receipt) {
    const seat = room.seats.find(s => s.id === receipt.seat);
    if (receipt.until <= now || receipt.listing !== listing_id || receipt.name !== name || seat?.deviceId !== device) {
      return { error: "Join request conflict" };
    }
    return { game_id: room.id, player_id: seat.id, resume_token: seat.token, resumed: true };
  }
  if (liveListing(save, now)?.id !== listing_id) return { error: "Listing unavailable" };
  const result = lobby.handle("/join", { game_id: room.id, name, device_id: device });
  if (result.error) return result;
  (save.joins ??= []).push({ listing: listing_id, key, name, seat: String(result.player_id), until: now + retryMs });
  return { ...result, game_id: room.id };
}
