"use client";
import { ChartTrend } from "./ChartTrend";
import ChartWorkspace, { type ChartTargets } from "./ChartWorkspace";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { CandlestickChart, ChartLine, ChevronDown, Maximize2, Minimize2, Star } from "lucide-react";
import type { Account } from "./engine";
import { paperChart, type PaperChart } from "./paperChart";
import s from "./paperLevels.module.css";
import styles from "./marketChart.module.css";
import { Coin, Delta } from "./Prices";
import { price } from "@/lib/format";
import { INTERVALS, venue, type Ticker, type Candle, type SpotSource } from "@/lib/market";

import type { CurrentPrice } from "@/lib/currentPrice";

import LiveSpotPrice from "./LiveSpotPrice";
import { LoadingPulse } from "./Loading";

function MarketChart({
  now,
  symbol,
  source = venue(symbol),
  openSearch,
  interval,
  setIntervalMinutes,
  quote,
  priceFeed,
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
  source?: SpotSource;
  openSearch?: () => void;
  interval: number;
  setIntervalMinutes?: (n: number) => void;
  quote?: Ticker;
  priceFeed?: CurrentPrice;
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
  const hasQuote =
    quote?.symbol === symbol &&
    Number.isFinite(quote.price) &&
    quote.price > 0 &&
    Number.isFinite(quote.change);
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
      <div className={"chart-controls " + styles.controls}>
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
              <button
                type="button"
                className="pair-picker"
                aria-label={"Chart market, " + symbol + "/USDT"}
                aria-haspopup="dialog"
                title="Search markets"
                disabled={!openSearch}
                onClick={openSearch}
              >
                <Coin symbol={symbol} size={28} />
                <strong>
                  {symbol}
                  <span>/USDT</span>
                </strong>
                <ChevronDown size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!toggle}
                className={"icon-button fav" + (starred ? " starred" : "")}
                aria-label={
                  starred ? "Remove " + symbol + " from watchlist" : "Add " + symbol + " to watchlist"
                }
                aria-pressed={starred}
                onClick={() => toggle?.(symbol)}
              >
                <Star size={16} aria-hidden="true" />
              </button>
            </>
          )}
          {(hasQuote || !archive) && (
            <div className={styles.quote}>
              <LiveSpotPrice
                symbol={symbol}
                source={source}
                now={now}
                chart
                quote={hasQuote ? quote : undefined}
                feed={archive ? undefined : priceFeed}
                fallback={
                  loading ? (
                    <LoadingPulse label="Loading price" />
                  ) : (
                    <span className="subtle">No recent quote</span>
                  )
                }
              />
              {hasQuote && (
                <span className={styles.change}>
                  24h<span className="sr-only"> change </span>
                  <Delta value={quote.change} badge />
                </span>
              )}
            </div>
          )}
        </div>
        <div className="chart-actions">
          {!archive && (
            <>
              <small className="exchange-name">
                {source}
                {quote && now && now - quote.asOf > 15000
                  ? " · " + Math.floor((now - quote.asOf) / 1000) + "s ago"
                  : quote?.snapshotOnly ? " · Snapshot" : ""}
              </small>
              <div className="intervals" role="group" aria-label="Chart interval">
                {Array.from(INTERVALS).map(([n, text]) => (
                  <button
                    type="button"
                    key={n}
                    disabled={!setIntervalMinutes}
                    aria-pressed={n === interval}
                    onClick={() => setIntervalMinutes?.(n)}
                  >
                    {text.toUpperCase().replace("M", "m")}
                  </button>
                ))}
              </div>
              <i className="divider" />
            </>
          )}
          <button
            className="icon-button"
            type="button"
            title={line ? "Switch to candlestick chart" : "Switch to line chart"}
            aria-label={line ? "Candlestick chart" : "Line chart"}
            onClick={() => setLine(!line)}
          >
            {line ? (
              <CandlestickChart size={18} aria-hidden="true" />
            ) : (
              <ChartLine size={18} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            aria-label={full ? "Exit full screen" : "Expand chart"}
            title={full ? "Exit full screen" : "Expand chart"}
            className="icon-button"
            ref={expand}
            onClick={toggleChart}
          >
            {full ? (
              <Minimize2 size={17} aria-hidden="true" />
            ) : (
              <Maximize2 size={17} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {!archive && now !== undefined && (
        <ChartTrend now={now} candles={candles} interval={interval} loading={loading} />
      )}
      <ChartWorkspace
        key={(owner ?? "guest") + ":" + symbol + ":" + source}
        alternateSource={source !== venue(symbol) ? source : undefined}
        owner={owner}
        feed={archive ? undefined : priceFeed}
        now={now}
        asOf={quote?.asOf}
        source={source}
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

export default memo(MarketChart);
