"use client";

import { memo, useEffect, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { SYMBOLS } from "@/lib/market";
import { clock } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { scanResults, type ScanFilter, type ScanSort, type SignalMatch } from "./signals";
import styles from "./scan.module.css";

type Interval = 5 | 15 | 60;
type Gap = { symbol: string; reason: "price" | "latePrice" | "contract" | "lateInterest" | "page" };
type Progress = {
  matches: SignalMatch[];
  gaps: Gap[];
  checked: number;
  // After a slow batch the completed pages need not form a prefix.
  completed?: number[];
  end: number;
};
type Page = Progress & { total: number; retryAt: number | null };
type StoredPage = Pick<Page, "matches" | "gaps" | "retryAt"> & {
  responses: number;
  failedBefore: boolean;
};
const empty: Progress = { matches: [], gaps: [], checked: 0, end: 0 };
// Fixed by /api/signals/scan. The next page must be reachable even if the
// server never returned a response for the current one.
const pageSize = 25;
const pageCount = Math.ceil(SYMBOLS.length / pageSize);

async function fetchPage(minutes: Interval, index: number, signal: AbortSignal): Promise<Page> {
  const response = await fetch("/api/signals/scan?interval=" + minutes + "&page=" + index, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok) throw Error();
  return response.json();
}

// A scan owns exactly one close. Replacing a page also removes its previous
// matches, including when the replacement failed or reports fewer symbols.
export function createScan(minutes: Interval, end: number) {
  const nextClose = end + minutes * 60_000;
  const pages = new Map<number, StoredPage>();
  return async function run(signal: AbortSignal, publish: (progress: Progress) => void, manual = false) {
    const started = Date.now();
    const current = () => !signal.aborted && Date.now() >= end && Date.now() < nextClose;
    let cursor = 0;
    async function worker() {
      while (cursor < pageCount && current()) {
        const index = cursor++;
        const prior = pages.get(index);
        if (manual) {
          if (prior?.gaps[0]?.reason !== "page") continue;
        } else if (prior && (prior.retryAt === null || prior.retryAt > started)) continue;
        const limit = Math.min((index + 1) * pageSize, SYMBOLS.length);
        let responses = prior?.responses ?? 0;
        let failedBefore = prior?.failedBefore ?? false;
        let matches: SignalMatch[], gaps: Gap[], retryAt: number | null;
        try {
          const batch = await fetchPage(minutes, index, signal);
          if (
            batch.end !== end ||
            batch.total !== SYMBOLS.length ||
            batch.checked !== limit ||
            !Array.isArray(batch.matches) ||
            !Array.isArray(batch.gaps)
          ) {
            throw Error();
          }
          ({ matches, gaps, retryAt } = batch);
          responses++;
        } catch {
          // Retry one transport failure without spending the catalog retry.
          matches = [];
          gaps = SYMBOLS.slice(index * pageSize, limit).map((symbol) => ({ symbol, reason: "page" }));
          retryAt = failedBefore || manual ? null : Date.now() + 45_000;
          failedBefore = true;
        }
        if (!current()) return;
        // Respect shared cache expiry. Bound requests even through stale proxies
        // or when different server instances handle repeated requests.
        if (retryAt !== null && retryAt <= Date.now()) {
          retryAt = Date.now() + 45_000;
        }
        if (!retryAt || !Number.isFinite(retryAt) || retryAt >= nextClose || responses >= 5) {
          retryAt = null;
        }
        pages.set(index, { matches, gaps, retryAt, responses, failedBefore });
        const completed = Array.from(pages.keys()).sort((a, b) => a - b);
        const results = completed.map((page) => pages.get(page)!);
        publish({
          end,
          matches: results.flatMap((p) => p.matches),
          gaps: results.flatMap((p) => p.gaps),
          completed,
          checked: completed.reduce(
            (count, i) => count + Math.min(pageSize, SYMBOLS.length - i * pageSize),
            0,
          ),
        });
      }
    }
    // A second lane helps when a provider stalls on one set of symbols.
    // Warm scans finish on the first lane. Never start all pages at once.
    let second: Promise<void> | undefined;
    const slow = setTimeout(() => {
      if (
        current() &&
        cursor < pageCount &&
        !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
      ) {
        second = worker();
      }
    }, 640);
    try {
      await worker();
      await second;
    } finally {
      clearTimeout(slow);
    }
    if (!current()) return null;
    const due = Math.min(...Array.from(pages.values(), (p) => p.retryAt ?? Infinity));
    return due < nextClose ? due : null;
  };
}

// One tab-local scan per interval. Reusing a completed page does not extend
// its retry time, retain an old close, or include any account or watchlist data.
type ScanSession = {
  end: number;
  progress: Progress;
  run: ReturnType<typeof createScan>;
};
const sessions = new Map<Interval, ScanSession>();
export function scanSession(minutes: Interval, end: number): ScanSession {
  const session = sessions.get(minutes);
  if (session?.end === end) return session;
  const fresh = { end, progress: empty, run: createScan(minutes, end) };
  sessions.set(minutes, fresh);
  return fresh;
}

function useScan(minutes: Interval) {
  const [progress, setProgress] = useState(empty);
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(false);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retry = useRef(() => {});
  useEffect(() => {
    const span = minutes * 60_000;
    const boundary = () => Math.floor(Date.now() / span) * span;
    const end = boundary();
    const session = scanSession(minutes, end);
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let disposed = false;

    function rollover() {
      if (boundary() === end) return;
      controller.abort();
      clearTimeout(timer);
      setProgress(empty);
      setRetryAt(null);
      setRetrying(false);
      if (!document.hidden) setAttempt((n) => n + 1);
    }

    function schedule(at: number) {
      clearTimeout(timer);
      timer = setTimeout(run, Math.max(0, at - Date.now()));
    }

    async function run(manual = false) {
      const { signal } = controller;
      if (running || signal.aborted || document.hidden || navigator.onLine === false) return;
      if (boundary() !== end) return rollover();
      running = true;
      clearTimeout(timer);
      setRetryAt(null);
      setRetrying(true);
      const due = await session.run(
        signal,
        (progress) => {
          session.progress = progress;
          setProgress(progress);
        },
        manual,
      );
      if (signal.aborted) return;
      running = false;
      if (boundary() !== end) return rollover();
      setRetrying(false);
      setRetryAt(due);
      if (due !== null) schedule(due);
    }

    // Retain finished pages and their retry budgets across tab switches.
    function visibility() {
      if (disposed) return;
      const offline = navigator.onLine === false;
      setOffline(offline);
      if (document.hidden || offline) {
        controller.abort();
        clearTimeout(timer);
        running = false;
        setRetrying(false);
        setRetryAt(null);
      } else if (boundary() !== end) {
        rollover();
      } else {
        if (running) return;
        if (controller.signal.aborted) controller = new AbortController();
        schedule(end + 8_000);
      }
    }

    retry.current = () => void run(true);
    const deadline = setTimeout(rollover, Math.max(1, end + span - Date.now() + 20));
    queueMicrotask(() => {
      if (disposed) return;
      if (session.progress !== empty && boundary() === end) setProgress(session.progress);
      visibility();
    });
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("offline", visibility);
    window.addEventListener("online", visibility);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("offline", visibility);
      window.removeEventListener("online", visibility);
    };
  }, [minutes, attempt]);
  return { progress, retryAt, retrying, offline, retry: () => retry.current() };
}

type Props = {
  watchlist: string[];
  symbol: string;
  onChoose: (symbol: string) => void;
  minutes: Interval;
  onInterval: (minutes: Interval) => void;
};
const filters: ScanFilter[] = ["Momentum", "Breakouts", "Failed breaks", "Pullback risk"];
const sorts: ScanSort[] = ["Relative volume", "OI change", "Trend strength", "EMA distance"];

export function scanCoverage(progress: Progress, priceOnly: boolean, watch?: ReadonlySet<string>) {
  const checked = watch
    ? (progress.completed
        ? progress.completed.flatMap((index) => SYMBOLS.slice(index * pageSize, (index + 1) * pageSize))
        : SYMBOLS.slice(0, progress.checked)
      ).filter((symbol) => watch.has(symbol)).length
    : progress.checked;
  const gaps = progress.gaps.filter(
    (gap) =>
      (!watch || watch.has(gap.symbol)) &&
      (!priceOnly || (gap.reason !== "contract" && gap.reason !== "lateInterest")),
  );
  const count = (reason: Gap["reason"]) => gaps.filter((gap) => gap.reason === reason).length;
  return {
    evaluated: checked - gaps.length,
    missing: gaps.length,
    prices: count("price"),
    delayedPrices: count("latePrice"),
    contracts: count("contract"),
    delayedInterest: count("lateInterest"),
    unreachable: count("page"),
  };
}

function ScanResults({
  symbol,
  onChoose,
  minutes,
  onInterval,
  watchlist,
  filter,
  setFilter,
  sort,
  setSort,
  starred,
  setStarred,
}: Props & {
  filter: ScanFilter;
  setFilter: (filter: ScanFilter) => void;
  sort: ScanSort;
  setSort: (sort: ScanSort) => void;
  starred: boolean;
  setStarred: (on: boolean) => void;
}) {
  const { progress, retryAt, retrying, offline, retry } = useScan(minutes);
  const [expanded, setExpanded] = useState({ Bullish: false, Bearish: false });
  const { matches, checked, end } = progress;
  const scanning = checked < SYMBOLS.length;
  const incomplete = progress.gaps.some((g) => g.reason === "page");
  const interval = minutes === 60 ? "1h" : minutes + "m";
  const watch = starred ? new Set(watchlist) : undefined;
  const visible = scanResults(matches, filter, sort, watch);
  const hidden = watch ? scanResults(matches, filter, sort).length - visible.length : 0;
  const failed = filter === "Failed breaks";
  const risk = filter === "Pullback risk";
  const priceOnly = failed || risk;
  const coverage = scanCoverage(progress, priceOnly, watch);
  return (
    <section className={"panel " + styles.panel} aria-label="Signal matches">
      <div className={styles.top}>
        <h2>Market scan</h2>
        <div className={styles.filter} role="group" aria-label="Signal type">
          {filters.map((option) => (
            <button
              key={option}
              aria-pressed={option === filter}
              onClick={() => {
                setFilter(option);
                setExpanded({ Bullish: false, Bearish: false });
              }}
            >
              {option} <span>{scanResults(matches, option, sort, watch).length}</span>
            </button>
          ))}
        </div>
        <div className="tabs" role="group" aria-label="Scan timeframe">
          {([5, 15, 60] as const).map((n) => (
            <button key={n} aria-pressed={n === minutes} onClick={() => onInterval(n)}>
              {n === 60 ? "1h" : n + "m"}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.tools}>
        <label>
          <input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} />
          Watchlist only ({watchlist.length})
        </label>
        <label>
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as ScanSort)}>
            {sorts.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <span className={styles.scope}>
          <b>{interval} only</b>
          {risk
            ? "Stretched moves on high volume"
            : failed
              ? "Price and volume pattern"
              : filter === "Breakouts"
                ? "Momentum plus trend strength and range break"
                : "Price, RSI, volume and open interest (OI) agree"}
        </span>
      </div>
      {watch && (
        <div className={styles.notice}>
          <span>
            {watch.size === 0
              ? "Your watchlist is empty. Star a market to see its matches here."
              : hidden > 0
                ? hidden + (hidden === 1 ? " match is" : " matches are") + " outside your watchlist."
                : "Match and evaluation counts include only your watchlist."}
          </span>
          <button className="link" onClick={() => setStarred(false)}>
            Show all markets
          </button>
        </div>
      )}
      <div className={styles.meta}>
        <span title="Evaluated markets have enough data to accept or rule out this pattern.">
          <strong>{visible.length} matched</strong> · {coverage.evaluated} evaluated
          {watch ? " on your watchlist" : ""}
        </span>
        <span>{end ? "Closed " + clock(end).slice(0, 5) + " UTC" : "Waiting for the latest close"}</span>
        <span>
          {offline ? "Offline · checked" : scanning ? "Scanning" : incomplete ? "Attempted" : "Scanned"}{" "}
          {checked} / {SYMBOLS.length} markets
        </span>
      </div>
      <div
        className={styles.progress}
        role="progressbar"
        aria-label="Market scan progress"
        aria-valuenow={checked}
        aria-valuemin={0}
        aria-valuemax={SYMBOLS.length}
      >
        <span style={{ width: (100 * checked) / SYMBOLS.length + "%" }} />
      </div>
      {coverage.missing > 0 && (
        <div className={styles.notice} role="status">
          <strong>Partial results</strong>
          {coverage.unreachable > 0 && <span>{coverage.unreachable} unreachable</span>}
          {coverage.prices > 0 && <span>{coverage.prices} missing price history</span>}
          {coverage.delayedPrices > 0 && <span>{coverage.delayedPrices} delayed prices</span>}
          {coverage.contracts > 0 && <span>{coverage.contracts} without a verified contract</span>}
          {coverage.delayedInterest > 0 && <span>{coverage.delayedInterest} delayed OI</span>}
          {!scanning && retrying && <span>Rechecking data…</span>}
          {retryAt !== null && <span>Next market check at {clock(retryAt)} UTC</span>}
          {!offline && !scanning && !retrying && coverage.unreachable > 0 && retryAt === null && (
            <button className="link" onClick={retry}>
              <RefreshCw size={13} aria-hidden />
              Retry missed markets
            </button>
          )}
        </div>
      )}
      {watch?.size !== 0 && (
        <div className={styles.sides}>
          {(["Bullish", "Bearish"] as const).map((side) => {
            const up = side === "Bullish",
              Icon = up ? ArrowUpRight : ArrowDownRight;
            const rangeMove = risk
              ? up
                ? "Rebound risk"
                : "Pullback risk"
              : failed
                ? up
                  ? "Low reclaimed"
                  : "High rejected"
                : up
                  ? "Breakout"
                  : "Breakdown";
            const rows = visible.filter((row) => row.side === side);
            return (
              <section className={styles.side} key={side} aria-label={side + " matches"}>
                <h3 className={up ? "positive" : "negative"}>
                  <Icon size={18} aria-hidden />
                  {risk ? (up ? "Potential rebound" : "Potential pullback") : side}
                  <span>{rows.length}</span>
                </h3>
                {rows.length ? (
                  <>
                    <div className={styles.columns}>
                      <span>Market</span>
                      <span>Price Δ</span>
                      <span title="Open interest change">OI Δ</span>
                      <span title="Volume vs. the previous 20 bars">Rel. vol.</span>
                      {sort === "EMA distance" ? (
                        <span title="Distance from EMA 9, in units of average true range">ATR</span>
                      ) : (
                        <span title="Average directional index">ADX</span>
                      )}
                    </div>
                    {(expanded[side] ? rows : rows.slice(0, 5)).map((row) => (
                      <button
                        key={row.symbol}
                        className={styles.match}
                        title={
                          row.symbol +
                          (row.spotSource ? " · " + row.spotSource + " spot" : "") +
                          " · RSI " +
                          row.rsi.toFixed(1) +
                          (row.oiSource ? " · " + row.oiSource + " OI" : "") +
                          (row.strong || priceOnly ? " · " + rangeMove : "")
                        }
                        aria-current={symbol === row.symbol ? "true" : undefined}
                        aria-label={
                          "Inspect " +
                          row.symbol +
                          " " +
                          side.toLowerCase() +
                          (risk ? " risk" : " signal") +
                          (row.spotSource ? ", " + row.spotSource + " spot" : "") +
                          (row.strong || priceOnly ? ", " + rangeMove.toLowerCase() : "")
                        }
                        onClick={() => onChoose(row.symbol)}
                      >
                        <span>
                          <Coin symbol={row.symbol} size={21} />
                          <span>
                            <b>{row.symbol}</b>
                            {row.spotSource && <small>{row.spotSource} spot</small>}
                            {(row.strong || priceOnly) && (
                              <small>{row.deepSweep ? "Deep sweep" : rangeMove}</small>
                            )}
                          </span>
                        </span>
                        <Delta value={row.priceChange} />
                        {row.oiChange == null ? (
                          <span>—</span>
                        ) : (
                          <span>
                            <Delta value={row.oiChange} />
                            {row.oiSource && <small>{row.oiSource}</small>}
                          </span>
                        )}
                        <span>{row.volumeRatio.toFixed(2)}×</span>
                        <span>
                          {sort === "EMA distance"
                            ? (row.distance?.toFixed(2) ?? "—")
                            : (row.adx?.toFixed(1) ?? "—")}
                        </span>
                      </button>
                    ))}
                    {rows.length > 5 && (
                      <button
                        className={"link " + styles.showAll}
                        aria-expanded={expanded[side]}
                        onClick={() => setExpanded((old) => ({ ...old, [side]: !old[side] }))}
                      >
                        {expanded[side] ? "Show less" : "Show all " + rows.length}
                      </button>
                    )}
                  </>
                ) : (
                  <p className={styles.empty}>
                    {offline && scanning
                      ? "Scan paused while offline."
                      : scanning
                        ? "Checking markets…"
                        : coverage.evaluated === 0
                          ? "No verified data for this filter."
                          : "No " +
                            side.toLowerCase() +
                            (watch ? " watchlist matches" : " matches") +
                            (coverage.missing ? " in the available data." : " at this close.")}
                  </p>
                )}
              </section>
            );
          })}
        </div>
      )}
      <p className={styles.hint}>
        <strong>Single timeframe.</strong> Select a market to check alignment across 5m, 15m and 1h.{" "}
        {risk
          ? "A move of at least 2 ATR from EMA 9 on 2× volume signals reversal risk. The columns show the opposite move to watch."
          : failed
            ? "Price crossed a prior 20-bar extreme and closed back inside the range. Deep sweeps cleared that edge by more than 0.25 ATR on at least 2× volume."
            : filter === "Breakouts"
              ? "Breakouts require all six checks without a stretch warning, including a close outside the prior range and ADX above 25."
              : "Matches passed all four checks without a stretch warning."}{" "}
        {priceOnly && "These patterns use price and volume alone. Open interest (OI) is optional. "}
        {sort === "EMA distance"
          ? "Closest to EMA 9 first, measured in average true ranges."
          : "Highest " + sort.toLowerCase() + " first."}
      </p>
    </section>
  );
}
export default memo(function SignalScan(props: Props) {
  const [filter, setFilter] = useState<ScanFilter>("Momentum");
  const [sort, setSort] = useState<ScanSort>("Relative volume");
  const [starred, setStarred] = useState(false);
  return (
    <ScanResults
      key={props.minutes}
      {...props}
      {...{ filter, setFilter, sort, setSort, starred, setStarred }}
    />
  );
});
