import type { Ticker } from "./market";

export const binanceStream = "wss://data-stream.binance.vision:443/ws";
const backups = ["wss://stream.binance.com:443/ws", "wss://stream.binance.com:9443/ws"];

// Most interruptions are short. Try the preferred host once more, then
// alternate it with the public backup ports. Never run two subscriptions.
export function binanceUrl(failures: number) {
  if (failures < 2 || failures % 2) return binanceStream;
  return backups[(failures / 2 - 1) % backups.length];
}

// On a fresh workspace navigation, overlap only the public handshake with
// hydration. Never send subscriptions or credentials from the early hook.
let pending: WebSocket | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
function release() {
  clearTimeout(expiry);
  window.removeEventListener("pagehide", discard);
  const socket = pending;
  pending = undefined;
  return socket;
}
function discard() {
  release()?.close();
}
function park(socket: WebSocket) {
  pending = socket;
  socket.addEventListener(
    "close",
    () => {
      if (pending === socket) release();
    },
    { once: true },
  );
  expiry = setTimeout(discard, 8000);
  window.addEventListener("pagehide", discard, { once: true });
}

// Reuse the public four-pair landing socket on a deliberate workspace
// transition, independent of whether React unmounts or mounts first.
let landing: (() => WebSocket | undefined) | undefined;
let enteringUntil = 0;
let featured: Ticker[] = [];
export function rememberFeatured(rows: Ticker[]) {
  featured = rows.filter((row) => row.source === "Binance").slice(0, 4);
}
export function recentFeatured(symbol: string, now: number) {
  return featured.find((q) => q.symbol === symbol && q.asOf <= now + 5000 && now - q.asOf <= 5000);
}
export function offerLandingSocket(take: () => WebSocket | undefined) {
  landing = take;
  return () => {
    if (landing !== take) return;
    landing = undefined;
    if (Date.now() >= enteringUntil || pending || document.hidden || navigator.onLine === false) return;
    const socket = take();
    if (socket) park(socket);
  };
}

type Startup = { socket?: WebSocket; release: () => void; preloaded?: boolean };
export function adoptSpotConnection() {
  // The client bundle can execute before the layout script on a warm cache.
  const browser = window as Window & { __cfBoot?: Startup; __cfHooksActive?: boolean };
  browser.__cfHooksActive = true;
  const hint = browser.__cfBoot;
  if (!hint?.release) return false;
  hint.release();
  if (hint.socket) {
    const socket = hint.socket;
    if (pending || navigator.onLine === false || document.hidden) socket.close();
    else if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
      park(socket);
  }
  return !!hint.preloaded;
}

export function warmSpotConnection() {
  if (pending || document.hidden || navigator.onLine === false) return;
  if (landing) {
    enteringUntil = Date.now() + 8000;
    return;
  }
  try {
    park(new WebSocket(binanceStream));
  } catch {
    // The market hook has normal retry and REST backup paths.
  }
}
export function spotConnection(failures: number) {
  enteringUntil = 0;
  const take = landing;
  landing = undefined;
  const socket = pending ? release() : take?.();
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN))
    return socket;
  return new WebSocket(binanceUrl(failures));
}
