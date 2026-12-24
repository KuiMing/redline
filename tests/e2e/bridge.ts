import type { WebSocketRoute } from "playwright";

export const pads = ["L24801-00000001", "R24800-00000002"];
const side = (id: string) => (id.startsWith("L") ? "left" : "right");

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

  function connect(socket: WebSocketRoute) {
    socket.onClose(() => {
      clients.delete(socket);
      publish();
    });
    socket.onMessage((message) => {
      const { type, controller } = JSON.parse(message.toString());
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

  function press(controller: string, key: "SL+SR" | "A") {
    const socket = owner(controller);
    if (!socket) throw new Error("The browser must claim the controller before input");
    // The first frame of an epoch establishes a neutral baseline, not a key press.
    for (const buttons of [0, key === "SL+SR" ? 0x30 : 0x08, 0]) {
      socket.send(
        JSON.stringify({
          type: "frame",
          v: 2,
          controller,
          side: side(controller),
          epoch: 1,
          x: 0,
          y: 0,
          buttons: [buttons, 0],
        }),
      );
    }
  }

  return { connect, press, reset: () => clients.clear() };
}
