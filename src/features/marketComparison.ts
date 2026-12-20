import type { Candle } from "@/lib/market";

export const spans = {
  "24h": { minutes: 15, count: 96 },
  "7D": { minutes: 60, count: 168 },
  "30D": { minutes: 240, count: 180 },
  "90D": { minutes: 1440, count: 90 },
};
export type Span = keyof typeof spans;
type Close = Pick<Candle, "time" | "close" | "closed">;

// Compare completed candles at identical UTC boundaries. A missing minute
// stays missing rather than borrowing the previous price or a different day.
export function compareMarkets(history: Record<string, Close[]>, span: Span, now: number) {
  const { minutes, count } = spans[span];
  const step = minutes * 60;
  const end = Math.floor(now / 1000 / step) * step;
  const times = Array.from({ length: count + 1 }, (_, i) => end - (count - i) * step);
  const lines = Object.entries(history).map(([symbol, candles]) => {
    const map = new Map<number, number>();
    for (const bar of candles) {
      if (
        bar?.closed === false ||
        !Number.isFinite(bar?.close) ||
        bar.close <= 0 ||
        !Number.isSafeInteger(bar.time) ||
        bar.time % step !== 0
      )
        continue;
      const at = bar.time + step;
      const previous = map.get(at);
      // Conflicting versions of a close are ambiguous regardless of response order.
      map.set(at, previous === undefined || previous === bar.close ? bar.close : NaN);
    }
    const prices = times.map((t) => {
      const v = map.get(t);
      return v !== undefined && Number.isFinite(v) ? v : null;
    });
    const start = prices[0];
    const values = prices.map((p) => (p !== null && start !== null ? (p / start - 1) * 100 : null));
    const valid = values.filter((n) => n !== null);
    const gaps = prices.length - valid.length;
    let peak = 0,
      worst = 0;
    // Peak-to-trough loss over confirmed closes. A gap could hide either extreme.
    if (!gaps)
      for (const value of prices) {
        if (value === null) continue;
        peak = Math.max(peak, value);
        worst = Math.min(worst, (value / peak - 1) * 100);
      }
    const change = values[count];
    return {
      symbol,
      prices,
      values,
      change,
      drawdown: gaps ? null : worst,
      high: !gaps ? Math.max(...valid) : null,
      low: !gaps ? Math.min(...valid) : null,
      gaps: prices.filter((n) => n === null).length,
    };
  });
  return { times, lines };
}

export function matchMarkets(
  term: string,
  available: string[],
  names: Record<string, string>,
  stars: string[] = [],
) {
  const text = term.trim().toUpperCase();
  const q = text.replace(/(?:\s*[/_-]?\s*USDT)$/, "") || text;
  function score(symbol: string) {
    if (!text) return stars.includes(symbol) ? 1 : 0;
    if (symbol === q) return 5;
    if (symbol.startsWith(q)) return 4;
    const name = names[symbol]?.toUpperCase() ?? "";
    if (name.startsWith(q)) return 3;
    return symbol.includes(q) || name.includes(q) ? 2 : 0;
  }
  return available
    .map((symbol) => ({ symbol, rank: score(symbol) }))
    .filter((item) => !text || item.rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map((item) => item.symbol);
}
