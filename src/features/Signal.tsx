"use client";
import { useEffect, useState, memo } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  RefreshCw,
  CircleCheck,
  CircleMinus,
  Minus,
} from "lucide-react";
import { analyze, timeframeSummary } from "./signals";
import replay from "./signalReplay.json";
import { outcomeKey, readOutcomes, summarizeOutcomes, trackOutcomes } from "./signalOutcomes";
import { Delta, Spark } from "./Prices";
import SignalScan from "./SignalScan";
import s from "./signal.module.css";
import { venue, type Ticker } from "@/lib/market";
import { MarketHeader } from "./MarketHeader";
import { chartCache } from "@/lib/chartCache";
import type { CurrentPrice } from "@/lib/currentPrice";
import { price, short, clock } from "@/lib/format";
import { periods, signalBoundary, signalFeed, type Period, type SignalProgress } from "./signalFeed";

const loadSignal = signalFeed(chartCache.get);
type Snapshot = { btc: number; usdt: number; asOf: number };
type AnalysisData = SignalProgress & { samples: Snapshot[] };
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
function useSignal(symbol: string) {
  const [state, setState] = useState<AnalysisData>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let active: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    let force = refresh > 0;
    let failed = 0;
    async function load() {
      if (disposed || document.hidden || navigator.onLine === false || active) return;
      clearTimeout(timer);
      const request = new AbortController();
      active = request;
      setBusy(true);
      const started = Date.now();
      const reload = force;
      force = false;
      let samples: Snapshot[] | undefined;
      let coreReady = false;
      let incomplete = true;
      await loadSignal(
        symbol,
        venue(symbol),
        request.signal,
        (part) => {
          const ready = part.waiting.length === 0 && !part.loadingOI;
          if (ready) incomplete = periods.some((period, i) => {
            const span = period * 60000;
            return !part.bars[i].length ||
              part.context.oi?.closedAt?.[period] !== part.now - (part.now % span);
          });
          if (!part.loadingDominance) samples ??= saveSnapshot(part.context.dominance);
          const next = { ...part, samples: samples ?? [] };
          // Retain a complete earlier reading during same-window refreshes.
          // Never carry confirmation across a UTC boundary or a coin change.
          setState((previous) => {
            if (
              previous?.context.symbol !== symbol ||
              signalBoundary(previous.now) !== signalBoundary(next.now)
            )
              return next;
            if (!ready && previous.waiting.length === 0 && !previous.loadingOI) return previous;
            if (
              next.loadingDominance &&
              previous.context.dominance &&
              next.now - previous.context.dominance.asOf < 900000
            )
              return {
                ...next,
                context: { ...next.context, dominance: previous.context.dominance },
                samples: previous.samples,
              };
            return next;
          });
          if (ready && !coreReady) {
            coreReady = true;
            setBusy(false);
          }
        },
        reload,
      );
      if (disposed || active !== request) return;
      active = undefined;
      const now = Date.now();
      if (signalBoundary(now) !== signalBoundary(started)) {
        timer = setTimeout(load, 200);
        return;
      }
      setBusy(false);
      // A just-closed candle or contract can take a few seconds to publish.
      // Reuse the verified windows while retrying only the missing inputs.
      if (!incomplete) failed = 0;
      const delay = incomplete ? Math.min(30000, 5500 * 2 ** Math.min(3, failed++)) : 30000;
      timer = setTimeout(load, Math.min(delay, 300000 - (now % 300000) + 800));
    }
    function pause() {
      clearTimeout(timer);
      active?.abort();
      active = undefined;
    }
    function resume() {
      if (document.hidden || navigator.onLine === false) {
        pause();
        setBusy(false);
        if (navigator.onLine === false) setState(undefined);
      } else void load();
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    queueMicrotask(() => {
      if (!disposed) resume();
    });
    return () => {
      disposed = true;
      pause();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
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
  if (!state || state.waiting.includes(period)) return null;
  const end = Math.floor(state.now / (period * 60000)) * period * 60000;
  const oi = state.context?.oi;
  const raw = oi?.closedAt?.[period] === end ? oi.change?.[period] : null;
  const change = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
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
  const state = sample?.context.symbol === symbol && sample.now >= boundary ? sample : undefined;
  const spotSource = state?.spotSource ?? venue(symbol);
  const alternate = spotSource !== venue(symbol);
  const oi = state?.context?.oi;
  const share = state?.context?.dominance;
  const delta = dominanceDelta(state?.samples ?? [], minutes);
  const rows = periods.map((p, i) => readPeriod(state, p, i));
  const current = rows[periods.indexOf(minutes)];
  const closed = current?.closedAt;
  const verdict = timeframeSummary(rows, periods.indexOf(minutes));
  const pending = !!state?.waiting.length || !!state?.loadingOI || (!state && busy);
  const pattern =
    pending || !closed || current?.alertConflict
      ? null
      : verdict.side !== "wait"
        ? "Timeframe alignment"
        : current?.extended
          ? "Pullback risk"
          : current?.deepSweep
            ? "Deep sweep"
            : current?.rangeEvent
              ? "Failed break"
              : null;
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
  const missing = !state && busy ? "Loading…" : "Unavailable";
  return (
    <>
      <div
        className={s.verdict + (busy ? " fetch-progress" : "")}
        aria-busy={busy}
        data-side={current?.extended && !current.alertConflict ? "risk" : verdict.side}
        aria-label="Multi-timeframe analysis"
      >
        <div>
          <span className={s.reviewTitle}>{label} momentum · {spotSource} candles{alternate ? " · Backup" : ""}</span>
          <strong>{pending ? "Checking timeframes" : verdict.title}</strong>
          <span className={s.explain}>
            {pending
              ? state?.loadingOI && !state.waiting.length
                ? "Checking open interest at the candle close."
                : "Loading closed candles for 5m, 15m and 1h."
              : verdict.detail}
          </span>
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
            <strong>{pending ? "Checking range…" : "Range unavailable"}</strong>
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
      {current?.rangeEvent && !current.alertConflict && (
        <div className={s.sweep}>
          <b>{current.deepSweep ? "Deep sweep" : "Failed break"}</b>
          <span>
            {current.rangeEvent === "Low reclaimed"
              ? "Price dipped below the previous low and closed back above it."
              : "Price went above the previous high and closed back below it."}{" "}
            Spot observation only.
          </span>
        </div>
      )}
      <div className={s.body}>
        <section className={s.periods} aria-label="Timeframe analysis">
          <div className={s.heading}>
            <h2>Timeframes</h2>
            <span className={s.summary}>
              {pending ? "Checking…" : verdict.covered + " of 3 with OI"}
            </span>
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
                    data-side={row?.extended && !row.alertConflict ? "risk" : side}
                    title={
                      row?.change === null && row.closedAt
                        ? state?.loadingOI
                          ? "Checking open interest"
                          : "Missing open interest at the close"
                        : row?.reason
                    }
                  >
                    <Icon size={14} aria-hidden />
                    {!row
                      ? busy
                        ? "Loading"
                        : "No data"
                      : !row.closedAt
                        ? "No data"
                        : row.alertConflict
                          ? "Conflict"
                          : row.extended
                            ? "Stretched"
                            : row.change == null
                              ? state?.loadingOI
                                ? "Checking OI"
                                : "OI missing"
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
                {current.alertConflict
                  ? current.reason
                  : current.extended
                    ? "The volume and distance warning overrides the momentum checks."
                    : current.rangeConflict
                      ? current.reason
                      : current.change === null
                        ? state?.loadingOI
                          ? "Checking open interest for this close."
                          : "Open interest is missing for this close."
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
              {state && !pending && !state.bars[periods.indexOf(minutes)].length
                ? "Waiting for verified " + label + " candles. Retrying automatically."
                : current
                ? current.reason
                : pending
                  ? "Checking completed candles and open interest…"
                  : "Data unavailable. Check your connection."}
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
              title={oi.source + " · " + oi.contract + " · " + clock(oi.asOf) + " UTC"}
            >
              {oi.source} {oi.valueUsd ? "$" + short(oi.valueUsd) : short(oi.value) + " " + oi.unit}
              <ArrowUpRight size={12} />
            </a>
          ) : (
            <b>{state?.loadingOI ? "Loading…" : missing}</b>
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
              <b>{state?.loadingDominance ? "Loading…" : missing}</b>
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
              rising open interest at the exact close. We use one exchange across all three timeframes. A
              missing reading cannot confirm momentum.
            </p>
            <p>
              <b>Two breakout checks.</b> The close must also beat the previous 20 highs or lows in the
              same direction, with ADX above 25 and the directional indicators aligned. ADX measures
              trend strength. A failed break crosses just one edge and closes back inside the range,
              finishing in the outer third of the candle with a matching body and at least 1.2× volume.
              This spot pattern can appear without open interest.
            </p>
            <p>
              <b>Pullback risk.</b> When momentum closes at least 2 ATR from EMA 9 with at least twice
              normal volume, we flag the risk of a move back toward the average. A deep sweep is a failed
              break beyond the range by more than 0.25 ATR on at least 2× volume. Neither pattern
              confirms a reversal.
            </p>
            <p>
              <b>Alignment.</b> All three timeframes need open interest data. At least two, including the
              selected one, must show rising open interest and agree on momentum. Stretched moves,
              opposing price trends and contrary failed breaks block alignment. ATR here is the mean true
              range of the prior 14 candles. EMA distance shows how far the close is from the 9-period
              average in those units.
            </p>
            <p>
              We compare open contract counts or base units at fixed UTC closes. The Derivatives page can
              show changes in dollar value over a rolling window. CoinLore dominance provides context
              only. Changes in percentage points appear once enough samples accumulate.
            </p>
            <p>
              <b>
                {symbol} · {label} · {spotSource} spot.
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
      <Evidence
        minutes={minutes}
        pattern={pattern}
        symbol={symbol}
        state={pending || alternate ? undefined : state}
        side={pending ? "wait" : verdict.side}
      />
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
type EvidenceProps = {
  minutes: Period;
  pattern: string | null;
  symbol: string;
  state?: AnalysisData;
  side: "up" | "down" | "wait";
};

function Evidence({ minutes, pattern, symbol, state, side }: EvidenceProps) {
  const [record, setRecord] = useState<string | null>();
  useEffect(() => {
    function update() {
      try {
        const prior = localStorage.getItem(outcomeKey);
        if (!state || document.hidden) {
          setRecord(prior);
          return;
        }
        const now = Date.now();
        if (Math.floor(now / 300000) !== Math.floor(state.now / 300000)) return;
        const previous = readOutcomes(prior);
        // Revisit pending observations for this coin on all three timeframes.
        // Only the timeframe the user actually saw can add an observation.
        const next = periods.reduce((samples, n, index) => {
          const span = n * 60000;
          return trackOutcomes(samples, {
            symbol,
            minutes: n,
            closedAt: Math.floor(state.now / span) * span,
            side: n === minutes ? side : "wait",
            bars: state.bars[index],
            now,
          });
        }, previous);
        const raw = next === previous ? prior : JSON.stringify(next);
        if (raw !== null && raw !== prior) {
          localStorage.setItem(outcomeKey, raw);
          window.dispatchEvent(new Event("coinframe:outcomes"));
        }
        setRecord(raw);
      } catch {
        setRecord(undefined);
      }
    }
    const timer = window.setTimeout(update, 0);
    function sync(e: StorageEvent) {
      if (e.key === outcomeKey || e.key === null) setRecord(e.newValue);
    }
    window.addEventListener("storage", sync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", sync);
    };
  }, [state, symbol, minutes, side]);

  const observed = summarizeOutcomes(readOutcomes(record ?? null), minutes);
  const [period, choose] = useState<"earlier" | "later">("later");
  const group = replay.rows.find((r) => r.minutes === minutes);
  if (!group) return null;
  const rows = group[period];
  const endEarlier = new Date(Date.parse(replay.split) - 86400000).toISOString().slice(0, 10);
  const focus = rows.find((row) => row.rule === pattern);
  if (!focus) return null;
  const windowLabel =
    period === "earlier"
      ? asDate(replay.start) + " – " + asDate(endEarlier)
      : asDate(replay.split) + " – " + asDate(replay.end);
  const header = periodName(minutes) + " spot replay";
  return (
    <details className={s.replay}>
      <summary>
        <span className={s.scope}>
          <b>
            {header} · {focus.rule}
          </b>
          <small>
            {windowLabel} · {replay.markets} markets · {focus.count.toLocaleString("en-US")} cases
          </small>
        </span>
        <span className={s.stat}>
          <small>Direction right</small>
          <b>{rate(focus.hits, focus.count)}</b>
        </span>
        <span className={s.stat}>
          <small>Profitable after fees</small>
          <b>{rate(focus.netHits, focus.count)}</b>
        </span>
        <span className={s.stat}>
          <small>Avg. after costs</small>
          <b className={focus.meanBps < 0 ? "negative" : focus.meanBps > 0 ? "positive" : ""}>
            {focus.meanBps == null ? "—" : (focus.meanBps / 100).toFixed(3) + "%"}
          </b>
        </span>
        <span className={s.compare}>
          Compare rules <ChevronDown size={15} />
        </span>
      </summary>
      <div>
        <section className={s.observed} aria-label="Observed signals">
          <b>Signals seen on this browser · {periodName(minutes)}</b>
          {record === undefined ? (
            <p>Browser storage unavailable.</p>
          ) : (
            <p>
              {observed.count} completed · {observed.pending} pending · {observed.expired} expired
              {observed.count > 0 &&
                " · " +
                  rate(observed.hits, observed.count) +
                  " direction right · " +
                  rate(observed.netHits, observed.count) +
                  " profitable after a 0.10% cost"}
            </p>
          )}
          <p>
            This tracks aligned signals you view across coins, including open interest. It skips the
            candle in progress, then measures three full candles. Revisit this market to score pending signals before they expire after 120 candles. Up to 300 observations stay in this browser.
          </p>
        </section>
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
              <tr key={r.rule} data-focus={r.rule === focus.rule}>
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
          Across {replay.markets} archived spot markets, we skip the open candle, enter at the following
          open and exit at the close {replay.hold} candles later. Profitable trades and average net
          returns include a {(replay.cost / 100).toFixed(2)}% round-trip cost. Direction counts price
          moves before costs.
        </p>
        <p>
          Guarded momentum excludes stretched moves and opposing failed breaks. Compare “Stretched move”
          and “Pullback risk” for continuation and reversal on the same bars. Within 1 ATR limits
          distance from EMA 9. Deep sweeps are a subset of failed breaks. Each rule skips overlaps on the
          same coin.
        </p>
        <p>
          Both periods were reviewed during development. These
          spot patterns exclude open interest, borrowing, funding and slippage. Results can change.
        </p>
      </div>
    </details>
  );
}

export default function Signal({
  priceFeed,
  now,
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
  priceFeed: CurrentPrice;
  now: number;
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
        <MarketHeader
          {...{ priceFeed, now, symbol, quote, openSearch, toggle, starred, onTest }}
          page="signal"
        />
        <Conditions key={symbol} {...{ symbol, view, minutes, onInterval }} />
      </div>
      <SignalScan {...{ symbol, onChoose, minutes, onInterval, watchlist }} />
    </>
  );
}
