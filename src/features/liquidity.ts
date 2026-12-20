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

// The exchange sends at most 20 levels per side, best first. If all 20 fit
// inside the band the observed total is a lower bound on nearby liquidity.
function nearby(rows: DepthBook["bids"], mid: number) {
  let value = 0;
  let count = 0;
  const radius = mid * (0.001 + 4 * Number.EPSILON);
  for (const [price, quantity] of rows) {
    if (count === 20 || Math.abs(price - mid) > radius) break;
    value += price * quantity;
    count++;
  }
  return { value, limited: count === 20 };
}

// A local rule of thumb for quoted USDT depth and spread, not a fill guarantee.
export function liquiditySnapshot(book: DepthBook) {
  const bid = book.bids[0][0];
  const ask = book.asks[0][0];
  const mid = (bid + ask) / 2;
  const spreadBps = ((ask - bid) / mid) * 10000;
  const bids = nearby(book.bids, mid);
  const asks = nearby(book.asks, mid);
  const total = bids.value + asks.value;
  const thinner = Math.min(bids.value, asks.value);
  // Allow for subtraction of nearby prices and summation of 20 decimal levels.
  const meets = (minimum: number, maxBps: number) =>
    thinner >= minimum * (1 - 20 * Number.EPSILON) && spreadBps <= maxBps + 4 * Number.EPSILON * 10000;
  const grade: "High" | "Moderate" | "Low" = meets(50_000, 2)
    ? "High"
    : meets(5_000, 10)
      ? "Moderate"
      : "Low";
  return {
    grade,
    spreadBps,
    bidValue: bids.value,
    askValue: asks.value,
    bidShare: total > 0 ? (bids.value / total) * 100 : null,
    mid,
    bidLimited: bids.limited,
    askLimited: asks.limited,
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

// Count each core pair once, irrespective of its price or share of the order book.
// The median grade describes the typical pair, while depth sums are USDT-weighted.
export function overallLiquidity(
  books: Map<string, DepthBook>,
  universe: readonly string[],
  now: number,
) {
  const pairs: Array<ReturnType<typeof liquiditySnapshot>> = [];
  const grades = { High: 0, Moderate: 0, Low: 0 };
  let bidValue = 0,
    askValue = 0,
    bidLimited = false,
    askLimited = false;
  const symbols = new Set(universe);
  for (const symbol of symbols) {
    const book = books.get(symbol);
    if (!book || book.symbol !== symbol || book.time > now || now - book.time >= 5000) continue;
    const reading = liquiditySnapshot(book);
    pairs.push(reading);
    grades[reading.grade]++;
    bidValue += reading.bidValue;
    askValue += reading.askValue;
    bidLimited ||= reading.bidLimited;
    askLimited ||= reading.askLimited;
  }
  const count = pairs.length;
  // Do not publish a market reading from an unrepresentative handful of pairs.
  if (!count || count < Math.ceil(symbols.size * 0.75)) return { count, stats: null };
  const spreads = pairs.map((p) => p.spreadBps).sort((a, b) => a - b);
  const spreadBps = (spreads[Math.floor((count - 1) / 2)] + spreads[Math.floor(count / 2)]) / 2;
  const total = bidValue + askValue;
  const grade = grades.High > count / 2 ? "High" : grades.Low > count / 2 ? "Low" : "Moderate";
  return {
    count,
    stats: {
      grade,
      grades,
      spreadBps,
      bidValue,
      askValue,
      bidLimited,
      askLimited,
      bidShare: total > 0 ? (bidValue / total) * 100 : null,
    },
  };
}
