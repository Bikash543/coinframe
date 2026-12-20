import type { DerivativePoint } from "@/lib/derivatives";

const minute = 60_000;
// Compare like-for-like minute closes. A missing reference cannot stand in for zero.
export function interestChange(points: DerivativePoint[], latest: DerivativePoint | null) {
  if (!latest || latest.oi === null || !Number.isFinite(latest.oi) || latest.oi < 0) return null;
  const before = points.find((p) => p.time === latest.time - 60 * minute)?.oi;
  if (!before || before <= 0 || !Number.isFinite(before)) return null;
  const change = ((latest.oi - before) / before) * 100;
  return Number.isFinite(change) ? change : null;
}

export function liquidationWindow(points: DerivativePoint[], minutes: 15 | 60 | 240, through?: number) {
  const end = through ?? points.at(-1)?.time;
  if (!points.length || !end || !Number.isFinite(end) || end % minute !== 0) return null;
  const span = minutes === 240 ? 5 : 1;
  const start = end - minutes * minute;
  const buckets = Array.from({ length: minutes / span }, (_, i) => ({
    time: start + (i + 1) * span * minute,
    longs: 0,
    shorts: 0,
    observed: 0,
  }));
  const seen = new Set<number>();
  for (const p of points) {
    if (p.time <= start || p.time > end || p.time % minute !== 0 || seen.has(p.time)) continue;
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
    end,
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
