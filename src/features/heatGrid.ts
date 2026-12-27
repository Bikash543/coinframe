import type { DepthBook } from "@/lib/depth";

// Match the sampling interval without hiding a symbol or availability change.
export function sameBookSecond(a: DepthBook | null, b: DepthBook | null) {
  if (!a || !b) return a === b;
  return a.symbol === b.symbol && Math.floor(a.time / 1000) === Math.floor(b.time / 1000);
}

// Keep one observed snapshot per second. Empty seconds stay empty after a
// suspended tab or a reconnect. Never copy today's book into earlier columns.
export function keepBook(history: DepthBook[], book: DepthBook) {
  const latest = history.at(-1);
  if (!latest || latest.symbol !== book.symbol) return [book];
  const second = Math.floor(book.time / 1000);
  if (second <= Math.floor(latest.time / 1000)) return history;
  return [...history.filter((s) => Math.floor(s.time / 1000) > second - 300), book];
}
export type Cell = { bid: number; ask: number };
export function heatGrid(history: DepthBook[], levels: number, seconds: number, rows = 40) {
  const last = history.at(-1);
  if (!last || !last.bids.length || !last.asks.length) return null;
  const end = Math.floor(last.time / 1000);
  const visible = history.filter(
    (b) => b.symbol === last.symbol && Math.floor(b.time / 1000) > end - seconds,
  );
  const first = Math.floor(visible[0].time / 1000);
  const start = Math.min(first, end - 4);
  let low = Infinity,
    high = -Infinity;
  for (const book of visible) {
    low = Math.min(low, book.bids[Math.min(levels, book.bids.length) - 1][0]);
    high = Math.max(high, book.asks[Math.min(levels, book.asks.length) - 1][0]);
  }
  if (!(high > low)) return null;
  const step = (high - low) / (rows - 1);
  const top = high + step / 2;
  const columnCount = end - start + 1;
  const columns = Array.from(
    { length: columnCount },
    () => null as { cells: Cell[]; mid: number; time: number } | null,
  );
  let peak = 0;
  for (const book of visible) {
    const cells = Array.from({ length: rows }, () => ({ bid: 0, ask: 0 }));
    for (const side of ["bid", "ask"] as const) {
      const orders = side === "bid" ? book.bids : book.asks;
      const count = Math.min(levels, orders.length);
      for (let i = 0; i < count; i++) {
        const [p, q] = orders[i];
        const row = Math.min(rows - 1, Math.max(0, Math.floor((top - p) / step)));
        cells[row][side] += p * q;
        peak = Math.max(peak, cells[row][side]);
      }
    }
    columns[Math.floor(book.time / 1000) - start] = {
      cells,
      mid: (book.bids[0][0] + book.asks[0][0]) / 2,
      time: book.time,
    };
  }
  return { rows, columns, top, step, peak, start, end };
}

// Exchange tick sizes can be smaller than the standard chart precision.
const smallPrice = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });
const regularPrice = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 12,
});
export function levelPrice(value: number) {
  return (value >= 1 ? regularPrice : smallPrice).format(value);
}

// Grid rows are calculated price ranges. Round their labels to the row spacing.
const binFormats = new Map<number, Intl.NumberFormat>();
export function binPrice(value: number, step: number) {
  const digits = Math.min(12, Math.max(value >= 1 ? 2 : 0, -Math.floor(Math.log10(step))));
  let format = binFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    binFormats.set(digits, format);
  }
  return format.format(value);
}
