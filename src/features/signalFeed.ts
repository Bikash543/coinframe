import { advanceWindow, reconciliationIntervals, verifiedTail } from "@/lib/signalWindow";
import { listed, SPOT_SOURCES, type Candle, type SpotSource } from "@/lib/market";
import { bybitInterest } from "@/lib/bybitPublic";
import { requestCandles } from "@/lib/binancePublic";
import { priorityFeed } from "../lib/priorityFeed.mjs";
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
  spotSource: SpotSource;
  bars: Candle[][];
  now: number;
  waiting: Period[];
  loadingOI: boolean;
  loadingDominance: boolean;
};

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
      spotSource: source,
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
    async function history(minutes: Period, exchange: SpotSource, request = signal) {
      const length = minutes * 60000;
      const end = started - (started % length);
      const key = exchange + "/" + symbol + "/" + minutes;
      const warm = cache.get(key);
      const saved = !force && warm?.end === end ? warm.data : undefined;
      let rows: Candle[] = saved ?? [];
      if (!saved) {
        const chart = !force && readChart?.(exchange, symbol, minutes, started);
        let closed = chart ? verifiedTail(chart, end, length) : undefined;
        let snapshot = end;
        const advance =
          !force &&
          warm &&
          warm.end + length === end &&
          end - warm.snapshot < reconciliationIntervals * length;
        if (!closed) {
          const download = (limit: number) =>
            requestCandles(
              "kind=candles&limit=" + limit + "&symbol=" + symbol + "&interval=" + minutes +
                (exchange === source ? "" : "&source=" + exchange),
              exchange, symbol, minutes, limit, request,
            );
          const item = await download(advance ? 4 : 120);
          if (!valid() || request.aborted) return;
          if (advance && item && warm) {
            closed = advanceWindow(warm.data, item, end, length);
            if (closed) snapshot = warm.snapshot;
            // Repair a changed or missing close, but respect outages and throttling.
            else rows = item.length >= 119 ? item : ((await download(120)) ?? []);
          } else rows = item ?? [];
          if (!valid() || request.aborted) return;
          closed ??= verifiedTail(rows, end, length);
        }
        if (closed) rows = closed;
        cache.delete(key);
        if (closed) {
          if (cache.size >= 30) cache.delete(cache.keys().next().value!);
          cache.set(key, { end, snapshot, data: closed });
        }
      }
      return rows;
    }

    async function prices() {
      const missing: Period[] = [];
      await Promise.all(periods.map(async (minutes, index) => {
        const rows = await history(minutes, source);
        if (!valid() || !rows) return;
        const length = minutes * 60000;
        const lastClosed = started - (started % length) - length;
        const recent = rows.at(-1)?.time === lastClosed / 1000 + length / 1000 ? rows.at(-2) : rows.at(-1);
        if (!recent || recent.time * 1000 !== lastClosed || recent.closed !== true) {
          missing.push(minutes);
          return;
        }
        emit({
          bars: state.bars.map((old, i) => (i === index ? rows : old)),
          waiting: state.waiting.filter((p) => p !== minutes),
        });
      }));
      if (!valid() || !missing.length) return;
      // Probe the missing period first. A partial alternate cannot be joined
      // to the primary series. Only switch after verifying all three closes.
      const controller = new AbortController();
      const request = AbortSignal.any([signal, controller.signal]);
      const backups = SPOT_SOURCES.filter((s) => s !== source && listed(symbol, s));
      const fallback = await priorityFeed<{ spotSource: SpotSource; bars: Candle[][] }>(
        backups.map((exchange) => async () => {
          if (!valid() || request.aborted) return null;
          const probe = missing[0];
          const checked = async (period: Period) => {
            const rows = await history(period, exchange, request);
            const span = period * 60000;
            return rows && verifiedTail(rows, started - (started % span), span);
          };
          const first = await checked(probe);
          if (!first || !valid() || request.aborted) return null;
          const bars = await Promise.all(periods.map((p) => p === probe ? first : checked(p)));
          if (!bars.every((row) => row !== undefined)) return null;
          return { spotSource: exchange, bars };
        }),
        (rows) => rows.find((r) => r !== null) ?? null,
        () => true,
        700,
        6200,
      );
      controller.abort();
      emit({ ...fallback, waiting: [] });
    }

    async function interest() {
      // Switching back to a coin can reuse a just-verified reading. A new
      // close, missing interval or manual refresh always requests fresh OI.
      const warm = interests.get(symbol);
      if (!force && warm?.window === window && started >= warm.at && started - warm.at < 15000) {
        emit({ loadingOI: false, context: { ...state.context, oi: warm.oi } });
        return;
      }
      // A complete Binance answer still wins. On eligible pairs the viewer
      // can also read Bybit while the regional server obtains its sources.
      // Keep one contract across every period and never splice different venues.
      const controller = new AbortController();
      const request = AbortSignal.any([signal, controller.signal]);
      const server = async () => {
        const res = await get<SignalContext>("/api/signals?symbol=" + symbol + "&part=oi", request, "high");
        return res?.symbol === symbol ? res.oi ?? null : null;
      };
      const coverage = (oi: SignalContext["oi"]) => oi ? periods.filter((minutes) => {
        const span = minutes * 60000;
        return oi.closedAt?.[minutes] === started - (started % span) && Number.isFinite(oi.change?.[minutes]);
      }).length : -1;
      const oi = await priorityFeed<NonNullable<SignalContext["oi"]>>(
        [server, () => bybitInterest(symbol, request)],
        ([primary, local]) => {
          const a = coverage(primary), b = coverage(local);
          return b > a || (b === a && primary?.source === "Gate" && local) ? local : primary;
        },
        (data) => coverage(data) === periods.length,
        180,
        5200,
      );
      controller.abort();
      if (!valid()) return;
      interests.delete(symbol);
      if (oi && coverage(oi) === periods.length) {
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
    await Promise.all([interest(), prices(), marketShare()]);
  };
}
