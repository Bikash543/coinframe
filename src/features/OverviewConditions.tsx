"use client";

import { memo } from "react";
import { ChevronDown } from "lucide-react";
import { SYMBOLS, TRACKED, type Ticker } from "@/lib/market";
import { MarketBias, useReferences } from "./SentimentPanel";
import { useOverallLiquidity } from "./useOverallLiquidity";
import SessionClock from "./SessionClock";
import OverviewLiquidity from "./OverviewLiquidity";
import { tradeMeter } from "./tradeMeter";
import s from "./tradeMeter.module.css";

const universe = new Set(SYMBOLS);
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
  const { side, label, reason, core, score, count, rising, falling, flat, coverage } = tradeMeter(
    tickers,
    references,
    now,
    TRACKED,
    live,
    grade,
    universe,
  );
  const available = score !== null;
  const mixed = count - rising - falling;
  return (
    <>
      <SessionClock now={now} />
      <section className={"panel " + s.panel} aria-label="Market trade meter">
        <div className={s.line}>
          <div className={s.reading}>
            <h2>Trade meter</h2>
            <strong data-side={side}>{label}</strong>
            <small>Informational only</small>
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
            <div className={s.scale} aria-hidden="true">
              <span>Bearish</span>
              <span>{available ? (score > 0 ? "+" : "") + score + " pp" : "—"}</span>
              <span>Bullish</span>
            </div>
          </div>
          <div className={s.reason}>
            <b>
              {available ? (
                <>
                  {rising} up · {falling} down · {mixed} mixed
                </>
              ) : (
                "4h and 24h breadth unavailable"
              )}
            </b>
            <p>{reason}</p>
          </div>
          <div className={s.checks}>
            <span>
              BTC &amp; ETH <b>{available && core.leadersReady ? trend[core.aligned] : "—"}</b>
            </span>
            <span>
              Liquidity <b>{grade ?? "—"}</b>
            </span>
          </div>
        </div>
        <details>
          <summary>
            <span>
              Coverage &amp; method <ChevronDown size={13} aria-hidden="true" />
            </span>
            {coverage.sampled && (
              <span className={s.sample}>
                {count}/{universe.size} pairs matched · {core.count}/{TRACKED.length} core
              </span>
            )}
          </summary>
          {coverage.sampled && (
            <>
              <dl className={s.coverage}>
                <div>
                  <dt>Fresh 24h quotes</dt>
                  <dd>
                    {coverage.fresh} of {universe.size}
                  </dd>
                </div>
                <div>
                  <dt>Missing or invalid 4h open</dt>
                  <dd>{coverage.missingOpen}</dd>
                </div>
                <div>
                  <dt>Outside the 4h window</dt>
                  <dd>{coverage.outsideWindow}</dd>
                </div>
                <div>
                  <dt>Matched pairs</dt>
                  <dd>
                    {count} of {universe.size}
                  </dd>
                </div>
              </dl>
              {available && (
                <p>
                  Mixed pairs · {mixed - flat} with opposing moves · {flat} flat in at least one period.
                  Of {core.count} matched core pairs, {core.buyers} confirm up and {core.sellers} confirm
                  down.
                </p>
              )}
            </>
          )}
          <p>
            Each matched pair counts once. Quotes must be no more than 90 seconds old. The opening price
            must be within five minutes of the 4h mark. The marker shows the share rising over both
            periods minus the share falling over both, in percentage points (pp).
          </p>
          <p>
            A directional bias requires 60% agreement across at least 400 matched pairs and 60%
            confirmation from at least 18 of the {TRACKED.length} core pairs. BTC and ETH must both
            confirm. Core moves must reach 0.25% over 4h and 0.50% over 24h in the same direction. Low or
            missing liquidity blocks a bias. The meter describes conditions for paper trading and does
            not predict the next move.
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
