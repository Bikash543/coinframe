"use client";

import { memo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { type Trade, venue } from "@/lib/market";
import type { DepthBook } from "@/lib/depth";
import { clock, short } from "@/lib/format";
import { useDepth } from "@/lib/useDepth";
import { estimateFill, liquidity } from "./liquidity";
import { levelPrice } from "./heatGrid";
import Heatmap from "./Heatmap";
import DeltaPanel from "./DeltaPanel";
import s from "./orderFlow.module.css";

const Delta = memo(DeltaPanel);
const number = (n: number) =>
  Number(n.toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 12 });
const bps = (value: number) => (value > 0 && value < 0.01 ? "<0.01" : value.toFixed(2));
function Ladder({ book, levels }: { book: DepthBook; levels: number }) {
  const bids = book.bids.slice(0, levels),
    asks = book.asks.slice(0, levels);
  const peak = Math.max(...bids.concat(asks).map(([p, q]) => p * q));
  function side(data: typeof bids, buy: boolean) {
    return (
      <div className={s.side}>
        <div className={s.level}>
          <span>USDT</span>
          <span>{buy ? "Bid price" : "Ask price"}</span>
        </div>
        {data.map(([p, q]) => (
          <div
            key={p}
            className={s.level}
            title={number(q) + " " + book.symbol + " at " + levelPrice(p) + " USDT"}
          >
            <i style={{ width: (100 * p * q) / peak + "%" }} />
            <span>{short(p * q)}</span>
            <b className={buy ? "positive" : "negative"}>{levelPrice(p)}</b>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={s.ladder} tabIndex={0} role="region" aria-label="Bid and ask levels">
      {side(bids, true)}
      {side(asks, false)}
    </div>
  );
}
function FillEstimate({
  book,
  levels,
  delayed,
  stats,
}: {
  book: DepthBook | null;
  levels: number;
  delayed: boolean;
  stats: ReturnType<typeof liquidity> | null;
}) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("1000");
  const valid = Number.isFinite(+amount) && +amount >= 0.01;
  const fill = valid && book && estimateFill(book, side, Number(amount), levels);
  const quote = book && (side === "buy" ? book.asks[0][0] : book.bids[0][0]);
  const available = stats && (side === "buy" ? stats.askValue : stats.bidValue);
  return (
    <section className={"panel " + s.sim} aria-label="Estimated market fill">
      <div>
        <h2>Estimated market fill</h2>
        <p className={s.caption}>
          {delayed && book ? "Delayed snapshot · " + clock(book.time) + " UTC" : "Visible orders only"} ·
          Excludes fees
        </p>
        {quote && (
          <p className={s.caption}>
            Best {side === "buy" ? "ask" : "bid"} · {levelPrice(quote)} USDT
          </p>
        )}
      </div>
      <div className={s.controls}>
        <div className="tabs" aria-label="Order side" role="group" data-side={side}>
          <button onClick={() => setSide("buy")} aria-pressed={side === "buy"}>
            Buy
          </button>
          <button onClick={() => setSide("sell")} aria-pressed={side === "sell"}>
            Sell
          </button>
        </div>
        <label className={s.amount}>
          <input
            aria-label="Order value in USDT"
            aria-invalid={!valid}
            type="number"
            min="0.01"
            step="any"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />{" "}
          USDT
        </label>
      </div>
      {fill && book ? (
        <div className={s.estimates}>
          <div>
            Avg. price<b>{levelPrice(Number(fill.average.toPrecision(9)))}</b>
          </div>
          <div>
            Size · {book.symbol}
            <b>{number(fill.quantity)}</b>
          </div>
          <div title="Cost relative to the best available quote. 100 basis points = 1%.">
            Slippage<b>{bps(fill.slippageBps)} bps</b>
          </div>
        </div>
      ) : (
        <p className={s.caption}>
          {!valid ? (
            "Enter at least 0.01 USDT."
          ) : !book || available === null ? (
            "Waiting for current quotes."
          ) : (
            <>
              Only {number(available)} USDT visible on the {side === "buy" ? "ask" : "bid"} side. Reduce
              the order{levels < 20 ? " or show more levels" : ""}.
            </>
          )}
        </p>
      )}
    </section>
  );
}

function DepthPanels({ symbol }: { symbol: string }) {
  const [levels, setLevels] = useState(20);
  const { book, status, retry } = useDepth(symbol);
  const stats = book ? liquidity(book, levels) : null;
  const bid = stats ? Math.round(stats.bidShare * 10) / 10 : 0;
  const labels = { live: "Live", connecting: "Connecting", delayed: "Delayed", offline: "Unavailable" };
  return (
    <>
      <section className={"panel " + s.tile} aria-label="Liquidity analysis">
        <div className={s.heading}>
          <div className={s.controls}>
            <h2>Spot liquidity</h2>
            <span className={s.source} data-feed={status}>
              <i />
              {venue(symbol)} · {labels[status]} {book && " · " + clock(book.time) + " UTC"}
            </span>
            {(status === "offline" || status === "delayed") && (
              <button className="link" onClick={retry}>
                <RefreshCw size={13} />
                Retry
              </button>
            )}
          </div>
          <div className="tabs" role="group" aria-label="Order book depth">
            <small>Levels per side</small>
            {[5, 10, 20].map((n) => (
              <button
                key={n}
                aria-label={n + " levels"}
                aria-pressed={levels === n}
                onClick={() => setLevels(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <div className={s.metrics}>
          <div>
            Spread<b>{stats ? number(stats.spread) : "—"}</b>
            <small>{stats ? bps(stats.spreadBps) + " bps" : "Best ask − best bid"}</small>
          </div>
          <div>
            Largest bid<b className="positive">{stats ? levelPrice(stats.bidWall.price) : "—"}</b>
            <small>{stats ? short(stats.bidWall.value) + " USDT" : "By value"}</small>
          </div>
          <div>
            Largest ask<b className="negative">{stats ? levelPrice(stats.askWall.price) : "—"}</b>
            <small>{stats ? short(stats.askWall.value) + " USDT" : "By value"}</small>
          </div>
          <div className={s.split}>
            <span>Visible depth · USDT</span>
            <div>
              <b className="positive">{stats ? short(stats.bidValue) : "—"}</b>
              <b className="negative">{stats ? short(stats.askValue) : "—"}</b>
            </div>
            <div className="balance-bar">
              {stats && (
                <>
                  <span className="buy-part" style={{ width: bid + "%" }} />
                  <span className="sell-part" style={{ width: 100 - bid + "%" }} />
                </>
              )}
            </div>
            <div>
              <small>Bids {stats ? bid.toFixed(1) + "%" : "—"}</small>
              <small>Asks {stats ? (100 - bid).toFixed(1) + "%" : "—"}</small>
            </div>
          </div>
        </div>
      </section>
      <div className={s.main}>
        <Heatmap book={book} levels={levels} />
        <section className={"panel " + s.book} aria-label="Spot order book">
          <div className={s.heading}>
            <h2>Order book</h2>
            <small>Mid · {stats ? levelPrice(Number(stats.mid.toPrecision(12))) : "—"} USDT</small>
          </div>
          {book && (book.bids.length < levels || book.asks.length < levels) && (
            <p className={s.caption}>
              Partial depth · {Math.min(levels, book.bids.length)} bid levels and{" "}
              {Math.min(levels, book.asks.length)} ask levels.
            </p>
          )}
          {book ? (
            <Ladder book={book} levels={levels} />
          ) : (
            <div className={s.missing}>
              {status === "offline" ? "No current bids or asks." : "Waiting for bids and asks…"}
            </div>
          )}
        </section>
      </div>
      <FillEstimate book={book} levels={levels} delayed={status === "delayed"} stats={stats} />
    </>
  );
}
const Depth = memo(DepthPanels);
export default memo(function OrderFlow({
  symbol,
  trades,
  now,
}: {
  symbol: string;
  trades: Trade[];
  now: number;
}) {
  return (
    <>
      <Depth symbol={symbol} />
      <Delta symbol={symbol} trades={trades} now={now} />
      <details className={"panel " + s.note}>
        <summary>How to read order flow</summary>
        <p>
          Resting orders on {venue(symbol)} spot can move or be cancelled. The heatmap groups nearby
          prices, scales color to the largest visible group and traces the midpoint. Times are UTC.
          Binance depth uses receipt time.
        </p>
        <p>
          The estimate starts at the best ask for a buy or best bid for a sell. Slippage measures the
          difference from that quote in basis points (100 bps = 1%). No orders are sent. Cumulative
          volume delta (CVD) tracks a separate sample of executed trades.
        </p>
      </details>
    </>
  );
});
