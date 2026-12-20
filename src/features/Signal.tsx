"use client";
import { useEffect, useState, memo } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  RefreshCw,
  Star,
  CircleCheck,
  CircleMinus,
  Minus,
} from "lucide-react";
import Link from "next/link";
import { analyze, timeframeSummary } from "./signals";
import replay from "./signalReplay.json";
import { Coin, Delta, Spark } from "./Prices";
import SignalScan from "./SignalScan";
import s from "./signal.module.css";
import { venue, type Ticker, type Candle } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short, clock } from "@/lib/format";
import type { dominance, openInterest } from "@/lib/signalSources";

const periods = [5, 15, 60] as const;
type Period = (typeof periods)[number];
type Context = {
  symbol: string;
  oi: Awaited<ReturnType<typeof openInterest>>;
  dominance: Awaited<ReturnType<typeof dominance>>;
};
type Snapshot = { btc: number; usdt: number; asOf: number };
type AnalysisData = { context: Context | null; bars: Candle[][]; now: number; samples: Snapshot[] };
const historyKey = "coinframe.dominance.v1";

function saveSnapshot(latest: Snapshot | null): Snapshot[] {
  if (!latest) return [];
  try {
    const old: Snapshot[] = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    const samples = [
      ...old.filter(
        (x) =>
          Number.isFinite(x.btc) &&
          Number.isFinite(x.usdt) &&
          x.asOf < latest.asOf &&
          latest.asOf - x.asOf < 75 * 60000,
      ),
      { asOf: latest.asOf, btc: latest.btc, usdt: latest.usdt },
    ].slice(-100);
    localStorage.setItem(historyKey, JSON.stringify(samples));
    return samples;
  } catch {
    return [latest];
  }
}

// Compare only distinct, near-matching samples. Never use the current snapshot as history.
function dominanceDelta(samples: Snapshot[], minutes: Period) {
  const end = samples.at(-1);
  if (!end) return null;
  const target = end.asOf - minutes * 60000;
  const prior = samples
    .filter((x) => x.asOf !== end.asOf && Math.abs(x.asOf - target) <= 90000)
    .sort((a, b) => Math.abs(a.asOf - target) - Math.abs(b.asOf - target))[0];
  return prior ? { btc: end.btc - prior.btc, usdt: end.usdt - prior.usdt } : null;
}
async function get<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      cache: "no-store",
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function useSignal(symbol: string) {
  const [state, setState] = useState<AnalysisData>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (document.hidden) {
        timer = setTimeout(load, 10000);
        return;
      }
      setBusy(true);
      const started = Date.now();
      const [context, ...history] = await Promise.all([
        get<Context>("/api/signals?symbol=" + symbol, signal),
        ...periods.map((n) =>
          get<{ symbol: string; interval: number; candles: Candle[] }>(
            "/api/markets?kind=candles&limit=120&symbol=" + symbol + "&interval=" + n,
            signal,
          ),
        ),
      ]);
      if (signal.aborted) return;
      const now = Date.now();
      if (Math.floor(now / 300000) !== Math.floor(started / 300000)) {
        timer = setTimeout(load, 3000);
        return;
      }
      const matched = context?.symbol === symbol ? context : null;
      const samples = saveSnapshot(matched?.dominance ?? null);
      const bars = history.map((entry, index) =>
        entry?.symbol === symbol && entry.interval === periods[index] && Array.isArray(entry.candles)
          ? entry.candles
          : [],
      );
      setState({ context: matched, bars, now, samples });
      setBusy(false);
      timer = setTimeout(load, Math.min(30000, 300000 - (now % 300000) + 4000));
    }
    function resume() {
      if (!document.hidden) {
        clearTimeout(timer);
        setRefresh((n) => n + 1);
      }
    }
    document.addEventListener("visibilitychange", resume);
    timer = setTimeout(load, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [symbol, refresh]);
  return { state, busy, refresh: () => setRefresh((n) => n + 1) };
}

function signed(n: number) {
  return (n > 0 ? "+" : "") + n.toFixed(3) + " pp";
}
function periodName(minutes: Period) {
  return minutes === 60 ? "1h" : minutes + "m";
}

function readPeriod(state: AnalysisData | undefined, period: Period, index: number) {
  if (!state) return null;
  const end = Math.floor(state.now / (period * 60000)) * period * 60000;
  const oi = state.context?.oi;
  const change = oi?.closedAt[period] === end ? oi.change[period] : null;
  const bars = state.bars[index];
  const result = analyze(bars, period, change, state.now);
  const closes = result.closedAt
    ? bars
        .filter((c) => c.time * 1000 < end)
        .slice(-36)
        .map((c) => c.close)
    : [];
  return { ...result, change, closes };
}

type IntervalProps = { minutes: Period; onInterval: (n: Period) => void };
const Conditions = memo(function Conditions({
  symbol,
  view,
  minutes,
  onInterval,
}: IntervalProps & {
  symbol: string;
  view: (n: number) => void;
}) {
  const { state: sample, busy, refresh } = useSignal(symbol);
  const [boundary, setBoundary] = useState(0);
  useEffect(() => {
    const check = () => setBoundary(Math.floor(Date.now() / 300000) * 300000);
    const timer = setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const state = sample && sample.now >= boundary ? sample : undefined;
  const oi = state?.context?.oi;
  const share = state?.context?.dominance;
  const delta = dominanceDelta(state?.samples ?? [], minutes);
  const rows = periods.map((p, i) => readPeriod(state, p, i));
  const current = rows[periods.indexOf(minutes)];
  const closed = current?.closedAt;
  const verdict = timeframeSummary(rows, periods.indexOf(minutes));
  const last = current?.closes.at(-1);
  const low = current?.rangeLow,
    high = current?.rangeHigh;
  const rangePosition =
    last && low && high && low < high
      ? Math.max(0, Math.min(100, ((last - low) / (high - low)) * 100))
      : null;
  const label = periodName(minutes);
  const values = [
    current?.priceChange != null ? <Delta key="move" value={current.priceChange} /> : "—",
    current?.rsi?.toFixed(1) ?? "—",
    current?.volumeRatio != null ? current.volumeRatio.toFixed(2) + "×" : "—",
    current?.change != null ? <Delta key="oi" value={current.change} /> : "—",
    current?.adx?.toFixed(1) ?? "—",
    current?.rangeEvent ?? current?.rangeStatus ?? "—",
  ];
  const checks = current?.checks ?? [];
  const core = checks.slice(0, 4).filter((c) => c.passed).length;
  const trend = current?.direction;
  const level = trend === "Up" ? current?.rangeHigh : trend === "Down" ? current?.rangeLow : null;
  const labelLevel = current?.rangeEvent
    ? "Closed back inside"
    : level
      ? (trend === "Up" ? "Above " : "Below ") + price(level)
      : "Prior 20 candles";
  const missing = state ? "Unavailable" : "Loading…";
  return (
    <>
      <div className={s.verdict} data-side={verdict.side} aria-label="Multi-timeframe analysis">
        <div>
          <span className={s.reviewTitle}>{label} momentum</span>
          <strong>{verdict.title}</strong>
          <span className={s.explain}>{verdict.detail}</span>
        </div>
        <div className={s.range}>
          <span className={s.reviewTitle}>Prior 20 candles</span>
          {rangePosition !== null && last && high && low ? (
            <>
              <div
                className={s.rangeScale}
                aria-label={
                  "Low " + price(low) + ", high " + price(high) + ", latest close " + price(last)
                }
              >
                <span>{price(low)}</span>
                <span className={s.rangeLine}>
                  <i style={{ left: rangePosition + "%" }} />
                </span>
                <span>{price(high)}</span>
              </div>
              <span className={s.explain}>
                {current?.rangeEvent ?? current?.rangeStatus} · Closed at {price(last)}
              </span>
            </>
          ) : (
            <strong>Range unavailable</strong>
          )}
        </div>
        <div>
          <span className={s.reviewTitle}>Distance from EMA 9</span>
          <strong>{current?.distance != null ? current.distance.toFixed(2) + " ATR" : "—"}</strong>
          <span className={s.explain}>
            {current?.atr ? "Avg. true range " + price(current.atr) : "Waiting for volatility data"}
          </span>
        </div>
      </div>
      <div className={s.body}>
        <section className={s.periods} aria-label="Timeframe analysis">
          <div className={s.heading}>
            <h2>Timeframes</h2>
            <span className={s.summary}>{state ? verdict.covered + " of 3 with OI" : "Checking…"}</span>
          </div>
          <div className={s.rows} role="group" aria-label="Analysis timeframe">
            {periods.map((p, i) => {
              const row = rows[i];
              const side =
                row?.state === "Long bias" ? "up" : row?.state === "Short bias" ? "down" : "wait";
              const Icon = side === "up" ? ArrowUpRight : side === "down" ? ArrowDownRight : Minus;
              return (
                <button
                  type="button"
                  aria-pressed={p === minutes}
                  key={p}
                  onClick={() => onInterval(p)}
                  className={s.period}
                >
                  <b>{periodName(p)}</b>
                  <span className={s.spark} title="Last 36 closed candles, colored by the latest change">
                    {row?.closes.length ? (
                      <Spark data={row.closes} down={(row.priceChange ?? 0) < 0} />
                    ) : (
                      <span />
                    )}
                  </span>
                  <span className={s.direction}>
                    {row?.priceTrend && <span data-trend={row.priceTrend}>{row.priceTrend}</span>}
                    {row?.priceChange != null ? <Delta value={row.priceChange} /> : <span>—</span>}
                  </span>
                  <span
                    className={s.badge}
                    data-side={side}
                    title={
                      row?.change === null && row.closedAt
                        ? "Missing open interest at the close"
                        : row?.reason
                    }
                  >
                    <Icon size={14} aria-hidden />
                    {!row
                      ? "Loading"
                      : !row.closedAt
                        ? "No data"
                        : row.change == null
                          ? "OI missing"
                          : row.state}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
        <section className={s.detail} aria-label={symbol + " " + label + " conditions"}>
          <div className={s.heading}>
            <h2>{label} checks</h2>
            {closed && (
              <span className={s.counter} title="Core rules passed and extra breakout rules passed">
                {core}/4 core · {checks.slice(4).filter((c) => c.passed).length}/2 breakout
              </span>
            )}
            <div className={s.actions}>
              <small>
                {closed ? "Closed " + clock(closed).slice(0, 5) + " UTC" : "Closed candles only"}
              </small>
              <button
                className="icon-button"
                title="Refresh analysis"
                aria-label="Refresh analysis"
                disabled={busy}
                onClick={refresh}
              >
                <RefreshCw size={14} />
              </button>
              <button
                className={s.chart}
                onClick={() => view(minutes)}
                aria-label={"View " + label + " chart"}
              >
                <ChartNoAxesCombined size={15} />
                Chart
              </button>
            </div>
          </div>
          {closed ? (
            <>
              <dl className={s.checks}>
                {checks.map((check, i) => {
                  const Icon = check.passed
                    ? CircleCheck
                    : check.passed === null
                      ? CircleHelp
                      : CircleMinus;
                  return (
                    <div key={check.name}>
                      <dt>
                        <Icon
                          size={14}
                          className={check.passed ? "positive" : s.muted}
                          aria-label={
                            check.passed ? "Met" : check.passed === null ? "Missing" : "Not met"
                          }
                        />
                        {check.name}
                      </dt>
                      <dd>
                        {values[i]}
                        <small>{i === 5 ? labelLevel : check.target}</small>
                      </dd>
                    </div>
                  );
                })}
              </dl>
              <p className={s.reason}>
                <span>{current.strong ? current.rangeStatus : current.state}</span>
                {current.change === null
                  ? "Open interest is missing for this close."
                  : current.state === "Wait"
                    ? "Unmet checks include " +
                      checks
                        .slice(0, 4)
                        .filter((c) => !c.passed)
                        .map((c) => c.name.toLowerCase())
                        .join(", ") +
                      "."
                    : current.reason}
              </p>
            </>
          ) : (
            <div className={s.fallback}>
              {state
                ? (current?.reason ?? "Price data unavailable.")
                : "Checking completed candles and open interest…"}
            </div>
          )}
        </section>
      </div>
      <div className={s.context}>
        <div>
          Open interest{" "}
          {oi ? (
            <a
              href={oi.sourceUrl}
              target="_blank"
              rel="noreferrer"
              title={"Gate · " + oi.contract + " · " + clock(oi.asOf) + " UTC"}
            >
              {oi.valueUsd ? "$" + short(oi.valueUsd) : short(oi.value) + " contracts"}
              <ArrowUpRight size={12} />
            </a>
          ) : (
            <b>{missing}</b>
          )}
        </div>
        {(["btc", "usdt"] as const).map((asset) => (
          <div key={asset}>
            {asset.toUpperCase()} dominance
            {share ? (
              <a
                href={share.sourceUrl}
                target="_blank"
                rel="noreferrer"
                title={"CoinLore · " + clock(asset === "btc" ? share.btcAsOf : share.usdtAsOf) + " UTC"}
              >
                {share[asset].toFixed(2)}%<ArrowUpRight size={12} />
              </a>
            ) : (
              <b>{missing}</b>
            )}
            {delta && <small>{signed(delta[asset])}</small>}
          </div>
        ))}
        <details className={s.guide}>
          <summary>
            <CircleHelp size={14} />
            How it works
            <ChevronDown size={13} />
          </summary>
          <div>
            <p>
              <b>Price direction.</b> A bullish close sits above EMA 9, which sits above EMA 21. The
              reverse is bearish. Otherwise the trend is sideways. The percentage is the last candle’s
              change. A direction alone can still show Wait.
            </p>
            <p>
              <b>Four core checks.</b> Long requires a rising close above EMA 9, EMA 9 above EMA 21 and
              RSI of at least 55. Short requires a falling close below EMA 9, EMA 9 below EMA 21 and RSI
              of 45 or less. Both require at least 1.2× the previous 20 candles’ average volume and
              rising Gate open interest at the exact close. Missing data cannot trigger a signal.
            </p>
            <p>
              <b>Two breakout checks.</b> The close must also beat the previous 20 highs or lows in the
              same direction, with ADX above 25 and the directional indicators aligned. ADX measures
              trend strength. A failed break crosses just one edge and closes back inside the range,
              finishing in the outer third of the candle with a matching body and at least 1.2× volume.
              This spot pattern can appear without open interest.
            </p>
            <p>
              <b>Alignment.</b> At least two timeframes including the selected one must agree on
              momentum. An opposing price trend blocks alignment. ATR here is the mean true range of the
              prior 14 candles. EMA distance shows how far the close is from the 9-period average in
              those units.
            </p>
            <p>
              CoinLore dominance provides context only. Changes in percentage points appear once enough
              samples accumulate.
            </p>
            <p>
              <b>
                {symbol} · {label} · {venue(symbol)} spot.
              </b>{" "}
              EMA 9 {current?.emaFast != null ? price(current.emaFast) : "—"} · EMA 21{" "}
              {current?.emaSlow != null ? price(current.emaSlow) : "—"} · Previous range{" "}
              {current?.rangeLow != null && current.rangeHigh != null
                ? price(current.rangeLow) + " – " + price(current.rangeHigh)
                : "—"}
              .
            </p>
          </div>
        </details>
      </div>
    </>
  );
});

const asDate = (raw: string) =>
  new Date(raw + "T00:00:00Z").toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const rate = (hits: number, count: number) => (count ? ((100 * hits) / count).toFixed(2) + "%" : "—");
function Evidence({ minutes }: { minutes: Period }) {
  const [period, choose] = useState<"earlier" | "later">("later");
  const group = replay.rows.find((r) => r.minutes === minutes);
  if (!group) return null;
  const rows = group[period];
  const endEarlier = new Date(Date.parse(replay.split) - 86400000).toISOString().slice(0, 10);
  const negative = rows.every((r) => r.meanBps !== null && r.meanBps < 0);
  return (
    <details className={s.replay}>
      <summary>
        <span>Historical check · {periodName(minutes)}</span>
        <span>
          {negative
            ? "All four spot rules averaged a loss after costs."
            : "Compare outcomes after costs."}
        </span>
        <ChevronDown size={15} />
      </summary>
      <div>
        <div className={s.windows} role="group" aria-label="Replay period">
          <button aria-pressed={period === "earlier"} onClick={() => choose("earlier")}>
            {asDate(replay.start)} – {asDate(endEarlier)}
          </button>
          <button aria-pressed={period === "later"} onClick={() => choose("later")}>
            {asDate(replay.split)} – {asDate(replay.end)}
          </button>
        </div>
        <table aria-label={periodName(minutes) + " spot replay"}>
          <thead>
            <tr>
              <th>Rule</th>
              <th>Trades</th>
              <th>Direction right</th>
              <th>Profitable</th>
              <th>Avg. net</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.rule}>
                <th scope="row">{r.rule}</th>
                <td>{r.count.toLocaleString("en-US")}</td>
                <td>{rate(r.hits, r.count)}</td>
                <td>{rate(r.netHits, r.count)}</td>
                <td className={r.meanBps < 0 ? "negative" : r.meanBps > 0 ? "positive" : ""}>
                  {r.meanBps == null ? "—" : (r.meanBps / 100).toFixed(3) + "%"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Across {replay.markets} archived spot markets, entries use the next open and exits use the
          close {replay.hold} candles later. Profitable trades and average net returns include a{" "}
          {(replay.cost / 100).toFixed(2)}% round-trip cost. Direction counts price moves before costs.
        </p>
        <p>
          Each rule skips overlapping trades on the same coin. Within 1 ATR filters momentum by EMA
          distance. Failed breaks use the return inside the range. Historical open interest, funding and
          slippage are unavailable. These figures cover spot patterns only.
        </p>
      </div>
    </details>
  );
}

export default function Signal({
  onTest,
  minutes,
  onInterval,
  watchlist,
  symbol,
  quote,
  openSearch,
  view,
  toggle,
  starred,
  onChoose,
}: IntervalProps & {
  onTest: () => void;
  watchlist: string[];
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  view: (n: number) => void;
  toggle: (s: string) => void;
  starred: boolean;
  onChoose: (symbol: string) => void;
}) {
  return (
    <>
      <div className={"panel " + s.inspector}>
        <MarketHeader {...{ symbol, quote, openSearch, toggle, starred, onTest }} page="signal" />
        <Conditions key={symbol} {...{ symbol, view, minutes, onInterval }} />
        <Evidence minutes={minutes} />
      </div>
      <SignalScan {...{ symbol, onChoose, minutes, onInterval, watchlist }} />
    </>
  );
}

export function MarketHeader({
  onTest,
  symbol,
  quote,
  openSearch,
  toggle,
  starred,
  page,
}: {
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  toggle: (s: string) => void;
  starred: boolean;
  onTest?: () => void;
  page: "derivatives" | "order-flow" | "signal";
}) {
  return (
    <section className={page === "signal" ? "signal-asset" : "panel signal-asset"}>
      <div className="signal-name">
        <button
          className="pair-picker"
          aria-label={page === "signal" ? "Choose signal coin" : "Choose market"}
          onClick={openSearch}
        >
          <Coin symbol={symbol} size={34} />
          <span>
            <strong>{symbol}/USDT</strong>
            <small>
              {coinNames[symbol]} · {venue(symbol)} spot
            </small>
          </span>
          <ChevronDown size={17} />
        </button>
        <button
          className={"fav icon-button" + (starred ? " starred" : "")}
          aria-label={"Watch " + symbol}
          aria-pressed={starred}
          onClick={() => toggle(symbol)}
        >
          <Star size={17} />
        </button>
      </div>
      <div className="signal-stats">
        <div>
          <small>Spot price</small>
          <b>{quote ? price(quote.price) : "—"}</b>
        </div>
        <div>
          <small>24h change</small>
          {quote ? <Delta value={quote.change} /> : "—"}
        </div>
        <div>
          <small>24h high</small>
          <b>{quote ? price(quote.high) : "—"}</b>
        </div>
        <div>
          <small>24h low</small>
          <b>{quote ? price(quote.low) : "—"}</b>
        </div>
        <div>
          <small>Volume · USDT</small>
          <b>{quote ? short(quote.volume) : "—"}</b>
        </div>
      </div>
      <Link
        className="control"
        onNavigate={onTest}
        href={
          page === "signal" ? "/strategy-tester" : page === "order-flow" ? "/derivatives" : "/order-flow"
        }
      >
        {page === "signal" ? "Test strategy" : page === "order-flow" ? "Derivatives" : "Order flow"}
      </Link>
    </section>
  );
}
