import type { Candle } from "@/lib/market";
import type { Archive } from "./testWindow";

export class HistoryError extends Error {}

// Warm up indicators with at most 2,500 prior bars, matching the backtest engine.
export function historyMonths(range: Archive, start: number, end: number, minutes: number, prior=2500) {
  const available = Date.parse(range.start + "T00:00:00Z") / 1000;
  const last = Date.parse(range.end + "T00:00:00Z") / 1000 + 86400;
  if (
    ![start,end,available,last,prior].every(Number.isSafeInteger) || prior<0 || prior>2500 || start >= end ||
    start < available || end > last || ![5, 15, 60, 240, 1440].includes(minutes)
  ) throw new HistoryError("Choose a supported interval and dates within the archive.");
  const first = Math.max(available, start - prior * minutes * 60);
  const date = new Date(first * 1000);
  date.setUTCDate(1);
  date.setUTCHours(0, 0, 0, 0);
  const months: string[] = [];
  while (date.getTime() < end * 1000) {
    if (months.length >= 12) throw new HistoryError("Choose up to 12 months of on-demand history.");
    months.push(date.toISOString().slice(0, 7));
    date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return months;
}

// Only public candles are cached. Account data and strategy parameters never enter this cache.
export function candleCache(limit: number, parallel: number, lifetime: number) {
  const stored = new Map<string, { rows: Candle[]; until: number }>();
  const pending = new Map<string, Promise<Candle[]>>();
  return async function get(key: string, fetchRows: () => Promise<Candle[]>) {
    const found = stored.get(key);
    if (found) {
      stored.delete(key);
      if (found.until > Date.now()) {
        stored.set(key, found);
        return found.rows;
      }
    }
    const running = pending.get(key);
    if (running) return running;
    if (pending.size >= parallel) throw new HistoryError("History downloads are busy. Retry in a moment.");
    const request = fetchRows();
    pending.set(key, request);
    try {
      const rows = await request;
      if (stored.size >= limit) stored.delete(stored.keys().next().value!);
      stored.set(key, { rows, until: Date.now() + lifetime });
      return rows;
    } finally {
      pending.delete(key);
    }
  };
}
