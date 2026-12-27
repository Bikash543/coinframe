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

function summarize(sample: Trade[], size: SampleSize, cutoff = Infinity) {
  const seen = new Set<string>();
  const latest: Trade[] = [];
  for (const t of sample) {
    if (t.time > cutoff || seen.has(t.id)) continue;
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
  };
}

// The clock advances independently of the trade tape. Reuse the same points
// until a new tape arrives or a future-dated trade enters the allowed window.
export function prepareVolumeDelta(trades: Trade[], symbol: string, size: SampleSize) {
  const sample = trades
    .filter((t) => {
      if (
        t?.symbol !== symbol ||
        typeof t.id !== "string" ||
        !t.id.trim() ||
        (t.side !== "buy" && t.side !== "sell") ||
        !Number.isSafeInteger(t.time) ||
        t.time <= 0 ||
        t.time > 8.64e15 ||
        !Number.isFinite(t.price) ||
        !Number.isFinite(t.qty) ||
        t.price <= 0 ||
        t.qty <= 0
      )
        return false;
      const amount = t.price * t.qty;
      return amount > 0 && Number.isFinite(amount);
    })
    .sort(newest);
  const totals = summarize(sample, size);
  return (now: number) => {
    if (!Number.isFinite(now) || now <= 0 || !sampleSizes.includes(size) || !sample.length) return null;
    const cutoff = now + 5000;
    const data = sample[0].time <= cutoff ? totals : summarize(sample, size, cutoff);
    return data && { ...data, stale: now - data.end > 90_000 };
  };
}

export function volumeDelta(trades: Trade[], symbol: string, size: SampleSize, now: number) {
  return prepareVolumeDelta(trades, symbol, size)(now);
}

export function tradeAge(time: number, now: number) {
  const seconds = Math.floor((now - time) / 1000);
  if (seconds <= 0) return "just now";
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s ago";
  if (seconds < 86400)
    return Math.floor(seconds / 3600) + "h " + (Math.floor(seconds / 60) % 60) + "m ago";
  return Math.floor(seconds / 86400) + "d ago";
}
