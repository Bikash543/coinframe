"use client";

import { memo } from "react";
import { ChevronDown } from "lucide-react";
import { TRACKED, type Ticker } from "@/lib/market";
import { MarketBias, useReferences } from "./SentimentPanel";
import { useOverallLiquidity } from "./useOverallLiquidity";
import OverviewLiquidity from "./OverviewLiquidity";
import { tradeMeter } from "./tradeMeter";
import s from "./tradeMeter.module.css";

const action = { buy: "Buy-side bias", sell: "Sell-side bias", wait: "Wait" };
const trend = { buy: "Bullish", sell: "Bearish", wait: "Mixed" };

export default memo(function OverviewConditions({
  symbol,
  tickers,
  now,
  live,
}: {
  symbol: string;
  tickers: Ticker[];
  now: number;
  live: boolean;
}) {
  const references = useReferences();
  const depth = useOverallLiquidity();
  const grade = depth.stats?.grade ?? null;
  const { side, reason, core, score, count, rising, falling } = tradeMeter(
    tickers,
    references ?? new Map(),
    now,
    TRACKED,
    live,
    grade,
  );
  const available = score !== null;
  const label = available ? action[side] : "Waiting for data";
  return (
    <>
      <section className={"panel " + s.panel} aria-label="Market trade meter">
        <div className={s.line}>
          <div className={s.reading}>
            <h2>Trade meter</h2>
            <strong data-side={side}>{label}</strong>
          </div>
          <div className={s.gauge}>
            <div
              className={s.track}
              data-ready={available}
              role="img"
              aria-label={
                available
                  ? "Net market breadth " + score + " percentage points"
                  : "Market breadth unavailable"
              }
            >
              {available && <i style={{ left: 50 + score / 2 + "%" }} />}
            </div>
            <div className={s.scale}>
              <span>Bearish</span>
              <span>{available ? (score > 0 ? "+" : "") + score + " pp" : "Mixed"}</span>
              <span>Bullish</span>
            </div>
          </div>
          <div className={s.reason}>
            <b>
              {available ? (
                <>
                  {rising} up · {falling} down · {count - rising - falling} mixed
                </>
              ) : (
                count + " pairs compared over 4h and 24h"
              )}
            </b>
            <p>{reason}</p>
          </div>
          <div className={s.checks}>
            <span>
              BTC &amp; ETH <b>{available && core.ready ? trend[core.aligned] : "—"}</b>
            </span>
            <span>
              Liquidity <b>{grade ?? "—"}</b>
            </span>
          </div>
        </div>
        <details>
          <summary>
            How to read it <ChevronDown size={13} />
          </summary>
          <p>
            The marker shows net breadth in percentage points (pp). Subtract the share falling over both
            periods from the share rising over both. Mixed pairs include unchanged prices. The meter
            describes current conditions for paper trading. It does not predict the next move.
          </p>
          <p>
            A setup needs 60% agreement across at least 400 pairs and 60% confirmation from at least 18
            of the 20 core pairs, including BTC and ETH. Core moves must reach 0.25% over 4h and 0.50%
            over 24h in the same direction. Low or missing liquidity forces Wait.
          </p>
          <p>
            {count} matching pairs · {core.count} core pairs · {core.buyers} confirm up · {core.sellers}{" "}
            confirm down
          </p>
          <p>
            In a replay from December 2025 through November 2026, the core rule matched the next 4h
            direction of the equal-weight basket in 200 of 463 calls (43.2%). The archive cannot verify
            the full market or liquidity checks.
          </p>
        </details>
      </section>
      <div className="market-grid conditions-grid">
        <OverviewLiquidity symbol={symbol} reading={depth} />
        <MarketBias tickers={tickers} now={now} references={references} />
      </div>
    </>
  );
});
