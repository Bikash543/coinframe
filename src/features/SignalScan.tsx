"use client";

import { memo, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { SYMBOLS } from "@/lib/market";
import { clock } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { scanResults, type ScanFilter, type ScanSort, type SignalMatch } from "./signals";
import styles from "./scan.module.css";

type Interval = 5 | 15 | 60;
type Page = {
  matches: SignalMatch[];
  checked: number;
  end: number;
  total: number;
  skipped: number;
  missingInterest: number;
  delayed: number;
  next: number | null;
};
type Progress = Pick<Page, "matches" | "checked" | "end" | "skipped" | "missingInterest"> & {
  status: "Scanning" | "Complete" | "Interrupted";
};
const empty: Progress = {
  matches: [],
  checked: 0,
  skipped: 0,
  missingInterest: 0,
  end: 0,
  status: "Scanning",
};

async function fetchPage(minutes: Interval, page: number, signal: AbortSignal): Promise<Page> {
  const response = await fetch("/api/signals/scan?interval=" + minutes + "&page=" + page, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) throw Error();
  return response.json();
}
function useScan(minutes: Interval) {
  const [progress, setProgress] = useState(empty);
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const span = minutes * 60_000;
    const boundary = () => Math.floor(Date.now() / span) * span;
    const end = boundary();
    let complete = false;

    // Keep a finished scan through a quick tab switch. Interrupt unfinished
    // pagination while hidden and restart it only when the tab becomes visible.
    function visibility() {
      if (document.hidden) {
        if (!complete) controller.abort();
      } else if (boundary() !== end) {
        rollover();
      } else if (signal.aborted) {
        setAttempt((n) => n + 1);
      }
    }

    function rollover() {
      if (boundary() === end) return;
      // Clear even if hiding the tab already aborted the request. A resumed
      // tab must not show the old matches during the exchange settling delay.
      controller.abort();
      setProgress(empty);
      setWaiting(false);
      if (!document.hidden) setAttempt((n) => n + 1);
    }
    let retryTimer: ReturnType<typeof setTimeout>;
    async function scan() {
      if (signal.aborted || document.hidden) return;
      setWaiting(false);
      setProgress({ ...empty, end });
      let page: number | null = 0,
        skipped = 0,
        missingInterest = 0;
      const results = new Map<string, SignalMatch>();
      const delayedPages = new Map<number, Page>();
      function applyPage(index: number, batch: Page) {
        // A recheck is an authoritative replacement, including when an
        // exchange corrected a previous match or more markets went offline.
        const previous = delayedPages.get(index);
        const key = (row: SignalMatch) => row.symbol + (row.rangeEvent ? ":event" : ":momentum");
        for (const match of previous?.matches ?? []) results.delete(key(match));
        for (const match of batch.matches) results.set(key(match), match);
        missingInterest += (batch.missingInterest ?? 0) - (previous?.missingInterest ?? 0);
        skipped += batch.skipped - (previous?.skipped ?? 0);
        if (batch.delayed > 0) delayedPages.set(index, batch);
        else delayedPages.delete(index);
      }
      try {
        while (page !== null && !signal.aborted) {
          if (boundary() !== end) {
            rollover();
            return;
          }
          const batch: Page = await fetchPage(minutes, page, signal);
          if (signal.aborted) return;
          if (boundary() !== end) {
            rollover();
            return;
          }
          if (batch.end !== end || batch.total !== SYMBOLS.length) throw Error();
          applyPage(page, batch);
          const matches = Array.from(results.values());
          page = batch.next;
          setProgress({
            end,
            matches,
            skipped,
            missingInterest,
            checked: batch.checked,
            status: page === null ? "Complete" : "Scanning",
          });
        }
        // Retry only pages with late spot or contract data.
        let attempts = 0;
        async function recheck() {
          if (signal.aborted) return;
          if (boundary() !== end) {
            rollover();
            return;
          }
          attempts++;
          for (const index of [...delayedPages.keys()]) {
            try {
              const batch = await fetchPage(minutes, index, signal);
              if (signal.aborted) return;
              if (boundary() !== end) {
                rollover();
                return;
              }
              if (batch.end !== end || batch.total !== SYMBOLS.length) continue;
              applyPage(index, batch);
              setProgress({
                end,
                skipped,
                missingInterest,
                checked: batch.total,
                status: "Complete",
                matches: Array.from(results.values()),
              });
            } catch {
              if (signal.aborted) return;
            }
          }
          queueRetry();
        }
        function queueRetry() {
          const again = delayedPages.size > 0 && attempts < 3 && Date.now() + 45000 < end + span;
          complete = !again;
          setWaiting(again);
          if (again) retryTimer = setTimeout(recheck, 45000);
        }
        queueRetry();
      } catch {
        if (signal.aborted) return;
        if (boundary() !== end) rollover();
        else setProgress((p) => ({ ...p, status: "Interrupted" }));
      }
    }
    const deadline = setTimeout(rollover, Math.max(1, end + span - Date.now() + 20));
    // Give exchanges a few seconds to settle the last candle and interest history.
    const start = setTimeout(scan, Math.max(0, end + 8000 - Date.now()));
    document.addEventListener("visibilitychange", visibility);
    if (document.hidden) visibility();
    return () => {
      controller.abort();
      clearTimeout(start);
      clearTimeout(retryTimer);
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [minutes, attempt]);
  return { progress, waiting, retry: () => setAttempt((n) => n + 1) };
}

type Props = {
  watchlist: string[];
  symbol: string;
  onChoose: (symbol: string) => void;
  minutes: Interval;
  onInterval: (minutes: Interval) => void;
};
const filters: ScanFilter[] = ["Momentum", "Breakouts", "Failed breaks"];
const sorts: ScanSort[] = ["Relative volume", "OI change", "Trend strength", "EMA distance"];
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
  const { progress, waiting, retry } = useScan(minutes);
  const [expanded, setExpanded] = useState({ Bullish: false, Bearish: false });
  const { matches, status, checked, skipped, missingInterest, end } = progress;
  const watch = starred ? new Set(watchlist) : undefined;
  const visible = scanResults(matches, filter, sort, watch);
  const failed = filter === "Failed breaks";
  const coverage = checked - skipped - (failed ? 0 : missingInterest);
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
          Watchlist only
        </label>
        <label>
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as ScanSort)}>
            {sorts.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <span>
          {failed
            ? "Spot pattern · Open interest optional"
            : filter === "Breakouts"
              ? "Momentum plus trend strength and range break"
              : "Price, RSI, volume and open interest agree"}
        </span>
      </div>
      <div className={styles.meta}>
        <span>{end ? "Closed " + clock(end).slice(0, 5) + " UTC" : "Waiting for the latest close"}</span>
        {checked > 0 && (
          <span title="Markets with enough data to accept or rule out the selected pattern">
            {coverage} evaluated
          </span>
        )}
        {skipped > 0 && <span>{skipped} missing prices</span>}
        {!failed && missingInterest > 0 && <span>{missingInterest} missing OI</span>}
        {waiting && <span>Retrying late data</span>}
        <span>
          {status === "Complete" ? "Scanned" : status} {checked} / {SYMBOLS.length}
        </span>
        {status === "Interrupted" && (
          <button className="link" onClick={retry}>
            <RefreshCw size={13} />
            Retry scan
          </button>
        )}
      </div>
      <div
        className={styles.progress}
        role="progressbar"
        aria-label="Coins scanned"
        aria-valuenow={checked}
        aria-valuemin={0}
        aria-valuemax={SYMBOLS.length}
      >
        <span style={{ width: (100 * checked) / SYMBOLS.length + "%" }} />
      </div>
      <div className={styles.sides}>
        {(["Bullish", "Bearish"] as const).map((side) => {
          const up = side === "Bullish",
            Icon = up ? ArrowUpRight : ArrowDownRight;
          const rangeMove = failed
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
                {side}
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
                        " · RSI " +
                        row.rsi.toFixed(1) +
                        (row.strong || failed ? " · " + rangeMove : "")
                      }
                      aria-current={symbol === row.symbol ? "true" : undefined}
                      aria-label={
                        "Inspect " +
                        row.symbol +
                        " " +
                        side.toLowerCase() +
                        " signal" +
                        (row.strong || failed ? ", " + rangeMove.toLowerCase() : "")
                      }
                      onClick={() => onChoose(row.symbol)}
                    >
                      <span>
                        <Coin symbol={row.symbol} size={21} />
                        <span>
                          <b>{row.symbol}</b>
                          {(row.strong || failed) && <small>{rangeMove}</small>}
                        </span>
                      </span>
                      <Delta value={row.priceChange} />
                      {row.oiChange == null ? <span>—</span> : <Delta value={row.oiChange} />}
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
                  {status === "Scanning"
                    ? "Checking markets…"
                    : status === "Interrupted"
                      ? "Scan interrupted."
                      : coverage === 0
                        ? "No verified market data."
                        : "No " +
                          side.toLowerCase() +
                          (starred ? " watchlist matches" : " matches") +
                          " at this close."}
                </p>
              )}
            </section>
          );
        })}
      </div>
      <p className={styles.hint}>
        {failed
          ? "Price crossed a prior 20-bar extreme and closed back inside the range on elevated volume. A reclaimed low goes on the bullish side and a rejected high on the bearish side."
          : filter === "Breakouts"
            ? "Breakouts and breakdowns require all six checks, including a close outside the prior 20 candles and ADX above 25."
            : "Each match met the four momentum conditions on this timeframe. Select a market to check the other timeframes."}{" "}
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
