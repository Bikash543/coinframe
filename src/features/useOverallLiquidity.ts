"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { depthMessage, type DepthBook } from "@/lib/depth";
import { createDepthChannel, type DepthChannel } from "@/lib/depthChannel";
import { TRACKED, venue } from "@/lib/market";
import { LIQUIDITY_WINDOW_MS, overallLiquidity, requiredLiquidityPairs } from "./liquidity";

// One combined 1 Hz stream instead of polling 20 order books. Keep the
// selection-independent basket alive when the chart changes markets.
const streams = new Map(
  TRACKED.filter((s) => venue(s) === "Binance").map((symbol) => [
    symbol.toLowerCase() + "usdt@depth20",
    symbol,
  ]),
);
const url =
  "wss://data-stream.binance.vision:443/stream?streams=" + Array.from(streams.keys()).join("/");
type Reading = ReturnType<typeof overallLiquidity> & { connecting: boolean };

const initial: Reading = { count: 0, stats: null, connecting: true };
const required = requiredLiquidityPairs(TRACKED.length);

export function subscribeOverallLiquidity(publish: (reading: Reading) => void, selected?: DepthChannel) {
  let active: boolean | undefined;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let check: ReturnType<typeof setTimeout>;
  const books = new Map<string, DepthBook>();
  const versions = new Map<string, number>();
  let current = initial;
  let lastPacket = 0,
    attempts = 0,
    started = 0;

  function disconnect() {
    clearTimeout(timer);
    clearTimeout(check);
    const ws = socket;
    socket = undefined;
    if (ws) selected?.close();
    ws?.close();
    // Rebuild coverage from one connection, even after a brief interruption.
    books.clear();
    versions.clear();
  }

  function refresh() {
    clearTimeout(check);
    const now = Date.now();
    if (socket && now - lastPacket >= 8000) {
      reconnect();
      return;
    }

    // Keep the fast coverage check accurate after a gap. Retain per-pair
    // versions so a delayed older frame cannot revive an expired book.
    for (const [symbol, book] of books) {
      if (now - book.time >= LIQUIDITY_WINDOW_MS || book.time > now) books.delete(symbol);
    }
    const { count, stats } = overallLiquidity(books, TRACKED, now);
    const connecting = !!active && !stats && now - started < 6000;
    if (stats || current.stats || count !== current.count || connecting !== current.connecting) {
      current = { count, stats, connecting };
      publish(current);
    }
    if (!active) return;
    // Keep steady updates at 1 Hz, but never wait past an included book's expiry.
    const delay = stats ? Math.min(1000, LIQUIDITY_WINDOW_MS - stats.oldestAgeMs) : 1000;
    check = setTimeout(refresh, delay);
  }

  function reconnect() {
    disconnect();
    if (!active) return;
    refresh();
    timer = setTimeout(open, Math.min(30000, 1000 * 2 ** Math.min(attempts++, 5)) + Math.random() * 400);
  }

  function open() {
    if (!active) return;
    lastPacket = Date.now();
    let ws: WebSocket;
    const fast = selected?.initialStream();
    try {
      ws = new WebSocket(fast ? url + "/" + fast : url);
    } catch {
      reconnect();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (socket === ws) selected?.open(ws, fast);
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      // The high-frequency stream updates the selected book independently.
      // It never counts towards overall coverage or keeps a silent basket alive.
      if (selected?.route(message?.stream, message?.data)) return;
      const symbol = streams.get(message?.stream);
      if (!symbol) return;
      const now = Date.now();
      const update = depthMessage("Binance", symbol, message.data, now);
      if (!update || update.version < (versions.get(symbol) ?? -1)) return;
      versions.set(symbol, update.version);
      books.set(symbol, update.book);
      lastPacket = now;
      attempts = 0;
      // Show the first representative sample without waiting for a timer tick.
      if (!current.stats && books.size >= required) refresh();
    };
    ws.onerror = ws.onclose = () => {
      if (socket === ws) reconnect();
    };
  }

  function sync() {
    const available = !document.hidden && navigator.onLine !== false;
    if (active === available) return;
    active = available;
    disconnect();
    attempts = 0;
    started = Date.now();
    refresh();
    if (available) open();
  }

  // Defer the first socket through React's development setup/cleanup cycle.
  timer = setTimeout(sync, 0);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  return () => {
    active = false;
    disconnect();
    document.removeEventListener("visibilitychange", sync);
    window.removeEventListener("online", sync);
    window.removeEventListener("offline", sync);
  };
}

export function useOverallLiquidity() {
  const [selected] = useState(createDepthChannel);
  const [reading, setReading] = useState<Reading>(initial);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setReading(initial);
    setAttempt((n) => n + 1);
  }, []);
  useEffect(() => subscribeOverallLiquidity(setReading, selected), [attempt, selected]);
  return useMemo(() => ({ ...reading, retry, selected }), [reading, retry, selected]);
}
