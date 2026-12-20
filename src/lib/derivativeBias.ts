import type { DerivativePoint } from "./derivatives";

const minute = 60_000;
export const maxBiasAge = 5 * minute;
export const periods = [15, 60, 240] as const;
export type Period = (typeof periods)[number];
type Series = { symbol: string; points: DerivativePoint[] };
type Reading = "Bullish" | "Bearish" | "Mixed" | "Insufficient data";
type Market = {
  symbol: string;
  longShare: number;
  topShare: number;
  buyShare: number;
  longs: number;
  shorts: number;
  oi: number;
  initialOi: number;
  move: number;
};
const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const accountShare = (ratio: number) => 100 * (ratio / (1 + ratio));

function marketWindow(
  symbol: string,
  points: Map<number, DerivativePoint>,
  through: number,
  minutes: Period,
): Market | null {
  const start = through - minutes * minute,
    before = points.get(start),
    last = points.get(through);
  if (
    !before ||
    !last ||
    !valid(last.ratio) ||
    !valid(last.topRatio) ||
    !valid(last.oi) ||
    !valid(before.oi) ||
    !before.oi ||
    !valid(before.mark) ||
    !before.mark ||
    !valid(last.mark) ||
    !last.mark
  )
    return null;
  let buys = 0,
    sells = 0,
    longs = 0,
    shorts = 0;
  for (let time = start + minute; time <= through; time += minute) {
    const p = points.get(time);
    if (!p || !valid(p.longs) || !valid(p.shorts) || !valid(p.buySize) || !valid(p.sellSize))
      return null;
    buys += p.buySize;
    sells += p.sellSize;
    longs += p.longs;
    shorts += p.shorts;
  }
  const move = 100 * (last.mark / before.mark - 1);
  if (!(buys + sells > 0) || !Number.isFinite(buys + sells + longs + shorts) || !Number.isFinite(move))
    return null;
  return {
    symbol,
    longShare: accountShare(last.ratio),
    topShare: accountShare(last.topRatio),
    buyShare: 100 * (buys / (buys + sells)),
    longs,
    shorts,
    oi: last.oi,
    initialOi: before.oi,
    move,
  };
}

function tilt(share: number, threshold: number) {
  return share >= threshold - 1e-10 ? 1 : share <= 100 - threshold + 1e-10 ? -1 : 0;
}
function summarize(markets: Market[], minimum: number) {
  const count = markets.length;
  if (!count) return null;
  const sum = (key: Exclude<keyof Market, "symbol">) => markets.reduce((a, m) => a + m[key], 0);
  const longShare = sum("longShare") / count,
    topShare = sum("topShare") / count,
    buyShare = sum("buyShare") / count;
  const initialOi = sum("initialOi");
  if (!Number.isFinite(initialOi)) return null;
  const oi = sum("oi"),
    oiChange = 100 * (oi / initialOi - 1);
  const longs = sum("longs"),
    shorts = sum("shorts"),
    liquidations = longs + shorts;
  if (![longShare, topShare, buyShare, oi, oiChange, liquidations].every(Number.isFinite)) return null;
  const shortLiquidated = liquidations ? (shorts / liquidations) * 100 : null;
  const rising = markets.filter((m) => m.move > 0).length,
    falling = markets.filter((m) => m.move < 0).length;
  // OI has no inherent direction. A liquidation imbalance is forced flow,
  // and a large percentage of a very small total is not convincing evidence.
  const breadth = rising / count >= 0.6 ? 1 : falling / count >= 0.6 ? -1 : 0;
  const votes = {
    accounts: tilt(longShare, 55),
    top: tilt(topShare, 55),
    takers: tilt(buyShare, 52),
    liquidations: shortLiquidated !== null && liquidations >= 10_000 ? tilt(shortLiquidated, 60) : 0,
  };
  const aligned = Object.values(votes).filter((v) => v === breadth && v !== 0).length;
  const opposing = Object.values(votes).filter((v) => v === -breadth && v !== 0).length;
  const flow = breadth !== 0 && (votes.takers === breadth || votes.liquidations === breadth);
  let bias: Reading = "Mixed";
  let reason: string;
  if (count < minimum) {
    bias = "Insufficient data";
    reason =
      "At least " +
      minimum +
      " complete markets are needed. Figures cover only the available contracts.";
  } else if (!breadth) {
    reason = "Fewer than 60% of mark prices moved in the same direction.";
  } else if (!flow) {
    reason =
      "Neither taker flow nor liquidations confirm the " +
      (breadth > 0 ? "rise" : "decline") +
      " in mark prices.";
  } else if (aligned < 2) {
    reason = "Only one of four indicators agrees with the price move.";
  } else if (aligned <= opposing) {
    reason = "The indicators are evenly split between buying and selling pressure.";
  } else {
    bias = breadth > 0 ? "Bullish" : "Bearish";
    const activity =
      votes.liquidations === breadth && votes.takers === breadth
        ? "Taker volume and liquidations"
        : votes.takers === breadth
          ? "Taker volume and positioning"
          : "Liquidations and positioning";
    reason = activity + " confirm the " + (breadth > 0 ? "rise" : "decline") + " across markets.";
  }
  return {
    count,
    bias,
    reason,
    longShare,
    topShare,
    buyShare,
    oi,
    oiChange,
    longs,
    shorts,
    shortLiquidated,
    rising,
    falling,
    votes,
    markets: markets.sort(
      (a, b) => b.longs + b.shorts - (a.longs + a.shorts) || a.symbol.localeCompare(b.symbol),
    ),
  };
}

// Use the latest shared completed minute with sufficient coverage. All
// comparisons for a given period have exactly the same end and constituents.
export function derivativeOverview(series: Series[], universe: readonly string[], now: number) {
  const names = [...new Set(universe)];
  const minimum = Math.max(1, Math.ceil(names.length * 0.75));
  const bySymbol = new Map<string, Map<number, DerivativePoint>>();
  for (const { symbol, points } of series) {
    if (!names.includes(symbol) || bySymbol.has(symbol)) continue;
    const rows = new Map<number, DerivativePoint>();
    for (const p of points) {
      if (Number.isSafeInteger(p.time) && p.time > 0 && p.time % minute === 0 && p.time <= now)
        rows.set(p.time, p);
    }
    bySymbol.set(symbol, rows);
  }
  const latest = Math.floor(now / minute) * minute;
  function window(minutes: Period) {
    let best: Market[] = [];
    let through = 0;
    if (Number.isSafeInteger(latest) && latest > 0) {
      for (let end = latest; now - end <= maxBiasAge && end > 0; end -= minute) {
        const markets: Market[] = [];
        for (const [symbol, rows] of bySymbol) {
          const market = marketWindow(symbol, rows, end, minutes);
          if (market) markets.push(market);
        }
        if (markets.length > best.length) {
          best = markets;
          through = end;
        }
        if (markets.length >= minimum) break;
      }
    }
    return { minutes, through, stats: summarize(best, minimum) };
  }
  return { symbols: names, minimum, windows: periods.map(window) };
}

export type DerivativeOverview = ReturnType<typeof derivativeOverview>;
