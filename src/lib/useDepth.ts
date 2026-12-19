"use client";

import { useCallback, useEffect, useState } from "react";
import { depthMessage, depthStatus, readDepthBook, type DepthBook, type DepthStatus } from "./depth";
import { SYMBOLS, venue } from "./market";

type Feed = { symbol: string; book: DepthBook | null; status: DepthStatus };

function subscribe(symbol: string, publish: (feed: Feed) => void) {
  const source = venue(symbol);
  const controller = new AbortController();
  const { signal } = controller;
  const started = Date.now();
  let socket: WebSocket | null = null;
  let reconnect: ReturnType<typeof setTimeout>;
  let failures = 0;
  let lastPacket = 0;
  let snapshotAfter = started + 1200;
  let loading = false;
  let streamed = false;
  let version = -1;
  let book: DepthBook | null = null;
  let shown: DepthBook | null = null;
  let status: DepthStatus = "connecting";

  function disconnect() {
    const current = socket;
    socket = null;
    current?.close();
    streamed = false;
    if (signal.aborted) return;
    const backoff = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
    reconnect = setTimeout(connect, backoff + Math.random() * 300);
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
      const now = Date.now();
      const update = depthMessage(source, symbol, body, now);
      if (!update || update.version < version || (book && update.book.time < book.time)) return;
      version = update.version;
      failures = 0;
      lastPacket = now;
      streamed = true;
      book = update.book;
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
      book = next;
      streamed = false;
    } catch {
      // Keep any recent book visibly delayed until it expires.
    } finally {
      snapshotAfter = Date.now() + 3000;
      loading = false;
    }
  }

  const timer = setInterval(() => {
    const now = Date.now();
    if (socket && now - lastPacket > 8000) disconnect();
    const next = depthStatus(book, streamed, started, now);
    if (next !== "live" && !loading && now >= snapshotAfter) void fallback();
    const visible = next === "offline" ? null : book;
    if (next !== status || visible !== shown) {
      shown = visible;
      status = next;
      publish({ symbol, book: visible, status });
    }
  }, 200);
  connect();
  return () => {
    controller.abort();
    clearInterval(timer);
    clearTimeout(reconnect);
    disconnect();
  };
}

export function useDepth(symbol: string) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setFeed(null);
    setAttempt((n) => n + 1);
  }, []);
  const supported = SYMBOLS.includes(symbol);
  useEffect(() => {
    if (!supported) return;
    // Defer opening so React's development setup/cleanup cycle creates just one socket.
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      setFeed(null);
      stop = subscribe(symbol, setFeed);
    }, 0);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [symbol, supported, attempt]);

  const current = feed?.symbol === symbol ? feed : undefined;
  const status: DepthStatus = current?.status ?? (supported ? "connecting" : "offline");
  return { book: current?.book ?? null, status, retry };
}
