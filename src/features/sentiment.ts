import type { Ticker, Trade } from "@/lib/market";

export type Reference = { symbol: string; open: number; time: number };
export type Bias = "Bullish" | "Bearish" | "Neutral" | "Insufficient data";
const minute = 60_000;
export function breadth(tickers: Ticker[], hours: 4 | 24, opens: Map<string, Reference>, now: number) {
  let up = 0,
    down = 0,
    flat = 0;
  const seen = new Set<string>();
  for (const quote of tickers) {
    if (
      !Number.isFinite(quote.asOf) ||
      quote.asOf > now + 5000 ||
      now - quote.asOf > 90_000 ||
      seen.has(quote.symbol) ||
      !Number.isFinite(quote.price) ||
      quote.price <= 0
    )
      continue;
    let change = quote.change;
    if (hours === 4) {
      const ref = opens.get(quote.symbol);
      if (
        !ref ||
        !Number.isFinite(ref.time) ||
        !(ref.open > 0) ||
        Math.abs(now - ref.time - 240 * minute) > 5 * minute
      )
        continue;
      change = quote.price - ref.open;
    }
    if (!Number.isFinite(change)) continue;
    seen.add(quote.symbol);
    if (change > 0) up++;
    else if (change < 0) down++;
    else flat++;
  }
  const total = up + down + flat;
  const bias: Bias =
    total < 400
      ? "Insufficient data"
      : 100 * up >= 55 * total
        ? "Bullish"
        : 100 * down >= 55 * total
          ? "Bearish"
          : "Neutral";
  return { up, down, flat, total, bias };
}

function flowBias(share: number, threshold: number): Bias {
  // Division can leave an exact threshold a few floating-point units away.
  const epsilon = 1e-9;
  if (share >= threshold - epsilon) return "Bullish";
  if (share <= 100 - threshold + epsilon) return "Bearish";
  return "Neutral";
}

// Each eligible market contributes one percentage, regardless of its trading volume.
export function averageFlow(shares: number[], threshold: number) {
  let total = 0;
  let markets = 0;
  for (const share of shares) {
    if (!Number.isFinite(share) || share < 0 || share > 100) continue;
    total += share;
    markets++;
  }
  const share = markets ? total / markets : null;
  const bias: Bias = markets < 3 || share === null ? "Insufficient data" : flowBias(share, threshold);
  return { share, markets, bias };
}

type Totals = { buys: number; sells: number; buyCount: number; sellCount: number };

export function whaleSample(trades: Trade[], minimum: number, now: number, core?: ReadonlySet<string>) {
  const sample: Trade[] = [];
  const ids = new Set<string>();
  if (!Number.isFinite(now) || now <= 0 || !Number.isFinite(minimum) || minimum < 0) {
    return sample;
  }
  for (const t of trades) {
    if (core && !core.has(t.symbol)) continue;
    if (
      !Number.isFinite(t.time) ||
      t.time <= 0 ||
      t.time > now + 5000 ||
      now - t.time > 15 * minute ||
      !Number.isFinite(t.price) ||
      !Number.isFinite(t.qty) ||
      t.price <= 0 ||
      t.qty <= 0 ||
      (t.side !== "buy" && t.side !== "sell") ||
      (typeof t.id === "string" ? !t.id.trim() : !Number.isSafeInteger(t.id))
    )
      continue;
    const amount = t.price * t.qty;
    if (!Number.isFinite(amount) || amount <= 0 || amount < minimum) continue;
    const key = t.symbol + ":" + t.id;
    if (ids.has(key)) continue;
    ids.add(key);
    sample.push(t);
  }
  return sample.sort((a, b) => b.time - a.time);
}

function whaleTotals(sample: Trade[]) {
  const markets = new Map<string, Totals>();
  const totals: Totals = { buys: 0, sells: 0, buyCount: 0, sellCount: 0 };
  for (const t of sample) {
    const amount = t.price * t.qty;
    const market = markets.get(t.symbol) ?? { buys: 0, sells: 0, buyCount: 0, sellCount: 0 };
    const value = t.side === "buy" ? "buys" : "sells";
    const count = t.side === "buy" ? "buyCount" : "sellCount";
    market[value] += amount;
    market[count]++;
    totals[value] += amount;
    totals[count]++;
    markets.set(t.symbol, market);
  }
  return { markets, totals };
}

function buyShare({ buys, sells }: Totals) {
  return (buys / (buys + sells)) * 100;
}

export function whaleAverage(trades: Trade[], core: ReadonlySet<string>, minimum: number, now: number) {
  return summarizeWhales(whaleSample(trades, minimum, now, core), now);
}

export function summarizeWhales(sample: Trade[], now: number) {
  const { markets, totals } = whaleTotals(sample);
  const count = totals.buyCount + totals.sellCount;
  const average = averageFlow(Array.from(markets.values(), buyShare), 60);
  const bias: Bias = count < 5 || now - sample[0].time > 90_000 ? "Insufficient data" : average.bias;
  return { ...average, bias, ...totals, count };
}

// A single market's share is weighted by executed value, including both sides.
export function whaleFlow(trades: Trade[], minimum: number, now: number) {
  const { totals } = whaleTotals(whaleSample(trades, minimum, now));
  const count = totals.buyCount + totals.sellCount;
  const share = count ? buyShare(totals) : null;
  const bias: Bias = count < 5 || share === null ? "Insufficient data" : flowBias(share, 60);
  return { ...totals, count, share, bias };
}
