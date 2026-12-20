"use client";

import { useEffect, useState } from "react";
import { depthMessage, type DepthBook } from "@/lib/depth";
import { TRACKED, venue } from "@/lib/market";
import { overallLiquidity } from "./liquidity";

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

export function useOverallLiquidity() {
  const [reading, setReading] = useState<Reading>({ count: 0, stats: null, connecting: true });
  useEffect(() => {
    let closed = false;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const books = new Map<string, DepthBook>();
    const versions = new Map<string, number>();
    let lastPacket = 0,
      attempts = 0,
      started = Date.now();

    function disconnect() {
      clearTimeout(timer);
      const ws = socket;
      socket = undefined;
      ws?.close();
    }
    function reconnect() {
      disconnect();
      if (!closed && !document.hidden)
        timer = setTimeout(
          open,
          Math.min(30000, 1000 * 2 ** Math.min(attempts++, 5)) + Math.random() * 400,
        );
    }
    function open() {
      if (closed || document.hidden) return;
      lastPacket = Date.now();

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        reconnect();
        return;
      }
      socket = ws;
      ws.onmessage = (event) => {
        if (socket !== ws) return;
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        const symbol = streams.get(message?.stream);
        if (!symbol) return;
        const now = Date.now();
        const update = depthMessage("Binance", symbol, message.data, now);
        if (!update || update.version < (versions.get(symbol) ?? -1)) return;
        versions.set(symbol, update.version);
        books.set(symbol, update.book);
        lastPacket = now;
        attempts = 0;
      };
      ws.onerror = ws.onclose = () => {
        if (socket === ws) reconnect();
      };
    }
    function resume() {
      disconnect();
      books.clear();
      versions.clear();
      started = Date.now();
      setReading({ count: 0, stats: null, connecting: true });
      if (!document.hidden) open();
    }
    timer = setTimeout(open, 0);
    const interval = setInterval(() => {
      if (document.hidden) return;
      const now = Date.now();
      if (socket && now - lastPacket >= 8000) reconnect();
      const update = overallLiquidity(books, TRACKED, now);
      setReading({ ...update, connecting: !update.stats && now - started < 6000 });
    }, 1000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      closed = true;
      disconnect();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  return reading;
}
