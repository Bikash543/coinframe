import type { DepthBook } from "@/lib/depth";

// The feed supplies valid, nonempty snapshots in best-price-first order.
function summarize(rows: DepthBook["bids"], levels: number) {
  let total = 0;
  let wall = { price: rows[0][0], value: 0 };
  for (const [price, quantity] of rows.slice(0, levels)) {
    const value = price * quantity;
    total += value;
    if (value > wall.value) wall = { price, value };
  }
  return { total, wall };
}

export function liquidity(book: DepthBook, levels: number) {
  if (![5, 10, 20].includes(levels)) throw Error("Select 5, 10 or 20 price levels.");
  const bid = book.bids[0][0];
  const ask = book.asks[0][0];
  const mid = (ask + bid) / 2;
  const spread = ask - bid;
  const bids = summarize(book.bids, levels);
  const asks = summarize(book.asks, levels);
  return {
    mid,
    spread,
    spreadBps: (spread / mid) * 10000,
    bidValue: bids.total,
    askValue: asks.total,
    bidShare: (bids.total / (bids.total + asks.total)) * 100,
    bidWall: bids.wall,
    askWall: asks.wall,
  };
}

// Both directions specify a gross USDT amount. Buy from asks, sell into bids.
// Stop at the selected depth rather than extrapolating prices outside the book.
export function estimateFill(book: DepthBook, side: "buy" | "sell", notional: number, levels: number) {
  if (!Number.isFinite(notional) || notional <= 0 || ![5, 10, 20].includes(levels)) return null;
  const rows = side === "buy" ? book.asks : book.bids;
  const best = rows[0][0];
  let spent = 0;
  let quantity = 0;
  for (const [price, available] of rows.slice(0, levels)) {
    const next = spent + price * available;
    // An exact fill can differ by a few floating-point units after summation.
    if (next >= notional || notional - next <= Number.EPSILON * notional * levels) {
      quantity += Math.min(available, (notional - spent) / price);
      if (!Number.isFinite(quantity) || quantity <= 0) return null;
      const average = spent === 0 ? best : notional / quantity;
      const cost = side === "buy" ? average - best : best - average;
      return { average, slippageBps: (Math.max(0, cost) / best) * 10000, quantity };
    }
    quantity += available;
    spent = next;
  }
  return null;
}
