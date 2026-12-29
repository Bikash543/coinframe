"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { watchPaperPrices } from "@/lib/paperPrices";
import type { Quote } from "./engine";
import { scalpEndpoint, STEP, touched, type Outcome } from "@/lib/scalp";
import {
  PAGE_SIZE,
  RANK_TTL,
  radarRefreshMs,
  reusableRadarPage,
  settledRadarPage,
  type RadarBatch,
  type RadarRow,
} from "@/lib/scalpRanks";
import { venue, type Ticker } from "@/lib/market";

const pageCount = 50 / PAGE_SIZE;
// Memory only, at most five public pages. Never retain an actionable setup,
// a paper quote or wallet state when leaving the scanner.
let completed: RadarBatch[] = [];
const rollover = STEP * 1000;
const current = (now: number) => Math.floor(now / rollover) * STEP;

export async function getScalp<T>(query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(scalpEndpoint(query), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(11500)]),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(body?.error || "Market service unavailable. Try again.");
  }
  return response.json();
}

export function useRadar(now: number) {
  const [pages, setPages] = useState<RadarBatch[]>([]);
  const [failures, setFailures] = useState(0);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let controller: AbortController | null = null,
      timer = 0;
    const last = new Map<number, RadarBatch>();
    function cancel() {
      controller?.abort();
      window.clearTimeout(timer);
    }
    async function refresh(force = false) {
      cancel();
      if (document.hidden) return;
      setOnline(navigator.onLine);
      if (!navigator.onLine) {
        setLoading(false);
        return;
      }
      controller = new AbortController();
      const { signal } = controller;
      const at = Date.now();
      const time = current(at);
      if (!force && !last.size) {
        const ready = completed.filter((p) => reusableRadarPage(p, time, at, venue));
        for (const p of ready) last.set(p.page, p);
        if (ready.length) setPages(ready);
      }
      // Avoid refetching a valid setup page just because a different page
      // still needs its first trade. Never reuse across a close or rank set.
      const dueAt = (page: RadarBatch) => Math.min(
        page.asOf + RANK_TTL - 20000,
        reusableRadarPage(page, time, at, venue) ? (time + STEP) * 1000 + 950
          : page.issued + radarRefreshMs(page) + 500,
      );
      const queue = Array.from({ length: pageCount }, (_, i) => i).filter((page) => {
        const prev = last.get(page);
        return force || !prev || prev.time !== time || at >= dueAt(prev);
      });
      if (!queue.length) {
        setLoading(false);
        setFailures(0);
        const refreshAt = Math.min(
          (time + STEP) * 1000 + 950,
          ...Array.from(last.values(), dueAt),
        );
        timer = window.setTimeout(() => void refresh(), Math.max(500, refreshAt - Date.now()));
        return;
      }
      setLoading(true);
      let failed = 0;
      async function lane() {
        while (queue.length && !signal.aborted && time === current(Date.now())) {
          const page = queue.shift()!;
          try {
            const batch = await getScalp<RadarBatch>("page=" + page, signal);
            if (signal.aborted) return;
            if (
              batch.page !== page ||
              !Number.isSafeInteger(batch.asOf) || batch.asOf > Date.now() + 5000 ||
              !Number.isSafeInteger(batch.issued) ||
              batch.time !== current(Date.now()) ||
              Date.now() - batch.asOf >= RANK_TTL ||
              batch.rows.length !== PAGE_SIZE ||
              batch.issued < batch.time * 1000 || batch.issued > Date.now() + 5000 ||
              Date.now() - batch.issued > rollover
            )
              throw Error("Expired batch");
            if (
              [...last.values()].some(
                (p) => p.time === batch.time && p.asOf > batch.asOf && p.snapshot !== batch.snapshot,
              )
            ) {
              failed++;
              continue;
            }
            for (const [i, p] of last) {
              if (p.time !== batch.time || p.snapshot !== batch.snapshot) last.delete(i);
            }
            last.set(page, batch);
            const next = [...last.values()].sort((a, b) => a.page - b.page);
            completed = next.filter((p) => settledRadarPage(p.rows, venue));
            setPages(next);
          } catch {
            if (!signal.aborted) failed++;
          }
        }
      }
      await Promise.all([lane(), lane(), lane()]);
      if (signal.aborted) return;
      setLoading(false);
      setFailures(failed);
      const until = (time + STEP) * 1000 - Date.now() + 950;
      const next = Math.min(...Array.from(last.values(), dueAt)) - Date.now();
      const delay = failed ? 9000 : last.size < pageCount ? 1500 : Math.max(2500, next);
      timer = window.setTimeout(() => void refresh(), Math.max(500, Math.min(until, delay)));
    }
    const resume = () => void refresh(true);
    const begin = window.setTimeout(() => void refresh(attempt > 0), 0);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    return () => {
      window.clearTimeout(begin);
      cancel();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    };
  }, [attempt]);

  const aligned = current(now);
  const recent = useMemo(
    () => pages.filter((p) => p.time === aligned && p.asOf + RANK_TTL > now),
    [aligned, now, pages],
  );
  const rows = recent.flatMap((p) =>
    p.rows.map((row) =>
      row.read?.plan && now - p.issued > 35000
        ? { ...row, read: null, reason: "Refresh required", last: null, study: null }
        : row,
    ),
  );
  return {
    rows,
    online,
    time: aligned,
    rank: recent[0],
    loading,
    failures,
    retry: () => setAttempt((a) => a + 1),
  };
}

function planKey(row: RadarRow) {
  const plan = row.read?.plan;
  return [
    row.asset.id,
    row.exchange,
    plan?.entry,
    plan?.stop,
    plan?.target,
    plan?.side,
    plan?.pattern,
  ].join(":");
}

// Retain intrabar touches until the candle changes, even if a later quote
// reverses. A venue switch must not settle another venue's setup.
export function useTouches(rows: RadarRow[], tickers: Ticker[], time: number, now: number) {
  const [hits, setHits] = useState<{ time: number; values: Map<string, Outcome> }>({
    time: 0,
    values: new Map(),
  });
  // The market table is frame-batched. Capture every primary-venue crossing
  // for open setups, including a stop reversed before the next screen paint.
  const active = new Map(
    rows.flatMap((row) =>
      row.read?.plan &&
      (!row.outcome || (row.three && !row.three.outcome)) &&
      row.exchange === venue(row.asset.symbol)
        ? [[row.asset.symbol, row] as const]
        : [],
    ),
  );
  const symbols = [...active.keys()].sort().join(",");
  const observe = useEffectEvent((q: Quote) => {
    const row = active.get(q.symbol);
    const plan = row?.read?.plan;
    if (!row || !plan || !q.price || q.asOf < time * 1000 || q.asOf >= (time + STEP) * 1000) return;
    const stop = touched(plan, { open: plan.entry, low: q.price, high: q.price });
    if (!stop) return;
    const key = planKey(row);
    const alt = row.three?.plan;
    const other = alt && touched(alt, { open: alt.entry, low: q.price, high: q.price });
    setHits((prev) => {
      if (
        prev.time > time ||
        (prev.time === time && prev.values.has(key) && (!other || prev.values.has(key + "/3")))
      )
        return prev;
      const values = new Map(prev.time === time ? prev.values : []);
      if (!values.has(key)) values.set(key, stop.outcome);
      if (other && !values.has(key + "/3")) values.set(key + "/3", other.outcome);
      return { time, values };
    });
  });
  useEffect(() => {
    if (!symbols) return;
    return watchPaperPrices(new Set(symbols.split(",")), (quote) => observe(quote));
  }, [symbols]);
  const quotes = new Map(tickers.map((q) => [q.symbol, q]));
  const values = hits.time === time ? hits.values : new Map<string, Outcome>();
  const seen = new Map(values);
  const live = rows.map((row) => {
    const plan = row.read?.plan;
    if (!plan) return row;
    const q = quotes.get(row.asset.symbol);
    const last =
      q &&
      !q.snapshotOnly &&
      (q.source ?? venue(q.symbol)) === row.exchange &&
      q.asOf >= time * 1000 &&
      q.asOf <= now + 5000 &&
      now - q.asOf <= 12000 &&
      q.price > 0 &&
      Number.isFinite(q.price)
        ? q.price
        : row.last;
    const key = planKey(row);
    const point = last ? touched(plan, { open: plan.entry, low: last, high: last }) : null;
    const outcome = row.outcome ?? values.get(key) ?? point?.outcome ?? null;
    if (outcome) seen.set(key, outcome);
    const alt = row.three;
    if (!alt) return { ...row, last, outcome };
    const other =
      alt.outcome ??
      values.get(key + "/3") ??
      (last ? touched(alt.plan, { open: plan.entry, low: last, high: last })?.outcome : null) ??
      null;
    if (other) seen.set(key + "/3", other);
    return { ...row, last, outcome, three: { ...alt, outcome: other } };
  });
  // Derive the sticky result before paint. No state updates on normal ticks.
  if (seen.size !== values.size || (time !== hits.time && hits.values.size))
    setHits({ time, values: seen });
  return live;
}
