import type { SpotSource } from "./market";

export type FeedDelay = { median: number; p95: number; samples: number };
export type FeedDelays = Record<SpotSource, FeedDelay | null>;
type Sample = { at: number; delay: number };

// Recent exchange event -> browser arrival, before rendering. Do not use
// quote ages, snapshots, heartbeat times or the request RTT as a substitute.
export function createFeedTiming() {
  const samples: Record<SpotSource, Sample[]> = { Binance: [], Bybit: [], Gate: [] };
  let offset: number | undefined;

  function clear(source?: SpotSource) {
    if (source) samples[source].length = 0;
    else for (const group of Object.values(samples)) group.length = 0;
  }

  function read(source: SpotSource, now: number): FeedDelay | null {
    if (offset === undefined) return null;
    const rows = samples[source];
    while (rows.length && now - rows[0].at > 30000) rows.shift();
    if (rows.length < 3 || now < rows.at(-1)!.at || now - rows.at(-1)!.at >= 9000) return null;
    const sorted = rows.map((row) => row.delay).sort((a, b) => a - b);
    const n = sorted.length;
    const mid = (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2;
    if (mid + offset < 0) return null;
    return {
      median: Math.round(mid + offset),
      p95: Math.round(sorted[Math.ceil(0.95 * n) - 1] + offset),
      samples: n,
    };
  }

  return {
    clear,
    calibrate(value: number) {
      if (!Number.isFinite(value)) return;
      // Discard history if the OS wall clock changed between calibrations.
      if (offset !== undefined && Math.abs(value - offset) > 200) clear();
      offset = value;
    },
    record(source: SpotSource, at: number, stamp: unknown) {
      if (
        typeof stamp !== "number" ||
        !Number.isSafeInteger(stamp) ||
        stamp <= 0 ||
        stamp > at + 5000 ||
        at - stamp > 12000
      )
        return;
      const group = samples[source];
      if (group.length && at < group.at(-1)!.at) clear();
      group.push({ at, delay: at - stamp });
      if (group.length > 31) group.shift();
    },
    read,
  };
}
