import type { Trade } from "@/lib/market";

export const sampleSizes = [50, 100, 300] as const;
export type SampleSize = (typeof sampleSizes)[number];
export type DeltaPoint = { time: number; value: number; delta: number };

// Exchange IDs order simultaneous fills. Keep their integer strings intact, even
// when a venue supplies a larger ID than JavaScript can represent exactly.
function newest(a: Trade, b: Trade) {
  if (a.time !== b.time) return b.time - a.time;
  const x = a.id.slice(a.id.lastIndexOf("-") + 1);
  const y = b.id.slice(b.id.lastIndexOf("-") + 1);
  if (!/^\d+$/.test(x) || !/^\d+$/.test(y)) return 0;
  return y.length - x.length || (x < y ? 1 : x > y ? -1 : 0);
}

export function volumeDelta(trades: Trade[], symbol: string, size: SampleSize, now: number) {
  if (!Number.isFinite(now) || now <= 0 || !sampleSizes.includes(size)) return null;
  const sample = trades
    .filter((t) => {
      if (t.symbol !== symbol || !t.id || (t.side !== "buy" && t.side !== "sell")) return false;
      const amount = t.price * t.qty;
      return (
        t.time > 0 &&
        t.time <= now + 5000 &&
        Number.isSafeInteger(t.time) &&
        t.price > 0 &&
        t.qty > 0 &&
        amount > 0 &&
        Number.isFinite(amount)
      );
    })
    .sort(newest);
  const seen = new Set<string>();
  const latest: Trade[] = [];
  for (const t of sample) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    latest.push(t);
    if (latest.length === size) break;
  }
  if (!latest.length) return null;

  // Always restart at zero for the selected window. Every x step is one
  // observed trade, independent of the elapsed time between prints.
  let buys = 0,
    sells = 0;
  const points: DeltaPoint[] = [];
  for (let i = latest.length - 1; i >= 0; i--) {
    const t = latest[i];
    const amount = t.price * t.qty;
    const value = t.side === "buy" ? amount : -amount;
    if (value > 0) buys += amount;
    else sells += amount;
    const net = buys - sells;
    const delta = Math.abs(net) <= Number.EPSILON * (buys + sells) * 8 ? 0 : net;
    points.push({ time: t.time, value, delta });
  }
  if (!Number.isFinite(buys + sells)) return null;
  const last = points[points.length - 1];
  return {
    points,
    buys,
    sells,
    delta: last.delta,
    start: points[0].time,
    end: last.time,
    stale: now - last.time > 90_000,
  };
}
