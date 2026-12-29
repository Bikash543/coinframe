"use client";
import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { price } from "@/lib/format";
import type { SpotSource, Ticker } from "@/lib/market";
import type { CurrentPrice } from "@/lib/currentPrice";

const empty = () => null;
const idle = () => {};

export type LiveMarket = {
  symbol: string;
  source: SpotSource;
  feed?: CurrentPrice;
  now?: number;
};
export function useLivePrice({ symbol, source, feed, now }: LiveMarket, asOf = 0) {
  const subscribe = useCallback(
    (notify: () => void) => feed?.subscribePrice(notify, source) ?? idle,
    [feed, source],
  );
  const latest = useSyncExternalStore(
    subscribe,
    () => feed?.get(source, symbol) ?? null,
    empty,
  );
  return latest && now && latest.asOf >= asOf && latest.asOf <= now + 5000 && now - latest.asOf < 15000
    ? latest
    : null;
}

// A trade is useful immediately even before the slower 24h summary arrives.
// Rerender the number independently and never mix chart venues or markets.
export default function LiveSpotPrice({
  symbol,
  source,
  quote,
  feed,
  now,
  chart,
  fallback = "—",
}: LiveMarket & {
  quote?: Ticker;
  chart?: boolean;
  fallback?: ReactNode;
}) {
  const latest = useLivePrice({ symbol, source, feed, now }, quote?.asOf) ?? quote;
  if (!latest) return fallback;
  if (!chart) return price(latest.price);
  return (
    <strong className="chart-price">
      <span className="sr-only">Price in USDT </span>
      {price(latest.price)}
    </strong>
  );
}
