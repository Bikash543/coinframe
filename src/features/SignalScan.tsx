"use client";

import { memo, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronRight, RefreshCw } from "lucide-react";
import { SYMBOLS } from "@/lib/market";
import { clock } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import type { SignalMatch } from "./signals";
import styles from "./scan.module.css";

type Interval = 5 | 15 | 60;
type Page = {
  matches: SignalMatch[];
  checked: number;
  end: number;
  total: number;
  skipped: number;
  delayed: number;
  next: number | null;
};
type Progress = Pick<Page, "matches" | "checked" | "end" | "skipped"> & {
  status: "Scanning" | "Complete" | "Interrupted";
};
const empty: Progress = { matches: [], checked: 0, skipped: 0, end: 0, status: "Scanning" };

async function fetchPage(minutes: Interval, page: number, signal: AbortSignal): Promise<Page> {
  const response = await fetch("/api/signals/scan?interval=" + minutes + "&page=" + page, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) throw Error();
  return response.json();
}
function rank(results: Map<string, SignalMatch>) {
  return Array.from(results.values()).sort(
    (a, b) => b.volumeRatio - a.volumeRatio || a.symbol.localeCompare(b.symbol),
  );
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
      } else if (signal.aborted || boundary() !== end) {
        setAttempt((n) => n + 1);
      }
    }

    function rollover() {
      if (signal.aborted || document.hidden || boundary() === end) return;
      controller.abort();
      setProgress(empty);
      setAttempt((n) => n + 1);
    }
    let retryTimer: ReturnType<typeof setTimeout>;
    async function scan() {
      if (signal.aborted || document.hidden) return;
      setWaiting(false);
      setProgress({ ...empty, end });
      let page: number | null = 0,
        skipped = 0;
      const results = new Map<string, SignalMatch>();
      const delayedPages = new Map<number, number>();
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
          if (batch.delayed > 0 || batch.skipped === 25) delayedPages.set(page, batch.skipped);
          skipped += batch.skipped;
          for (const match of batch.matches) results.set(match.symbol, match);
          const matches = rank(results);
          page = batch.next;
          setProgress({
            end,
            matches,
            skipped,
            checked: batch.checked,
            status: page === null ? "Complete" : "Scanning",
          });
        }
        // Near the close a contract history may lag its spot candles.
        // Retry only affected pages and preserve complete results in the meantime.
        let attempts = 0;
        async function recheck() {
          if (signal.aborted) return;
          if (boundary() !== end) {
            rollover();
            return;
          }
          attempts++;
          for (const [index, previous] of [...delayedPages]) {
            try {
              const batch = await fetchPage(minutes, index, signal);
              if (signal.aborted) return;
              if (boundary() !== end) {
                rollover();
                return;
              }
              if (batch.end !== end || batch.skipped > previous) continue;
              for (const match of batch.matches) results.set(match.symbol, match);
              skipped += batch.skipped - previous;
              if (batch.delayed || batch.skipped === 25) delayedPages.set(index, batch.skipped);
              else delayedPages.delete(index);
              setProgress({
                end,
                skipped,
                checked: batch.total,
                status: "Complete",
                matches: rank(results),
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
        if (!signal.aborted) setProgress((p) => ({ ...p, status: "Interrupted" }));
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

type Props = { symbol: string; onChoose: (symbol: string) => void };
function ScanResults({ symbol, onChoose, minutes }: Props & { minutes: Interval }) {
  const { progress, waiting, retry } = useScan(minutes);
  const [expanded, setExpanded] = useState({ Bullish: false, Bearish: false });
  const { matches, status, checked, skipped, end } = progress;
  return (
    <>
      <div className={styles.meta}>
        <span>{end ? "Closed " + clock(end) + " UTC" : "Waiting for the latest close"}</span>
        <span>
          {status} · {checked} / {SYMBOLS.length}
        </span>
        {skipped > 0 && (
          <span>
            {skipped} unavailable{waiting ? " · Retrying late data" : ""}
          </span>
        )}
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
          const up = side === "Bullish";
          const Icon = up ? ArrowUpRight : ArrowDownRight;
          const rows = matches.filter((row) => row.side === side);
          return (
            <section className={styles.side} key={side} aria-label={side + " matches"}>
              <h3 className={up ? "positive" : "negative"}>
                <Icon size={18} />
                {side}
                <span>{rows.length}</span>
              </h3>
              {rows.length ? (
                <div className={styles.list}>
                  <div className={styles.columns}>
                    <span>Coin</span>
                    <span>Price Δ</span>
                    <span title="Open interest change">OI Δ</span>
                    <span>Rel. vol.</span>
                    <span />
                  </div>
                  {(expanded[side] ? rows : rows.slice(0, 5)).map((row) => (
                    <button
                      key={row.symbol}
                      className={styles.match}
                      title={row.symbol + " · RSI " + row.rsi.toFixed(1)}
                      aria-current={symbol === row.symbol ? "true" : undefined}
                      aria-label={"Inspect " + row.symbol + " " + side.toLowerCase() + " signal"}
                      onClick={() => onChoose(row.symbol)}
                    >
                      <span>
                        <Coin symbol={row.symbol} size={19} />
                        <b>{row.symbol}</b>
                      </span>
                      <Delta value={row.priceChange} />
                      <Delta value={row.oiChange} />
                      <span>{row.volumeRatio.toFixed(2)}×</span>
                      <ChevronRight size={14} />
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
                </div>
              ) : (
                <p className={styles.empty}>
                  {status === "Scanning"
                    ? "Checking markets…"
                    : status === "Interrupted"
                      ? "Scan interrupted."
                      : skipped === checked
                        ? "No verified market data."
                        : "No coins met all conditions."}
                </p>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

export default memo(function SignalScan({ symbol, onChoose }: Props) {
  const [minutes, setMinutes] = useState<Interval>(5);
  return (
    <section className={"panel " + styles.panel} aria-label="Signal matches">
      <div className={styles.top}>
        <h2>Signal matches</h2>
        <div className="tabs" role="group" aria-label="Scan timeframe">
          {([5, 15, 60] as const).map((n) => (
            <button key={n} aria-pressed={n === minutes} onClick={() => setMinutes(n)}>
              {n === 60 ? "1h" : n + "m"}
            </button>
          ))}
        </div>
      </div>
      <ScanResults key={minutes} symbol={symbol} minutes={minutes} onChoose={onChoose} />
      <p className={styles.hint}>
        Matches require price trend, RSI, relative volume and rising open interest (OI) to agree. Select a
        coin to inspect its readings.
      </p>
    </section>
  );
});
