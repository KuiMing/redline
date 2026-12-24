import type { WebSocketRoute } from "playwright";

export const pads = ["L24801-00000001", "R24800-00000002"];
const side = (id: string) => (id.startsWith("L") ? "left" : "right");

// Normalized S2B1 bits, after the Bridge translates each side's physical buttons.
const bits = {
  A: 0x08, B: 0x04, X: 0x02, Y: 0x01, SL: 0x20, SR: 0x10, "SL+SR": 0x30,
  R: 0x40, ZR: 0x80, PLUS: 0x0200, STICK: 0x0400, CAPTURE: 0x4000,
};
export type Key = keyof typeof bits | "left" | "right" | "up" | "down";

function frame(controller: string, keys: Key[], sequence?: number) {
  const mask = keys.reduce((value, k) => value | (k in bits ? bits[k as keyof typeof bits] : 0), 0);
  return JSON.stringify({
    type: "frame", v: 2, controller, side: side(controller), epoch: 1, sequence,
    x: Number(keys.includes("right")) - Number(keys.includes("left")),
    y: Number(keys.includes("down")) - Number(keys.includes("up")),
    buttons: [mask & 255, mask >> 8],
  });
}

// A Bridge v2 peer inside Playwright: no listening port, UDP, or hardware access.
export function mockBridge(devices = pads) {
  const clients = new Map<WebSocketRoute, string | null>();
  const owner = (id: string) => [...clients.keys()].find((client) => clients.get(client) === id);

  function publish() {
    for (const [socket, owned] of clients) {
      const controllers = devices.map((id) => ({
        id,
        side: side(id),
        status: "active",
        owner: owned === id ? "you" : owner(id) ? "other" : null,
      }));
      socket.send(JSON.stringify({ type: "roster", v: 2, controllers, owned }));
    }
  }

  let rosterGate: Promise<void> | undefined;
  function pauseNewConnections() {
    let resume!: () => void;
    rosterGate = new Promise<void>(resolve => { resume = resolve; });
    return () => { rosterGate = undefined; resume(); };
  }

  function connect(socket: WebSocketRoute) {
    socket.onClose(() => {
      clients.delete(socket);
      publish();
    });
    socket.onMessage(async (message) => {
      const { type, controller } = JSON.parse(message.toString());
      if (type === "hello" && rosterGate) await rosterGate;
      if (type === "hello") clients.set(socket, null);
      else {
        const ok =
          type === "release" ||
          (type === "claim" &&
            devices.includes(controller) &&
            (!owner(controller) || owner(controller) === socket));
        if (ok) clients.set(socket, type === "release" ? null : controller);
        socket.send(JSON.stringify({ type: "claim-result", v: 2, request: type, ok, controller }));
      }
      publish();
    });
  }

  // Physical state survives a page navigation, but the old socket's claim does not.
  const held = new Map<string, Key[]>();
  let sequence = 0;
  function tick() {
    for (const [socket, id] of clients) if (id) socket.send(frame(id, held.get(id) ?? []));
  }

  function hold(controller: string, ...keys: Key[]) {
    const socket = owner(controller);
    if (!socket) throw new Error("The browser must claim the controller before input");
    // First frame after a reconnect establishes the baseline, not a new press.
    socket.send(frame(controller, held.get(controller) ?? []));
    held.set(controller, keys);
    socket.send(frame(controller, keys, ++sequence));
    return sequence;
  }

  function press(controller: string, key: Key) {
    hold(controller, key);
    return hold(controller);
  }

  // Deliberately misrouted frames exercise the client's ownership check, not just the mock's.
  function foreign(bound: string, other: string, ...keys: Key[]) {
    const socket = owner(bound);
    if (!socket || other === bound) throw new Error("Expected a different controller on a claimed socket");
    // If the ownership check regresses, switching IDs consumes one baseline frame.
    socket.send(frame(other, []));
    for (const key of keys) {
      socket.send(frame(other, [key]));
      socket.send(frame(other, [], ++sequence));
    }
    return sequence;
  }

  // An unclaimed pad can already be held at the next claim, without a press edge.
  function unclaimed(controller: string, ...keys: Key[]) {
    if (owner(controller)) throw new Error("Expected an unclaimed controller");
    held.set(controller, keys);
  }

  return { connect, press, hold, tick, foreign, unclaimed, pauseNewConnections, reset: () => clients.clear() };
}
