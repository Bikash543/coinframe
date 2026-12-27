import type { Quote } from "@/features/engine";

// The chart paints once per animation frame. Orders must see every observed
// price in order, including a stop crossing that reverses within that frame.
// Ticker timestamps can refer to a statistics update rather than a trade.
// Don't advance the execution clock for a repeated snapshot just ahead of
// the trades stream. A new price can be a brief stop touch, even within 1 ms.
export function preferTrade(trade: { time: number; price: number }, ticker: Quote) {
  return trade.time > ticker.asOf || (trade.price === ticker.price && ticker.asOf - trade.time < 1500);
}

type Listener = { symbols: ReadonlySet<string>; onPrice: (quote: Quote) => void };
const listeners = new Set<Listener>();
const observers = new Set<(symbols: ReadonlySet<string>) => void>();
let scheduled = false;

function updateSubscriptions() {
  if (scheduled) return;
  scheduled = true;
  // Coalesce cleanup and re-subscription when the paper account changes.
  queueMicrotask(() => {
    scheduled = false;
    const symbols = new Set<string>();
    for (const listener of listeners) for (const symbol of listener.symbols) symbols.add(symbol);
    for (const observe of observers) observe(symbols);
  });
}

export function watchPaperPrices(symbols: ReadonlySet<string>, onPrice: Listener["onPrice"]) {
  const listener = { symbols, onPrice };
  listeners.add(listener);
  updateSubscriptions();
  return () => {
    listeners.delete(listener);
    updateSubscriptions();
  };
}

export function observePaperSymbols(observe: (symbols: ReadonlySet<string>) => void) {
  observers.add(observe);
  updateSubscriptions();
  return () => {
    observers.delete(observe);
  };
}

export function publishPaperQuote(quote: Quote) {
  // A fill can replace the wallet's subscription synchronously. Do not
  // deliver the same print twice to the new subscription.
  if (!listeners.size) return;
  for (const listener of [...listeners]) if (listener.symbols.has(quote.symbol)) listener.onPrice(quote);
}
