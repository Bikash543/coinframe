import { depthMessage, depthStatus, readDepthBook, type DepthBook, type DepthStatus } from "./depth";

import type { DepthChannel } from "./depthChannel";

export type DepthFeed = { symbol: string; book: DepthBook | null; status: DepthStatus };

type Source = Parameters<typeof depthMessage>[0];
type Publish = (feed: DepthFeed) => void;

function openDepth(symbol: string, source: Source, publish: Publish, channel?: DepthChannel) {
  const controller = new AbortController();
  const { signal } = controller;
  const started = Date.now();
  let socket: WebSocket | null = null;
  let detach: (() => void) | undefined;
  let reconnect: ReturnType<typeof setTimeout>;
  let failures = 0;
  let lastPacket = 0;
  let snapshotAfter = 0;
  let loading = false;
  let streamed = false;
  let version = -1;
  let book: DepthBook | null = null;
  let shown: DepthBook | null = null;
  let status: DepthStatus = "connecting";

  // Show changes in availability immediately. Coalesce bursts of full books
  // to the stream's 100 ms cadence, always displaying the latest valid one.
  let nextPaint = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  function show() {
    const now = Date.now();
    const next = depthStatus(book, streamed, started, now);
    const visible = next === "offline" ? null : book;
    if (next === status && visible === shown) return;
    if (next === status && now < nextPaint) {
      pending ??= setTimeout(() => {
        pending = undefined;
        show();
      }, nextPaint - now);
      return;
    }
    clearTimeout(pending);
    pending = undefined;
    nextPaint = now + 100;
    shown = visible;
    status = next;
    publish({ symbol, book: visible, status });
  }

  function check() {
    show();
    // Give a healthy socket a head start. A failed connection needs a
    // snapshot right away, while repeated failures keep the polling limit.
    const now = Date.now();
    if (
      status !== "live" &&
      !loading &&
      now >= snapshotAfter &&
      ((!socket && !detach) || now - started >= 600)
    ) {
      void fallback();
    }
  }

  function disconnect() {
    const current = socket;
    socket = null;
    current?.close();
    streamed = false;
    if (signal.aborted) return;
    check();
    const backoff = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
    reconnect = setTimeout(connect, backoff + Math.random() * 300);
  }

  function accept(body: unknown) {
    const now = Date.now();
    const update = depthMessage(source, symbol, body, now);
    if (!update || update.version < version || (book && update.book.time < book.time)) return;
    version = update.version;
    failures = 0;
    lastPacket = now;
    streamed = true;
    book = update.book;
    show();
  }

  function connect() {
    if (signal.aborted) return;
    lastPacket = Date.now();
    let ws: WebSocket;
    try {
      ws = new WebSocket(
        source === "Gate"
          ? "wss://api.gateio.ws/ws/v4/"
          : "wss://data-stream.binance.vision:443/ws/" + symbol.toLowerCase() + "usdt@depth20@100ms",
      );
    } catch {
      disconnect();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws || source !== "Gate") return;
      ws.send(
        JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          channel: "spot.order_book",
          event: "subscribe",
          payload: [symbol + "_USDT", "20", "100ms"],
        }),
      );
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      let body: unknown;
      try {
        body = JSON.parse(event.data);
      } catch {
        return;
      }
      accept(body);
    };
    ws.onerror = ws.onclose = () => {
      if (socket === ws) disconnect();
    };
  }

  async function fallback() {
    loading = true;
    try {
      const response = await fetch("/api/depth?symbol=" + encodeURIComponent(symbol), {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      });
      if (!response.ok) return;
      const data: unknown = await response.json();
      const now = Date.now();
      // A slow REST response must never replace a recovered live subscription.
      if (signal.aborted || depthStatus(book, streamed, started, now) === "live") return;
      const next = readDepthBook(symbol, data, now);
      if (!next || (book && next.time <= book.time)) return;
      // Binance streams use local receipt time. A server clock a few seconds
      // ahead must not suppress subsequent live books. Only move time back.
      book = source === "Binance" && next.time > now ? { ...next, time: now } : next;
      streamed = false;
      show();
    } catch {
      // Keep any recent book visibly delayed until it expires.
    } finally {
      snapshotAfter = Date.now() + 3000;
      loading = false;
    }
  }

  const timer = setInterval(() => {
    if (detach && Date.now() - lastPacket >= 8000) {
      // A live basket does not imply the fast stream is healthy. Retire
      // only this subscription and recover on a dedicated connection.
      detach();
      detach = undefined;
      streamed = false;
      check();
      connect();
    } else if (socket && Date.now() - lastPacket >= 8000) disconnect();
    else check();
  }, 200);
  if (channel && source === "Binance") {
    lastPacket = started;
    detach = channel.subscribe(
      symbol,
      (body) => {
        if (!signal.aborted && detach) accept(body);
      },
      () => {
        if (signal.aborted || !detach) return;
        streamed = false;
        show();
        if (!loading && Date.now() >= snapshotAfter && !document.hidden && navigator.onLine !== false)
          void fallback();
      },
    );
  } else connect();
  return () => {
    controller.abort();
    detach?.();
    clearInterval(timer);
    clearTimeout(reconnect);
    clearTimeout(pending);
    disconnect();
  };
}

// Binance books use receipt time. Drop a suspended tab's old socket so its
// queued packets cannot appear fresh on return.
export function subscribeDepth(
  symbol: string,
  source: Source,
  publish: Publish,
  channel?: DepthChannel,
) {
  let stop: (() => void) | undefined;
  function sync() {
    if (document.hidden || navigator.onLine === false) {
      stop?.();
      stop = undefined;
      publish({ symbol, book: null, status: "offline" });
    } else if (!stop) {
      publish({ symbol, book: null, status: "connecting" });
      stop = openDepth(symbol, source, publish, channel);
    }
  }
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  sync();
  return () => {
    document.removeEventListener("visibilitychange", sync);
    window.removeEventListener("online", sync);
    window.removeEventListener("offline", sync);
    stop?.();
  };
}
