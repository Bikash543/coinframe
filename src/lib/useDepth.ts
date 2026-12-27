"use client";

import { useCallback, useEffect, useState } from "react";
import { subscribeDepth, type DepthFeed } from "./depthFeed";
import type { DepthStatus } from "./depth";
import type { DepthChannel } from "./depthChannel";
import { SYMBOLS, venue } from "./market";

export function useDepth(symbol: string, channel?: DepthChannel) {
  const [feed, setFeed] = useState<DepthFeed | null>(null);
  const [retryFor, setRetryFor] = useState<{ symbol: string }>();
  const retry = useCallback(() => {
    setFeed(null);
    setRetryFor({ symbol });
  }, [symbol]);
  const supported = SYMBOLS.includes(symbol);
  useEffect(() => {
    if (!supported) return;
    // Defer opening so React's development setup/cleanup cycle creates just one socket.
    let stop: (() => void) | undefined;
    const shared =
      channel && venue(symbol) === "Binance" && retryFor?.symbol !== symbol ? channel : undefined;
    const timer = setTimeout(() => {
      stop = subscribeDepth(symbol, venue(symbol), setFeed, shared);
    }, 0);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [symbol, supported, retryFor, channel]);

  const current = feed?.symbol === symbol ? feed : undefined;
  const status: DepthStatus = current?.status ?? (supported ? "connecting" : "offline");
  return { book: current?.book ?? null, status, retry };
}
