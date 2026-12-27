import type { Candle } from "@/lib/market";

export const spans = {
  "24h": { minutes: 15, count: 96 },
  "7D": { minutes: 60, count: 168 },
  "30D": { minutes: 240, count: 180 },
  "90D": { minutes: 1440, count: 90 },
};
export type Span = keyof typeof spans;
type Close = Pick<Candle, "time" | "close" | "closed">;

function alignedCloses(candles: Close[], times: number[], step: number) {
  if (!times.length) return [];
  // Input timestamps mark opens. Each output slot labels the corresponding close.
  const firstOpen = times[0] - step;
  const slots = new Array<number | null | undefined>(times.length);
  for (const bar of Array.isArray(candles) ? candles : []) {
    if (
      !bar ||
      (bar.closed !== undefined && bar.closed !== true) ||
      !Number.isSafeInteger(bar.time) ||
      bar.time <= 0 ||
      !Number.isFinite(bar.close) ||
      bar.close <= 0
    )
      continue;
    const index = (bar.time - firstOpen) / step;
    if (!Number.isInteger(index) || index < 0 || index >= times.length) continue;
    const previous = slots[index];
    // Once confirmed closes conflict, no subsequent duplicate can resolve the slot.
    slots[index] = previous === undefined || previous === bar.close ? bar.close : null;
  }
  return times.map((_, i) => slots[i] ?? null);
}

function percentChange(price: number, reference: number) {
  return ((price - reference) / reference) * 100;
}

// Every symbol shares the same UTC window, even when its latest close is stale.
export function compareMarkets(history: Record<string, Close[]>, span: Span, now: number) {
  const { minutes, count } = spans[span];
  const step = minutes * 60;
  const end = Math.floor(now / (step * 1000)) * step;
  const times =
    Number.isFinite(now) && now > 0 && Number.isFinite(new Date(now).getTime())
      ? Array.from({ length: count + 1 }, (_, i) => end - (count - i) * step)
      : [];
  const lines = Object.entries(history).map(([symbol, candles]) => {
    const prices = alignedCloses(candles, times, step);
    const start = prices[0] ?? null;
    const values = prices.map((price) => {
      if (price === null || start === null) return null;
      const value = percentChange(price, start);
      return Number.isFinite(value) ? value : null;
    });
    // A missing baseline prevents all returns, but only absent closes count as gaps.
    const valid = values.filter((n) => n !== null);
    const gaps = count + 1 - (start === null ? prices.filter((n) => n !== null).length : valid.length);
    let peak = 0,
      worst = 0;
    // Peak-to-trough loss over confirmed closes. A gap could hide either extreme.
    if (!gaps)
      for (const value of prices) {
        if (value === null) continue;
        peak = Math.max(peak, value);
        worst = Math.min(worst, percentChange(value, peak));
      }
    return {
      symbol,
      prices,
      values,
      change: values[count] ?? null,
      drawdown: gaps ? null : worst,
      high: gaps ? null : Math.max(...valid),
      low: gaps ? null : Math.min(...valid),
      gaps,
    };
  });
  return { times, lines };
}

export function matchMarkets(
  term: string,
  available: string[],
  names: Record<string, string>,
  stars: string[] = [],
  mode: "partial" | "exact" = "partial",
) {
  const normalize = (s: string) => s.trim().toUpperCase();
  const compact = (s: string) => s.replace(/[\s._-]+/g, "");
  const text = normalize(term);
  const symbols = new Set(available.map(normalize).filter(Boolean));
  // A pair identifies its base symbol even if another coin shares that name (HOLO vs HOT).
  if (text.endsWith("USDT") && text !== "USDT") {
    const base = text.slice(0, -4).trimEnd().replace(/[/_-]$/, "").trimEnd();
    return symbols.has(base) ? [base] : [];
  }
  const q = compact(text);
  if (!q && (text || mode === "exact")) return [];

  const watched = new Set(stars.map(normalize));
  function score(symbol: string) {
    if (!text) return watched.has(symbol) ? 2 : 1;
    if (symbol === q) return 5;
    const name = compact(normalize(names[symbol] ?? ""));
    if (name === q) return 4;
    if (mode === "exact") return 0;
    if (symbol.startsWith(q)) return 3;
    if (name.startsWith(q)) return 2;
    return symbol.includes(q) || name.includes(q) ? 1 : 0;
  }
  return [...symbols]
    .map((symbol) => ({ symbol, rank: score(symbol) }))
    .filter((item) => item.rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map((item) => item.symbol);
}
