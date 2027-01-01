import type { Browser, Locator, Page } from "playwright";
import { mockBridge, pads } from "./bridge.ts";
import { openPage } from "./local.ts";

type PadWindow = Window & { padSequence?: number };

// Observe the mock Bridge only. WebSocketRoute.send() queues a message; a DOM
// assertion immediately after it can otherwise run before the input handler.
function observeBridge() {
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args: ConstructorParameters<typeof Native>) {
      super(...args);
      if (this.url !== "ws://127.0.0.1:8000/ws") return;
      this.addEventListener("message", event => {
        const { sequence } = JSON.parse(event.data);
        // Let the controller's own synchronous onmessage handler run first.
        if (sequence) queueMicrotask(() => { (window as PadWindow).padSequence = sequence; });
      });
    }
  };
}

export function received(page: Page, sequence: number) {
  return page.waitForFunction(n => (window as PadWindow).padSequence === n, sequence);
}

export async function padPage(browser: Browser, url: string, devices = pads) {
  const bridge = mockBridge(devices);
  const page = await openPage(browser, url, bridge.connect);
  await page.addInitScript(observeBridge);
  await page.evaluate(observeBridge);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame()) bridge.reset();
  });
  // Hold a real sequence of frames across page changes; the first one is a baseline.
  const timer = setInterval(bridge.tick, 80);
  page.on("close", () => clearInterval(timer));
  return { page, bridge, errors };
}

export type Table = Awaited<ReturnType<typeof padPage>>;

export function claimed(page: Page, pad: string) {
  return page.waitForFunction(id => window.RedlineController?.getState().controller.owned === id, pad);
}

// Wait for the client's normal redraw and activation guards before another command.
export function padIdle(page: Page) {
  return page.waitForFunction(() => {
    const state = window.RedlineController.getState() as ReturnType<typeof window.RedlineController.getState> & {
      reconcilePending: boolean;
      shortcuts: { processing: boolean; mapRequest: unknown; activatedAt: number; redrawAt: number };
    };
    const guard = state.shortcuts;
    return !state.reconcilePending && !guard.processing && !guard.mapRequest &&
      performance.now() - Math.max(guard.redrawAt, guard.activatedAt) > 310;
  });
}

// Steer using actual button positions, not focusElement() or synthetic clicks.
export async function navigate({ bridge, page }: Pick<Table, "page" | "bridge">, pad: string, target: Locator) {
  await target.waitFor();
  await page.locator(".rl-pad-focus:focus").waitFor();
  for (let n = 0; n < 32; n++) {
    const move = await target.evaluate(el => {
      const current = document.querySelector(".rl-pad-focus:focus");
      if (!current || current === el) return null;
      const a = current.getBoundingClientRect(), b = el.getBoundingClientRect();
      const dx = b.left + b.right - a.left - a.right, dy = b.top + b.bottom - a.top - a.bottom;
      const dir = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? "down" : "up") : (dx > 0 ? "right" : "left");
      return { dir, previous: current.textContent } as const;
    });
    if (!move) {
      if (await target.evaluate(el => el.matches(".rl-pad-focus:focus"))) return;
      await page.locator(".rl-pad-focus:focus").waitFor();
      continue;
    }
    bridge.press(pad, move.dir);
    // The next DOM query can race a routed WebSocket frame. Don't queue a second
    // move until the previous button has actually given up the focus ring.
    await page.waitForFunction(previous => {
      const next = document.querySelector(".rl-pad-focus:focus");
      return next && next.textContent !== previous;
    }, move.previous, { timeout: 3000 });
  }
  throw new Error(`Joy-Con could not reach ${target}`);
}

export async function focus(page: Page, selector: string) {
  await page.locator(`${selector}.rl-pad-focus:focus`).waitFor();
}
