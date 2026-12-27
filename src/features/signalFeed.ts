import { advanceWindow, reconciliationIntervals, verifiedTail } from "@/lib/signalWindow";
import type { Candle, SpotSource } from "@/lib/market";
import type { dominance, preferredInterest } from "@/lib/signalSources";

export const periods = [5, 15, 60] as const;
export type Period = (typeof periods)[number];
export type SignalContext = {
  symbol: string;
  oi: Awaited<ReturnType<typeof preferredInterest>>;
  dominance: Awaited<ReturnType<typeof dominance>>;
};
export type SignalProgress = {
  context: SignalContext;
  bars: Candle[][];
  now: number;
  waiting: Period[];
  loadingOI: boolean;
  loadingDominance: boolean;
};
type Bars = { symbol: string; interval: number; source?: SpotSource; candles: Candle[] };

async function get<T>(url: string, signal: AbortSignal, priority: RequestPriority): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      priority,
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const periodMs = 300000;
export function signalBoundary(now: number) {
  return now - (now % periodMs);
}

type ReadChart = (
  source: SpotSource,
  symbol: string,
  minutes: Period,
  now: number,
) => Candle[] | undefined;

// Use complete windows directly until the next close. A single new
// interval may extend the window after the exchange confirms the overlap.
export function signalFeed(readChart?: ReadChart) {
  const cache = new Map<string, { end: number; snapshot: number; data: Candle[] }>();
  const interests = new Map<
    string,
    { window: number; at: number; oi: NonNullable<SignalContext["oi"]> }
  >();
  let share: SignalContext["dominance"] = null,
    shareUntil = 0;
  return async function load(
    symbol: string,
    source: SpotSource,
    signal: AbortSignal,
    publish: (value: SignalProgress) => void,
    force = false,
  ) {
    const started = Date.now();
    const window = signalBoundary(started);
    let state: SignalProgress = {
      context: { symbol, oi: null, dominance: null },
      bars: periods.map(() => []),
      now: started,
      waiting: [...periods],
      loadingOI: true,
      loadingDominance: true,
    };
    function valid() {
      return !signal.aborted && signalBoundary(Date.now()) === window;
    }
    function emit(patch: Partial<SignalProgress>) {
      if (!valid()) return;
      state = { ...state, ...patch, now: Date.now() };
      publish(state);
    }
    async function history(minutes: Period, index: number) {
      const length = minutes * 60000;
      const end = started - (started % length);
      const key = source + "/" + symbol + "/" + minutes;
      const warm = cache.get(key);
      const saved = !force && warm?.end === end ? warm.data : undefined;
      let rows: Candle[] = saved ?? [];
      if (!saved) {
        const chart = !force && readChart?.(source, symbol, minutes, started);
        let closed = chart ? verifiedTail(chart, end, length) : undefined;
        let snapshot = end;
        const advance =
          !force &&
          warm &&
          warm.end + length === end &&
          end - warm.snapshot < reconciliationIntervals * length;
        if (!closed) {
          const download = async (limit: number) => {
            const item = await get<Bars>(
              "/api/markets?kind=candles&limit=" + limit + "&symbol=" + symbol + "&interval=" + minutes,
              signal,
              "high",
            );
            if (
              item?.symbol === symbol &&
              item.interval === minutes &&
              (!item.source || item.source === source) &&
              Array.isArray(item.candles)
            )
              return item.candles;
          };
          const item = await download(advance ? 4 : 120);
          if (!valid()) return;
          if (advance && item && warm) {
            closed = advanceWindow(warm.data, item, end, length);
            if (closed) snapshot = warm.snapshot;
            // Repair a changed or missing close, but respect outages and throttling.
            else rows = item.length >= 119 ? item : ((await download(120)) ?? []);
          } else rows = item ?? [];
          if (!valid()) return;
          closed ??= verifiedTail(rows, end, length);
        }
        if (closed) rows = closed;
        cache.delete(key);
        if (closed) {
          if (cache.size >= 30) cache.delete(cache.keys().next().value!);
          cache.set(key, { end, snapshot, data: closed });
        }
      }
      emit({
        bars: state.bars.map((old, i) => (i === index ? rows : old)),
        waiting: state.waiting.filter((p) => p !== minutes),
      });
    }
    async function interest() {
      // Switching back to a coin can reuse a just-verified reading. A new
      // close, missing interval or manual refresh always requests fresh OI.
      const warm = interests.get(symbol);
      if (!force && warm?.window === window && started >= warm.at && started - warm.at < 15000) {
        emit({ loadingOI: false, context: { ...state.context, oi: warm.oi } });
        return;
      }
      const res = await get<SignalContext>("/api/signals?symbol=" + symbol + "&part=oi", signal, "high");
      if (!valid()) return;
      const oi = res?.symbol === symbol ? (res.oi ?? null) : null;
      interests.delete(symbol);
      if (
        oi &&
        periods.every((minutes) => {
          const length = minutes * 60000;
          return (
            oi.closedAt?.[minutes] === started - (started % length) &&
            Number.isFinite(oi.change?.[minutes])
          );
        })
      ) {
        if (interests.size >= 10) interests.delete(interests.keys().next().value!);
        interests.set(symbol, { window, at: started, oi });
      }
      emit({ loadingOI: false, context: { ...state.context, oi } });
    }
    async function marketShare() {
      if (
        force ||
        !share ||
        started >= shareUntil ||
        started - share.asOf >= 900000 ||
        share.asOf > started + 60000
      ) {
        const res = await get<SignalContext>("/api/signals?part=dominance", signal, "low");
        if (!valid()) return;
        share = res?.dominance ?? null;
        shareUntil = Date.now() + 60000;
      }
      emit({ loadingDominance: false, context: { ...state.context, dominance: share } });
    }
    if (!valid()) return;
    await Promise.all([interest(), ...periods.map(history), marketShare()]);
  };
}
