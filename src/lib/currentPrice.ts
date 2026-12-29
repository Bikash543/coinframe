import type { Observed } from "./chartPrint";
import type { SpotSource } from "./market";

export type PricePrint = { symbol: string; price: number; asOf: number };
type CurrentPrint = PricePrint & { bounds?: ReadonlyMap<number, Observed> };
type Listener = () => void;

// The selected price can change many times between two market table renders.
// Keep only the newest print for this selection at each exchange. Consumers of
// the order engine receive all primary prints separately, before rendering.
export function createCurrentPrice() {
  const quotes = new Map<SpotSource, CurrentPrint>();
  const listeners = new Set<Listener>();
  const fast = new Set<Listener>();
  const scoped: Record<SpotSource, Set<Listener>> = {
    Binance: new Set(),
    Bybit: new Set(),
    Gate: new Set(),
  };
  // A standby exchange or a same-price update must never use up the active
  // price's immediate notification. Coalesce bursts per venue, not per tab.
  const leading = new Set<SpotSource>();
  const queued = new Set<SpotSource>();
  const trailing = new Set<SpotSource>();
  let frame: number | undefined;
  let generation = 0;

  function flash(source: SpotSource) {
    for (const listener of scoped[source]) listener();
    for (const listener of fast) listener();
  }
  function notify() {
    frame = undefined;
    leading.clear();
    for (const source of trailing) flash(source);
    trailing.clear();
    for (const listener of listeners) listener();
  }
  return {
    subscribePrice(listener: Listener, source?: SpotSource) {
      const target = source ? scoped[source] : fast;
      target.add(listener);
      return () => {
        target.delete(listener);
      };
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get(source: SpotSource, symbol: string) {
      const current = quotes.get(source);
      return current?.symbol === symbol ? current : null;
    },
    put(source: SpotSource, quote: PricePrint, ranges?: Record<string, Observed>) {
      const last = quotes.get(source);
      if (
        last?.symbol === quote.symbol &&
        (last.asOf > quote.asOf || (last.asOf === quote.asOf && last.price === quote.price))
      )
        return;
      // Range entries are replaced, never mutated. Retain this symbol's
      // five bounds only, including touches between consecutive paints.
      if (ranges) {
        const bounds = new Map<number, Observed>();
        for (const minutes of [5, 15, 60, 240, 1440]) {
          const item = ranges[quote.symbol + "-" + minutes];
          if (item) bounds.set(minutes, item);
        }
        quotes.set(source, { ...quote, bounds });
      } else quotes.set(source, quote);
      const watched = fast.size > 0 || scoped[source].size > 0;
      if (document.hidden || !(watched || listeners.size)) return;
      if (frame === undefined) frame = requestAnimationFrame(notify);
      if (!watched || queued.has(source)) return;
      if (last?.price === quote.price || leading.has(source)) {
        trailing.add(source);
        return;
      }
      const batch = generation;
      leading.add(source);
      queued.add(source);
      trailing.delete(source);
      queueMicrotask(() => {
        if (batch !== generation) return;
        queued.delete(source);
        if (!document.hidden) flash(source);
      });
    },
    reset() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (!quotes.size) return;
      generation++;
      frame = undefined;
      leading.clear();
      queued.clear();
      trailing.clear();
      const sources = [...quotes.keys()];
      quotes.clear();
      for (const source of sources) for (const listener of scoped[source]) listener();
      for (const listener of fast) listener();
      for (const listener of listeners) listener();
    },
  };
}

export type CurrentPrice = ReturnType<typeof createCurrentPrice>;
