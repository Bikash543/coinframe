"use client";

import { useMemo, useSyncExternalStore } from "react";
import {
  liquidationChannel,
  staleAfter,
  tickerChannel,
  updatePerpetual,
  type PerpetualFeed,
} from "./perpetualStream";

const empty: PerpetualFeed = { status: "offline", ticker: null, events: [], subscribed: false };
const connecting: PerpetualFeed = { ...empty, status: "connecting" };

function listen(contract: string, publish: (state: PerpetualFeed) => void) {
  let socket: WebSocket | null = null;
  let timer: number | undefined;
  let heartbeat: number | undefined;
  let backoff = 1000;
  let feed = connecting;

  function reset() {
    window.clearTimeout(timer);
    window.clearInterval(heartbeat);
    const previous = socket;
    socket = null;
    previous?.close();
  }

  function disconnect() {
    reset();
    feed = { ...empty, events: feed.events };
    publish(feed);
  }

  function retry() {
    disconnect();
    if (!navigator.onLine || document.hidden) return;
    timer = window.setTimeout(connect, backoff + Math.random() * 500);
    backoff = Math.min(backoff * 2, 30_000);
  }

  function connect() {
    if (socket) return;
    window.clearTimeout(timer);
    if (!navigator.onLine || document.hidden) return disconnect();
    feed = { ...connecting, events: feed.events };
    publish(feed);
    let ws: WebSocket;
    try {
      ws = new WebSocket("wss://fx-ws.gateio.ws/v4/ws/usdt");
    } catch {
      retry();
      return;
    }
    socket = ws;
    const start = Date.now();
    heartbeat = window.setInterval(() => {
      if (socket !== ws) return;
      const now = Date.now();
      if (
        now - (feed.ticker?.time ?? start) > staleAfter ||
        (!feed.subscribed && now - start > staleAfter)
      ) {
        return retry();
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ time: Math.floor(now / 1000), channel: "futures.ping" }));
      }
    }, 5000);
    ws.onopen = () => {
      if (socket !== ws) return;
      const time = Math.floor(Date.now() / 1000);
      for (const channel of [tickerChannel, liquidationChannel]) {
        ws.send(JSON.stringify({ time, channel, event: "subscribe", payload: [contract] }));
      }
    };
    ws.onmessage = (event) => {
      if (socket !== ws || typeof event.data !== "string") return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const next = updatePerpetual(feed, message, contract, Date.now());
      if (next === feed) return;
      feed = next;
      if (feed.status === "live" && feed.subscribed) backoff = 1000;
      publish(feed);
    };
    ws.onclose = ws.onerror = () => {
      if (socket === ws) retry();
    };
  }

  function visibility() {
    if(document.hidden) disconnect();
    else connect();
  }

  // Let a Strict Mode probe or a rapid contract switch cancel before connecting.
  timer = window.setTimeout(connect, 0);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("offline", disconnect);
  window.addEventListener("online", connect);
  return () => {
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("offline", disconnect);
    window.removeEventListener("online", connect);
    reset();
  };
}

function createStream(contract: string | null) {
  let current = contract ? connecting : empty;
  return {
    snapshot: () => current,
    subscribe(update: () => void) {
      if (!contract) return () => {};
      return listen(contract, (feed) => {
        current = feed;
        update();
      });
    },
  };
}

export function usePerpetual(contract: string | null): PerpetualFeed {
  const store = useMemo(() => createStream(contract), [contract]);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
