"use client";

import { memo, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { useDepth } from "@/lib/useDepth";
import { TRACKED, venue } from "@/lib/market";
import { clock, short } from "@/lib/format";
import {
  LIQUIDITY_WINDOW_MS,
  liquiditySnapshot,
  liveSlippage,
  requiredLiquidityPairs,
} from "./liquidity";
import type { useOverallLiquidity } from "./useOverallLiquidity";
import s from "./overviewLiquidity.module.css";

// A compact lower bound must never round above the depth we actually observed.
const minimum = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
  roundingMode: "floor",
});

const required = requiredLiquidityPairs(TRACKED.length);
const sizes = [100, 1000, 10_000, 50_000, 100_000];
const bps = (n: number) => (n > 0 && n < 0.01 ? "<0.01" : n.toFixed(2)) + " bps";
const age = (ms: number) => (ms < 1000 ? "<1s" : Math.floor(ms / 1000) + "s");

type Stats = Omit<ReturnType<typeof liquiditySnapshot>, "grade" | "mid"> & { grade: string };

function DepthRow({
  title,
  stats,
  meta,
}: {
  title: string;
  stats: Stats | null;
  meta: React.ReactNode;
}) {
  const bid = stats?.bidShare ?? null;
  const rounded = bid === null ? null : Math.round(bid);
  const smallBid = rounded === 0 && !!stats?.bidValue;
  const smallAsk = rounded === 100 && !!stats?.askValue;
  const depth = (n: number, limited: boolean) => (limited ? "≥ " + minimum.format(n) : short(n));
  return (
    <div className={s.row}>
      <div className={s.lead}>
        <div className={s.title}>
          <h3>{title}</h3>
          {stats && <strong data-grade={stats.grade}>{stats.grade}</strong>}
        </div>
        <div className={s.meta}>{meta}</div>
      </div>
      <div className={s.total}>
        <span>Total depth</span>
        <b>
          {stats ? depth(stats.bidValue + stats.askValue, stats.bidLimited || stats.askLimited) : "—"}
        </b>
      </div>
      <div>
        <span>Spread</span>
        <b>{stats ? bps(stats.spreadBps) : "—"}</b>
      </div>
      <div>
        <span>Bid depth</span>
        <b>{stats ? depth(stats.bidValue, stats.bidLimited) : "—"}</b>
      </div>
      <div>
        <span>Ask depth</span>
        <b>{stats ? depth(stats.askValue, stats.askLimited) : "—"}</b>
      </div>
      <div className={s.balance}>
        <div>
          {stats && rounded === null ? (
            <span className={s.empty}>No orders in range</span>
          ) : (
            <>
              <span className="positive">
                Bids {rounded === null ? "—" : smallBid ? "<1%" : smallAsk ? ">99%" : rounded + "%"}
              </span>
              <span className="negative">
                Asks{" "}
                {rounded === null ? "—" : smallAsk ? "<1%" : smallBid ? ">99%" : 100 - rounded + "%"}
              </span>
            </>
          )}
        </div>
        <div className={s.bar} data-ready={bid !== null}>
          {bid !== null && <div style={{ width: bid + "%" }} />}
        </div>
      </div>
    </div>
  );
}

function SelectedDepth({ symbol, selected }: { symbol: string; selected: ReturnType<typeof useOverallLiquidity>["selected"] }) {
  const { book, status, retry } = useDepth(symbol, selected);
  const [size, setSize] = useState(1000);
  const stats = book && status !== "offline" ? liquiditySnapshot(book) : null;
  const estimate = liveSlippage(book, status, size);
  const labels = { live: "Live", delayed: "Delayed", connecting: "Connecting", offline: "Unavailable" };
  return (
    <>
      <DepthRow
        title={symbol + " liquidity"}
        stats={stats}
        meta={
          <>
            <span>
              {venue(symbol)} · {labels[status]}
              {book && stats && " · " + clock(book.time) + " UTC"}
            </span>
            {(status === "offline" || status === "delayed") && (
              <button
                type="button"
                className="link"
                aria-label={"Retry " + symbol + " liquidity"}
                onClick={retry}
              >
                <RefreshCw size={12} aria-hidden />
                Retry
              </button>
            )}
          </>
        }
      />
      <div className={s.estimate}>
        <label>
          {symbol} estimated slippage
          <select
            value={size}
            onChange={(event) => setSize(Number(event.target.value))}
            aria-label={symbol + " estimated slippage by order size in USDT"}
          >
            {sizes.map((amount) => (
              <option key={amount} value={amount}>
                {amount.toLocaleString("en-US")} USDT
              </option>
            ))}
          </select>
        </label>
        {estimate ? (
          <div className={s.costs}>
            <span>
              Buy <b>{estimate.buy === null ? "Insufficient asks" : bps(estimate.buy)}</b>
            </span>
            <span>
              Sell <b>{estimate.sell === null ? "Insufficient bids" : bps(estimate.sell)}</b>
            </span>
          </div>
        ) : (
          <span>{status === "connecting" ? "Waiting for quotes" : "Live quotes required"}</span>
        )}
      </div>
    </>
  );
}

export default memo(function OverviewLiquidity({
  symbol,
  reading,
}: {
  symbol: string;
  reading: ReturnType<typeof useOverallLiquidity>;
}) {
  const { stats, count, connecting, retry } = reading;
  return (
    <section className={"panel " + s.panel} aria-label="Spot liquidity in USDT">
      <DepthRow
        title="Overall liquidity"
        stats={stats}
        meta={
          <>
            <span>
              {count}/{TRACKED.length} pairs ·{" "}
              {stats
                ? "Oldest " + age(stats.oldestAgeMs)
                : connecting
                  ? "Connecting"
                  : "Need " + (required - count) + " more"}
            </span>
            {!stats && !connecting && (
              <button
                type="button"
                className="link"
                aria-label="Retry overall liquidity"
                onClick={retry}
              >
                <RefreshCw size={12} aria-hidden />
                Retry
              </button>
            )}
          </>
        }
      />
      <SelectedDepth symbol={symbol} selected={reading.selected} />
      <div className={s.footer}>
        <details className={s.info}>
          <summary>
            USDT depth within ±0.10% <ChevronDown size={13} aria-hidden />
          </summary>
          <p>
            Depth and shares use visible orders within 0.10% of the midpoint. ≥ marks a lower bound when
            all 20 prices fit in range. Spread measures the gap between best bid and ask. One basis point
            (bp) equals 0.01%.
          </p>
          <p>
            Slippage compares the average fill price to the best ask for buys or best bid for sells.
            Estimates use up to 20 live prices per side, even outside the range, and exclude fees. Orders
            can change before a fill.
          </p>
          <p>
            High requires at least 50,000 USDT on each side and a spread of 2 bps or less. Moderate
            requires 5,000 per side and 10 bps or less. Other available pairs show Low.
          </p>
          <p>
            Overall shows combined depth and median spread for at least {required} of {TRACKED.length}{" "}
            Binance pairs received in the last {LIQUIDITY_WINDOW_MS / 1000} seconds. High or Low requires
            a majority. Otherwise the rating is Moderate.
          </p>
          {stats && (
            <p>
              {stats.grades.High} high · {stats.grades.Moderate} moderate · {stats.grades.Low} low
            </p>
          )}
          <p>
            {stats?.missing.length
              ? "Missing from this sample · " + stats.missing.join(", ")
              : "Core pairs · " + TRACKED.join(", ")}
          </p>
        </details>
      </div>
    </section>
  );
});
