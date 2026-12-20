"use client";
import { ChartTrend } from "./ChartTrend";
import ChartWorkspace, { type ChartTargets } from "./ChartWorkspace";
import { useEffect, useMemo, useRef, useState } from "react";
import { CandlestickChart, ChartLine, ChevronDown, Maximize2, Minimize2, Star } from "lucide-react";
import type { Account } from "./engine";
import { paperChart, type PaperChart } from "./paperChart";
import s from "./paperLevels.module.css";
import { Coin, Delta } from "./Prices";
import { price } from "@/lib/format";
import { INTERVALS, venue, type Ticker, type Candle } from "@/lib/market";

export default function MarketChart({
  now,
  symbol,
  openSearch,
  interval,
  setIntervalMinutes,
  quote,
  loading,
  candles,
  retry,
  starred,
  toggle,
  paper,
  owner,
  targets,
  archive,
}: {
  now?: number;
  symbol: string;
  openSearch?: () => void;
  interval: number;
  setIntervalMinutes?: (n: number) => void;
  quote?: Ticker;
  loading: boolean;
  candles: Candle[];
  retry: () => void;
  starred?: boolean;
  toggle?: (symbol: string) => void;
  paper?: Account | null;
  owner: string | null;
  targets?: ChartTargets;
  archive?: PaperChart;
}) {
  const selectedId = targets?.selected;
  const orders = useMemo(
    () => (paper ? paperChart(paper, symbol, interval, selectedId) : undefined),
    [paper, symbol, interval, selectedId],
  );
  const draft = targets?.selected === "new" ? targets.options[0] : undefined;
  const tp = draft?.takeProfit,
    sl = draft?.stopLoss;
  const chartOrders = useMemo(() => {
    if (!orders || (!tp && !sl)) return orders;
    const levels = orders.levels.slice();
    if (tp && tp > 0 && Number.isFinite(tp)) levels.push({ price: tp, title: "Draft TP", tone: "buy" });
    if (sl && sl > 0 && Number.isFinite(sl)) levels.push({ price: sl, title: "Draft SL", tone: "sell" });
    return { ...orders, levels };
  }, [orders, tp, sl]);
  const [line, setLine] = useState(false);
  const [full, setFull] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  function exitChart() {
    if (document.fullscreenElement === panel.current && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => setFull(false));
    } else setFull(false);
    expand.current?.focus({ preventScroll: true });
  }
  function toggleChart() {
    if (full) return exitChart();
    setFull(true);
    // Embedded browsers can deny native fullscreen. The expanded layout still fills the viewport.
    if (document.fullscreenEnabled && panel.current?.requestFullscreen)
      void panel.current.requestFullscreen().catch(() => {});
  }
  useEffect(() => {
    if (!full) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]"))
        exitChart();
    };
    const sync = () => {
      if (document.fullscreenElement !== panel.current) setFull(false);
    };
    document.addEventListener("fullscreenchange", sync);
    window.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      window.removeEventListener("keydown", close);
      document.body.style.overflow = old;
    };
  }, [full]);
  return (
    <section
      ref={panel}
      className={"panel chart-panel" + (full ? " expanded" : "")}
      aria-label="Market chart"
    >
      <div className="chart-controls">
        <div className="pair-row">
          {archive ? (
            <div className="pair-picker">
              <Coin symbol={symbol} size={26} />
              <strong>
                {symbol}
                <span>/USDT</span>
              </strong>
              <span className="subtle">Historical · {INTERVALS.get(interval)}</span>
            </div>
          ) : (
            <>
              <button className="pair-picker" aria-label="Chart market" onClick={openSearch}>
                <Coin symbol={symbol} size={28} />
                <strong>
                  {symbol}
                  <span>/USDT</span>
                </strong>
                <ChevronDown size={15} />
              </button>
              <button
                className={"icon-button fav" + (starred ? " starred" : "")}
                aria-label={
                  starred ? "Remove " + symbol + " from watchlist" : "Add " + symbol + " to watchlist"
                }
                aria-pressed={starred}
                onClick={() => toggle?.(symbol)}
              >
                <Star size={16} />
              </button>
            </>
          )}
          {quote && (
            <>
              <strong className="chart-price">{price(quote.price)}</strong>
              <Delta value={quote.change} badge />
            </>
          )}
        </div>
        <div className="chart-actions">
          {!archive && (
            <>
              <small className="exchange-name">{venue(symbol)}</small>
              <div className="intervals">
                {Array.from(INTERVALS).map(([n, text]) => (
                  <button key={n} aria-pressed={n === interval} onClick={() => setIntervalMinutes?.(n)}>
                    {text.toUpperCase().replace("M", "m")}
                  </button>
                ))}
              </div>
              <i className="divider" />
            </>
          )}
          <button
            className="icon-button"
            title={line ? "Candlestick chart" : "Line chart"}
            aria-label={line ? "Candlestick chart" : "Line chart"}
            onClick={() => setLine(!line)}
          >
            {line ? <ChartLine size={18} /> : <CandlestickChart size={18} />}
          </button>
          <button
            aria-label={full ? "Exit full screen" : "Expand chart"}
            title={full ? "Exit full screen" : "Expand chart"}
            className="icon-button"
            ref={expand}
            onClick={toggleChart}
          >
            {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      </div>
      {!archive && now !== undefined && <ChartTrend now={now} candles={candles} interval={interval} />}
      <ChartWorkspace
        key={(owner ?? "guest") + ":" + symbol}
        owner={owner}
        symbol={symbol}
        interval={interval}
        candles={candles}
        line={line}
        orders={archive ?? chartOrders}
        targets={targets}
        loading={loading}
        retry={retry}
      />
      {targets && targets.options.length > 1 && (
        <ul className={s.tickets} aria-label={symbol + " paper order levels"}>
          {targets.options.slice(1).map((ticket) => (
            <li key={ticket.id}>
              <button
                type="button"
                aria-pressed={ticket.id === selectedId}
                onClick={() => targets.select(ticket.id)}
              >
                <b>{ticket.label}</b>
                <span>
                  TP {ticket.takeProfit ? price(ticket.takeProfit) : "—"} · SL{" "}
                  {ticket.stopLoss ? price(ticket.stopLoss) : "—"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!targets && !!orders?.levels.length && (
        <ul
          className="flex gap-5 overflow-x-auto border-t border-(--line) px-1 pt-2 text-[11px] whitespace-nowrap tabular-nums"
          aria-label={symbol + " paper order levels"}
        >
          {orders.levels.map((level) => (
            <li key={level.price}>
              <b
                className={
                  level.tone === "buy"
                    ? "positive"
                    : level.tone === "sell"
                      ? "negative"
                      : "text-(--blue)"
                }
              >
                {level.title}
              </b>{" "}
              {price(level.price)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
