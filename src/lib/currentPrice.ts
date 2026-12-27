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
  // Notify price/last-bar consumers immediately on a new price after idle.
  // Coalesce a burst into a single trailing frame. Execution is separate.
  let frame: number | undefined;
  let trailing = false;
  let immediate = false;
  let generation = 0;
  function flash() {
    for (const listener of fast) listener();
  }
  function notify() {
    frame = undefined;
    if (trailing) flash();
    trailing = false;
    for (const listener of listeners) listener();
  }
  return {
    subscribePrice(listener: Listener) {
      fast.add(listener);
      return () => { fast.delete(listener); };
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
      if (!(listeners.size || fast.size) || document.hidden) return;
      if (frame === undefined) {
        frame = requestAnimationFrame(notify);
        if (fast.size && last?.price !== quote.price) {
          const batch = generation;
          immediate = true;
          queueMicrotask(() => {
            if (batch !== generation) return;
            immediate = false;
            if (!document.hidden) flash();
          });
        } else trailing = fast.size > 0;
      } else if (!immediate) trailing = fast.size > 0;
    },
    reset() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (!quotes.size) return;
      generation++;
      immediate = false;
      trailing = true;
      quotes.clear();
      notify();
    },
  };
}

export type CurrentPrice = ReturnType<typeof createCurrentPrice>;
