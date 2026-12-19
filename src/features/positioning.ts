import type { DerivativePoint } from "@/lib/derivatives";

const minute = 60_000;
export function liquidationWindow(points: DerivativePoint[], minutes: 15 | 60 | 240) {
  const last = points.at(-1);
  if (!last) return null;
  const span = minutes === 240 ? 5 : 1;
  const start = last.time - minutes * minute;
  const buckets = Array.from({ length: minutes / span }, (_, i) => ({
    time: start + (i + 1) * span * minute,
    longs: 0,
    shorts: 0,
    observed: 0,
  }));
  const seen = new Set<number>();
  for (const p of points) {
    if (p.time <= start || p.time > last.time || p.time % minute !== 0 || seen.has(p.time)) continue;
    if (
      p.longs === null ||
      p.shorts === null ||
      !Number.isFinite(p.longs + p.shorts) ||
      p.longs < 0 ||
      p.shorts < 0
    )
      continue;
    const bucket = buckets[Math.floor((p.time - start - minute) / (span * minute))];
    bucket.observed++;
    bucket.longs += p.longs;
    bucket.shorts += p.shorts;
    seen.add(p.time);
  }
  const total = (key: "longs" | "shorts") => buckets.reduce((sum, b) => sum + b[key], 0);
  const longs = total("longs"),
    shorts = total("shorts");
  return {
    start,
    end: last.time,
    minutes,
    span,
    buckets,
    observed: seen.size,
    longs,
    shorts,
    peak: Math.max(...buckets.map((b) => Math.max(b.longs, b.shorts))),
  };
}

export function accountShares(ratio: number | null | undefined) {
  if (ratio == null || !Number.isFinite(ratio) || ratio < 0) return null;
  const long = Math.round(1000 * (ratio / (1 + ratio))) / 10;
  return { long, short: 100 - long };
}
