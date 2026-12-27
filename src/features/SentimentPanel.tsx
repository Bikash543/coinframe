"use client";

import { useEffect, useState, memo } from "react";
import { TrendingUp, TrendingDown, Minus, Clock3 } from "lucide-react";
import type { Ticker } from "@/lib/market";
import { createBreadthFeed } from "./breadthFeed";
import { breadth, type Bias, type Reference } from "./sentiment";

export function Direction({ value }: { value: Bias | "Loading…" }) {
  const up = value === "Bullish",
    down = value === "Bearish";
  const Icon = up ? TrendingUp : down ? TrendingDown : value === "Neutral" ? Minus : Clock3;
  return (
    <span className={"direction " + (up ? "positive" : down ? "negative" : "neutral")}>
      <Icon size={15} />
      {value}
    </span>
  );
}

export function SplitBar({ buy, sell, total }: { buy: number; sell: number; total: number }) {
  return (
    <div className="balance-bar" aria-hidden="true">
      {!!buy && <span className="buy-part" style={{ width: (100 * buy) / total + "%" }} />}
      {!!sell && <span className="sell-part" style={{ width: (100 * sell) / total + "%" }} />}
    </div>
  );
}

const subscribe = createBreadthFeed();

export function useReferences() {
  const [state, setState] = useState<Map<string, Reference>>();
  useEffect(() => subscribe(setState), []);
  return state;
}

const empty = new Map<string, Reference>();
export const MarketBias = memo(function MarketBias({
  tickers,
  now,
  references,
}: {
  tickers: Ticker[];
  now: number;
  references: Map<string, Reference> | undefined;
}) {
  return (
    <section className="panel breadth-panel" aria-label="Overall market bias">
      {([24, 4] as const).map((hours) => {
        const { up, down, flat, total, bias } = breadth(tickers, hours, references ?? empty, now);
        const loading = (hours === 4 && !references) || !now;
        return (
          <div className="breadth-reading" key={hours}>
            <div className="bias-line">
              <h3>{hours}h bias</h3>
              <Direction value={loading ? "Loading…" : bias} />
              <small>{loading ? "" : total + " markets"}</small>
            </div>
            <SplitBar buy={up} sell={down} total={total} />
            <div className="bias-caption">
              {loading ? (
                <span>Checking prices…</span>
              ) : (
                <>
                  <span className="positive">{up} up</span>
                  <span>{flat} flat</span>
                  <span className="negative">{down} down</span>
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
});
