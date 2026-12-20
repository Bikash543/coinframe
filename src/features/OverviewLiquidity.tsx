"use client";

import Link from "next/link";
import { memo } from "react";
import { ArrowUpRight, ChevronDown, RefreshCw } from "lucide-react";
import { useDepth } from "@/lib/useDepth";
import { TRACKED, venue } from "@/lib/market";
import { clock, short } from "@/lib/format";
import { liquiditySnapshot } from "./liquidity";
import type { useOverallLiquidity } from "./useOverallLiquidity";
import s from "./overviewLiquidity.module.css";

// A compact lower bound must never round above the depth we actually observed.
const minimum = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
  roundingMode: "floor",
});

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
  const bid = stats?.bidShare == null ? null : Math.round(stats.bidShare);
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
        <b>{stats ? (stats.spreadBps < 0.01 ? "<0.01" : stats.spreadBps.toFixed(2)) + " bps" : "—"}</b>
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
          <span className="positive">Bids {bid !== null ? bid + "%" : "—"}</span>
          <span className="negative">Asks {bid !== null ? 100 - bid + "%" : "—"}</span>
        </div>
        <div className={s.bar} data-ready={bid !== null}>
          {bid !== null && <div style={{ width: bid + "%" }} />}
        </div>
      </div>
    </div>
  );
}

function SelectedDepth({ symbol }: { symbol: string }) {
  const { book, status, retry } = useDepth(symbol);
  const stats = book && status !== "offline" ? liquiditySnapshot(book) : null;
  return (
    <DepthRow
      title={symbol + " liquidity"}
      stats={stats}
      meta={
        <>
          {venue(symbol)} ·{" "}
          {
            { live: "Live", delayed: "Delayed", connecting: "Connecting", offline: "Unavailable" }[
              status
            ]
          }
          {book && stats && " · " + clock(book.time) + " UTC"}
          {status === "offline" && (
            <button className="link" onClick={retry}>
              <RefreshCw size={12} />
              Retry
            </button>
          )}
        </>
      }
    />
  );
}

export default memo(function OverviewLiquidity({
  symbol,
  reading,
}: {
  symbol: string;
  reading: ReturnType<typeof useOverallLiquidity>;
}) {
  const { stats, count, connecting } = reading;
  return (
    <section className={"panel " + s.panel} aria-label="Spot liquidity in USDT">
      <DepthRow
        title="Overall liquidity"
        stats={stats}
        meta={
          <>
            {count}/{TRACKED.length} core pairs ·{" "}
            {stats ? "Binance" : connecting ? "Connecting" : "Insufficient data"}
          </>
        }
      />
      <SelectedDepth key={symbol} symbol={symbol} />
      <div className={s.footer}>
        <details className={s.info}>
          <summary>
            USDT depth within ±0.10% <ChevronDown size={13} />
          </summary>
          <p>
            Depth sums the visible orders within 0.10% of each pair’s midpoint, up to 20 prices per side.
            ≥ means more orders may be outside this feed. Spread is the gap between the best bid and ask.
            One basis point (bp) equals 0.01%.
          </p>
          <p>
            High requires at least 50,000 USDT on each side and a spread of 2 bps or less. Moderate
            requires 5,000 per side and 10 bps or less. Other available pairs show Low.
          </p>
          <p>
            Overall uses fresh Binance order books from at least 15 of these 20 USDT pairs, with a median
            spread and combined depth. High or Low requires a majority of pairs at that level. Otherwise
            the rating is Moderate. Orders can change before a trade fills.
          </p>
          {stats && (
            <p>
              {stats.grades.High} high · {stats.grades.Moderate} moderate · {stats.grades.Low} low
            </p>
          )}
          <p>{TRACKED.join(", ")}</p>
        </details>
        <Link className={s.open} href="/order-flow">
          Order flow <ArrowUpRight size={14} />
        </Link>
      </div>
    </section>
  );
});
