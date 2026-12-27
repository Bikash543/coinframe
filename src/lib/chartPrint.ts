import type { Candle } from "./market";

export type Observed = { time: number; high: number; low: number };

// Keep the official volume and never manufacture a candle, move across a
// boundary or touch a confirmed bar. The tape remembers sub-frame wicks.
export function applyChartPrint(
  rows: Candle[],
  interval: number,
  price: number | undefined,
  asOf: number | undefined,
  observed?: Observed,
) {
  const last = rows.at(-1);
  if (
    !last ||
    last.closed === true ||
    !price ||
    !asOf ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isSafeInteger(asOf) ||
    (last.streamAsOf !== undefined && last.streamAsOf > asOf)
  )
    return rows;
  const start = Math.floor(asOf / (interval * 60000)) * interval * 60;
  if (start !== last.time) return rows;
  const range = observed?.time === start ? observed : last;
  const high = Math.max(range.high, last.high, price);
  const low = Math.min(range.low, last.low, price);
  if (last.close === price && high === last.high && low === last.low) return rows;
  const active = { ...last, close: price, high, low };
  return [...rows.slice(0, -1), active];
}
