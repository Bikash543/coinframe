import type { Candle } from "@/lib/market";

export const outcomeKey = "coinframe.signalOutcomes.v1";

type Minutes = 5 | 15 | 60;

export type OutcomeSample = {
  symbol: string;
  minutes: Minutes;
  closedAt: number; // Signal candle's close, in milliseconds.
  readonly side: "up" | "down";
  bps: number | null; // Signed return before fees. Null for pending or expired signals.
  // Older browser records only contain the fields above.
  version?: 1 | 2;
  observedAt?: number; // First view in milliseconds, before the delayed entry.
  status?: "pending" | "completed" | "expired";
  expiryReason?: "history-window";
};

type Observation = {
  symbol: string;
  minutes: Minutes;
  closedAt: number;
  side: "up" | "down" | "wait";
  bars: readonly Candle[];
  now: number;
};

const limit = 300;
const closedHistory = 119; // The live feed requests 120 candles including the open one.
const entryDelay = 1;
const hold = 3;
const roundTripBps = 10;

function validBoundary(minutes: Minutes, closedAt: number) {
  return (
    [5, 15, 60].includes(minutes) &&
    Number.isSafeInteger(closedAt) &&
    closedAt > 0 &&
    closedAt % (minutes * 60_000) === 0
  );
}

function validKey({ symbol, minutes, closedAt }: OutcomeSample | Observation) {
  return typeof symbol === "string" && /^[A-Z0-9]{1,24}$/.test(symbol) && validBoundary(minutes, closedAt);
}

function validView(time: number, closedAt: number, minutes: Minutes) {
  return Number.isSafeInteger(time) && time >= closedAt && time - closedAt < minutes * 60_000;
}

function isDirection(side: unknown): side is OutcomeSample["side"] {
  return side === "up" || side === "down";
}

function isPending(row: OutcomeSample) {
  return row.bps === null && row.status !== "expired";
}

function overlaps(a: OutcomeSample, b: OutcomeSample) {
  return (
    a.symbol === b.symbol &&
    a.minutes === b.minutes &&
    Math.abs(a.closedAt - b.closedAt) < hold * a.minutes * 60_000
  );
}

// One observation per holding period, even across versions or a change of direction.
function append(samples: OutcomeSample[], row: OutcomeSample) {
  if (samples.some((sample) => overlaps(sample, row))) return;
  if (samples.length === limit) {
    const settled = samples.findIndex((sample) => !isPending(sample));
    if (settled < 0) return; // Preserve existing pending signals until a slot opens.
    samples.splice(settled, 1);
  }
  samples.push(row);
}

export function readOutcomes(raw: string | null): OutcomeSample[] {
  if (!raw) return [];
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    const samples: OutcomeSample[] = [];
    for (const row of rows) {
      if (
        !row ||
        !validKey(row) ||
        !isDirection(row.side) ||
        (row.bps !== null && !Number.isFinite(row.bps))
      )
        continue;
      const { symbol, minutes, closedAt, side, bps, version, observedAt, status, expiryReason } = row;
      if (version !== undefined && version !== 1 && version !== 2) continue;
      if (observedAt !== undefined && !validView(observedAt, closedAt, minutes)) continue;
      if (status === "expired") {
        if (bps !== null || expiryReason !== "history-window") continue;
      } else {
        if (expiryReason !== undefined) continue;
        if ((version === 2 || status !== undefined) && status !== (bps === null ? "pending" : "completed"))
          continue;
      }
      const sample: OutcomeSample = { symbol, minutes, closedAt, side, bps };
      if (version !== undefined) sample.version = version;
      if (observedAt !== undefined) sample.observedAt = observedAt;
      if (status !== undefined) sample.status = status;
      if (expiryReason !== undefined) sample.expiryReason = expiryReason;
      append(samples, sample);
    }
    return samples;
  } catch {
    return [];
  }
}

function complete(bar: Candle, time: number) {
  return (
    bar?.time === time &&
    (bar.closed === undefined || bar.closed === true) &&
    [bar.low, bar.open, bar.close, bar.high, bar.volume].every(Number.isFinite) &&
    bar.low > 0 &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.high >= Math.max(bar.open, bar.close) &&
    bar.volume >= 0
  );
}

// Both live scoring and archive replay skip the candle already open at observation.
// Use the first timestamp to index contiguous bars in constant time, then verify
// all three exact timestamps so a hole or a duplicate cannot shift the trade.
export function delayedGrossBps(
  bars: readonly Candle[],
  closedAt: number,
  minutes: Minutes,
  side: OutcomeSample["side"],
): number | null {
  if (!Array.isArray(bars) || !validBoundary(minutes, closedAt) || !isDirection(side)) return null;
  const first = bars[0]?.time;
  if (!Number.isSafeInteger(first)) return null;
  const step = minutes * 60;
  const entryTime = closedAt / 1000 + entryDelay * step;
  const entry = (entryTime - first) / step;
  if (!Number.isInteger(entry) || entry < 0 || entry + hold > bars.length) return null;
  for (let i = 0; i < hold; i++) {
    if (!complete(bars[entry + i], entryTime + i * step)) return null;
  }
  const move = bars[entry + hold - 1].close / bars[entry].open - 1;
  const bps = move * (side === "up" ? 10_000 : -10_000);
  return Number.isFinite(bps) ? bps : null;
}

export function trackOutcomes(samples: OutcomeSample[], input: Observation): OutcomeSample[] {
  if (!input || !validKey(input)) return samples;
  const { symbol, minutes, closedAt, side, bars, now } = input;
  const step = minutes * 60_000;
  if (
    !validView(now, closedAt, minutes) ||
    !Array.isArray(bars) ||
    (side !== "wait" && !isDirection(side))
  )
    return samples;
  const end = bars.length - Number(bars.at(-1)?.time === closedAt / 1000);
  const rows = bars.slice(Math.max(0, end - closedHistory), end);
  const start = closedAt - rows.length * step;
  if (!rows.length) return samples;
  for (const [i, bar] of rows.entries()) {
    if (!complete(bar, (start + i * step) / 1000)) return samples;
  }

  const next = samples.map((sample): OutcomeSample => {
    if (!isPending(sample)) return sample;
    // At age 120, the entry is still the first of 119 closed bars. Count
    // whole intervals on the sample's own clock regardless of refresh order.
    const age = Math.floor((now - sample.closedAt) / (sample.minutes * 60_000));
    if (age > closedHistory + entryDelay) {
      return { ...sample, status: "expired", expiryReason: "history-window" };
    }
    if (sample.symbol !== symbol || sample.minutes !== minutes || age < hold + entryDelay) return sample;
    const bps = delayedGrossBps(rows, sample.closedAt, minutes, sample.side);
    return bps === null ? sample : { ...sample, status: "completed", bps };
  });
  if (isDirection(side)) {
    append(next, {
      symbol,
      minutes,
      closedAt,
      side,
      bps: null,
      version: 2,
      observedAt: now,
      status: "pending",
    });
  }
  if (next.length === samples.length && next.every((row, i) => row === samples[i])) return samples;
  return next;
}

export function summarizeOutcomes(samples: OutcomeSample[], minutes: Minutes) {
  const totals = { count: 0, hits: 0, netHits: 0, pending: 0, expired: 0 };
  for (const row of samples) {
    if (row.minutes !== minutes) continue;
    if (row.status === "expired") totals.expired++;
    else if (row.bps === null) totals.pending++;
    else if (Number.isFinite(row.bps)) {
      totals.count++;
      if (row.bps > 0) totals.hits++;
      if (row.bps - roundTripBps > 1e-8) totals.netHits++;
    }
  }
  return totals;
}
