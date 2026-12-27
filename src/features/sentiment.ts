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

const whaleLimit = 100;
const maxDate = 8_640_000_000_000_000;

export function whaleSample(trades: Trade[], minimum: number, now: number, core?: ReadonlySet<string>) {
  const sample: Trade[] = [];
  if (!Number.isSafeInteger(now) || now <= 0 || now > maxDate || !Number.isFinite(minimum) || minimum < 0)
    return sample;

  const oldest = now - 15 * minute;
  const newest = Math.min(now + 5000, maxDate);
  let ordered = true;
  let previous = newest;
  for (const t of trades) {
    if (core ? !core.has(t.symbol) : typeof t.symbol !== "string" || !t.symbol.trim()) continue;
    if (
      !Number.isSafeInteger(t.time) ||
      t.time <= 0 ||
      t.time > newest ||
      t.time < oldest ||
      !Number.isFinite(t.price) ||
      !Number.isFinite(t.qty) ||
      t.price <= 0 ||
      t.qty <= 0 ||
      (t.side !== "buy" && t.side !== "sell")
    )
      continue;
    const amount = t.price * t.qty;
    if (!Number.isFinite(amount) || amount <= 0 || amount < minimum) continue;
    if (t.time > previous) ordered = false;
    previous = t.time;
    sample.push(t);
  }

  // The live tape is already newest first. Sort overlapping batches before taking each pair's quota.
  if (!ordered) sample.sort((a, b) => b.time - a.time);
  const seen = new Map<string, Set<string>>();
  let kept = 0;
  for (const trade of sample) {
    if (typeof trade.id !== "string" && !Number.isSafeInteger(trade.id)) continue;
    const id = String(trade.id).trim();
    if (!id) continue;
    let ids = seen.get(trade.symbol);
    if (!ids) {
      ids = new Set<string>();
      seen.set(trade.symbol, ids);
    }
    if (ids.size >= whaleLimit || ids.has(id)) continue;
    ids.add(id);
    sample[kept++] = trade;
  }
  sample.length = kept;
  return sample;
}

function whaleTotals(sample: Trade[], now: number) {
  const markets = new Map<string, Totals>();
  const totals: Totals = { buys: 0, sells: 0, buyCount: 0, sellCount: 0 };
  let latest = 0;
  for (const t of sample) {
    const amount = t.price * t.qty;
    let market = markets.get(t.symbol);
    if (!market) {
      market = { buys: 0, sells: 0, buyCount: 0, sellCount: 0 };
      markets.set(t.symbol, market);
    }
    if (t.side === "buy") {
      market.buys += amount;
      market.buyCount++;
      totals.buys += amount;
      totals.buyCount++;
    } else {
      market.sells += amount;
      market.sellCount++;
      totals.sells += amount;
      totals.sellCount++;
    }
    latest = Math.max(latest, t.time);
  }
  const count = totals.buyCount + totals.sellCount;
  const ready = count >= 5 && latest >= now - 90_000 && latest <= now + 5000;
  return { markets, totals, count, ready };
}

function buyShare({ buys, sells }: Totals) {
  return (buys / (buys + sells)) * 100;
}

export function whaleAverage(trades: Trade[], core: ReadonlySet<string>, minimum: number, now: number) {
  return summarizeWhales(whaleSample(trades, minimum, now, core), now);
}

export function summarizeWhales(sample: Trade[], now: number) {
  const { markets, totals, count, ready } = whaleTotals(sample, now);
  const average = averageFlow(Array.from(markets.values(), buyShare), 60);
  const bias: Bias = ready ? average.bias : "Insufficient data";
  return { ...average, bias, ...totals, count };
}

// A single market's share is weighted by executed value, including both sides.
export function whaleFlow(trades: Trade[], minimum: number, now: number) {
  const { totals, count, ready } = whaleTotals(whaleSample(trades, minimum, now), now);
  const share = count ? buyShare(totals) : null;
  const bias: Bias = ready && share !== null ? flowBias(share, 60) : "Insufficient data";
  return { ...totals, count, share, bias };
}
