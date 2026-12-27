import type { Candle } from "@/lib/market";
import { compareMarkets, spans, type Span } from "./marketComparison";

type Close = Pick<Candle, "time" | "close" | "closed">;
type Entry = {
  end: number;
  through: number;
  rows: Close[];
  failed: boolean;
  retryAt: number;
  delay: number;
  blockedUntil: number;
};
export type CompareSnapshot = {
  history: ReadonlyMap<string, Entry>;
  pending: Set<string>;
  at: number;
  offline: boolean;
};
const id = (span: Span, symbol: string) => span + ":" + symbol;

// Re-align by timestamp even while requests are pending. After a rollover the
// new close stays empty until confirmed and old extremes no longer apply.
export function comparisonView(snapshot: CompareSnapshot | undefined, markets: string[], span: Span) {
  const entries = markets.map((symbol) => snapshot?.history.get(id(span, symbol)));
  const rows = Object.fromEntries(markets.map((symbol, i) => [symbol, entries[i]?.rows ?? []]));
  const data = compareMarkets(rows, span, snapshot?.at ?? 0);
  const offline = !!snapshot?.offline;
  const busy =
    !offline && markets.some((symbol, i) => !entries[i] || snapshot?.pending.has(id(span, symbol)));
  const failures = markets.filter((_, i) => entries[i]?.failed);
  const canRefresh = entries.some((item) => item && item.blockedUntil <= (snapshot?.at ?? 0));
  const canRetry = entries.some((item) => item?.delay && item.blockedUntil <= (snapshot?.at ?? 0));
  return { data, offline, busy, failures, canRefresh, canRetry };
}

function retryAfter(response: Response) {
  const value = response.headers.get("Retry-After");
  if (!value) return 0;
  return /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value) || 0;
}

export function createCompareFeed(report: (snapshot: CompareSnapshot) => void) {
  const history = new Map<string, Entry>();
  const pending = new Map<string, { end: number; controller: AbortController }>();
  let selection: { markets: string[]; span: Span } | undefined;
  let timer: ReturnType<typeof setTimeout>;

  async function load(symbol: string, span: Span, end: number) {
    const key = id(span, symbol);
    const old = history.get(key);
    const { minutes, count } = spans[span];
    const period = minutes * 60_000;
    // A complete preceding window and a provisional final close both need
    // only the latest bars. Earlier gaps require a full snapshot.
    let through = old?.through ?? 0;
    const tail = through === end - period;
    const limit = tail ? 4 : count < 120 ? 120 : 720;
    const controller = new AbortController();
    pending.set(key, { end, controller });
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    let rows = old?.rows ?? [];
    let complete = false;
    let failed = false;
    let blockedUntil = 0;
    try {
      const response = await fetch(
        "/api/markets?kind=candles&symbol=" +
          encodeURIComponent(symbol) +
          "&interval=" +
          minutes +
          (limit === 720 ? "" : "&limit=" + limit),
        { signal },
      );
      if (!response.ok) {
        blockedUntil = retryAfter(response);
        throw Error();
      }
      const body = await response.json();
      if (
        body?.symbol !== symbol ||
        body.interval !== minutes ||
        !Array.isArray(body.candles) ||
        body.candles.length > limit
      )
        throw Error();
      // The live endpoint must explicitly confirm each close. Never save a
      // provisional bar that might otherwise age into a later window.
      const closed = body.candles.filter((bar: Candle) => bar?.closed === true);
      const input = tail ? rows.concat(closed) : closed;
      const {
        times,
        lines: [line],
      } = compareMarkets({ [symbol]: input }, span, end);
      if (!line.prices.some((price) => price !== null)) throw Error();
      complete = line.gaps === 0;
      if (through === end && !complete) throw Error();
      const lastMissing = line.gaps === 1 && line.prices.at(-1) === null;
      through = complete ? end : lastMissing ? end - period : 0;
      rows = line.prices.flatMap((close, i) =>
        close === null ? [] : [{ time: times[i] - minutes * 60, close, closed: true }],
      );
    } catch {
      failed = true;
    }
    if (controller.signal.aborted) return;
    pending.delete(key);
    const delay = complete ? 0 : Math.min((old?.delay || 7_500) * 2, 300_000);
    history.set(key, { rows, end, through, failed, delay, blockedUntil, retryAt: Date.now() + delay });
    check();
  }

  function check(force: "all" | "retry" | null = null) {
    if (!selection) return;
    clearTimeout(timer);
    const { markets, span } = selection;
    const at = Date.now();
    const period = spans[span].minutes * 60_000;
    const end = at - (at % period);
    const wanted = new Set(markets.map((symbol) => id(span, symbol)));
    const offline = navigator.onLine === false;
    const paused = document.hidden || offline;
    for (const [key, request] of pending) {
      if (!paused && wanted.has(key) && request.end === end) continue;
      request.controller.abort();
      pending.delete(key);
    }
    let next = end + period;
    if (!paused) {
      for (const symbol of markets) {
        const key = id(span, symbol);
        if (pending.has(key)) continue;
        const item = history.get(key);
        if (item) {
          if (item.end === end && !item.delay && force !== "all") continue;
          const due = Math.max(item.blockedUntil, force || item.end !== end ? 0 : item.retryAt);
          if (due > at) {
            next = Math.min(next, due);
            continue;
          }
        }
        void load(symbol, span, end);
      }
    }
    // Keep the visible window aligned offline without issuing any requests.
    if (!document.hidden) timer = setTimeout(resume, next - at);
    for (const key of history.keys()) {
      if (history.size <= 32) break;
      if (!wanted.has(key)) history.delete(key);
    }
    report({ at, history: new Map(history), pending: new Set(pending.keys()), offline });
  }

  function resume() {
    check();
  }
  return {
    select(markets: string[], span: Span) {
      const current = { markets, span };
      selection = current;
      document.addEventListener("visibilitychange", resume);
      window.addEventListener("online", resume);
      window.addEventListener("offline", resume);
      queueMicrotask(() => {
        if (selection === current) check();
      });
    },
    refresh: () => check("all"),
    retry: () => check("retry"),
    stop() {
      selection = undefined;
      clearTimeout(timer);
      for (const request of pending.values()) request.controller.abort();
      pending.clear();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    },
  };
}
