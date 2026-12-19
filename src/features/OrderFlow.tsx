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
    <div className={s.ladder}>
      {side(bids, true)}
      {side(asks, false)}
    </div>
  );
}
function FillEstimate({ book, levels }: { book: DepthBook | null; levels: number }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("1000");
  const fill = book && estimateFill(book, side, Number(amount), levels);
  return (
    <section className={"panel " + s.sim} aria-label="Estimated market fill">
      <div>
        <h2>Estimated market fill</h2>
        <p className={s.caption}>Visible levels only · Before fees</p>
      </div>
      <div className={s.controls}>
        <div className="tabs" aria-label="Order side" role="group">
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
          {!book
            ? "Waiting for a current book."
            : !(+amount > 0)
              ? "Enter a positive order value."
              : "Insufficient visible depth for this size."}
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
            <h2>Liquidity analysis</h2>
            <span className={s.source} data-feed={status}>
              <i />
              {venue(symbol)} · {labels[status]} {book && " · " + clock(book.time) + " UTC"}
            </span>
            {status === "offline" && (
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
            <small>Mid · {stats ? levelPrice(Number(stats.mid.toPrecision(12))) : "—"}</small>
          </div>
          {book ? (
            <Ladder book={book} levels={levels} />
          ) : (
            <div className={s.missing}>
              {status === "offline" ? "No current bids or asks." : "Waiting for bids and asks…"}
            </div>
          )}
        </section>
      </div>
      <FillEstimate book={book} levels={levels} />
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
          Depth shows resting orders on {venue(symbol)} spot. Orders can move or be cancelled before
          trading. The heatmap groups nearby prices, scales colors to the largest visible bin and traces
          the midpoint. Times are in UTC. Binance depth uses receipt time.
        </p>
        <p>
          The fill estimate walks the selected levels starting at the best offer for a buy or the best bid
          for a sell. Slippage is the difference from that quote in basis points (100 bps = 1%). No orders
          are sent. CVD uses actual trades in its own sample, independent of depth.
        </p>
      </details>
    </>
  );
});
