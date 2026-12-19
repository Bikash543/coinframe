import type { Candle } from "./market";

// A short refresh must overlap the current chart and cover its entire tail.
// Fall back to a new snapshot after sleep or if a provider returns a gap.
export function extendChart(previous: Candle[], tail: Candle[], interval: number): Candle[] | null {
  const first = tail[0]?.time;
  const last = previous.at(-1)?.time;
  if (!Number.isFinite(first) || last === undefined || first > last || tail.at(-1)!.time < last)
    return null;
  const start = previous.findIndex((bar) => bar.time === first);
  if (start < 0 || tail.some((bar, i) => bar.time !== first + i * interval * 60)) return null;
  return previous.slice(0, start).concat(tail).slice(-720);
}
