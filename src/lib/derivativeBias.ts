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

// Indexed by minutes before the latest close. A missing minute is undefined,
// a disputed minute stays null even if another copy arrives later.
type Rows = (DerivativePoint | null | undefined)[];
function sameMinute(a: Rows[number], b: Rows[number]) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.longs === b.longs &&
      a.shorts === b.shorts &&
      a.buySize === b.buySize &&
      a.sellSize === b.sellSize &&
      a.ratio === b.ratio &&
      a.topRatio === b.topRatio &&
      a.oi === b.oi &&
      a.mark === b.mark)
  );
}

function indexSnapshots(series: Series[], symbols: Set<string>, latest: number, maxLag: number) {
  const bySymbol = new Map<string, Rows[]>();
  if (maxLag < 0) return bySymbol;
  const oldest = periods[periods.length - 1] + maxLag;
  for (const sample of series) {
    if (!sample || !symbols.has(sample.symbol) || !Array.isArray(sample.points)) continue;
    const { symbol, points } = sample;
    const rows: Rows = new Array(oldest + 1);
    let fresh = false;
    for (const point of points) {
      if (!point || !Number.isSafeInteger(point.time) || point.time <= 0) continue;
      const age = (latest - point.time) / minute;
      if (!Number.isInteger(age) || age < 0 || age > oldest) continue;
      if (age <= maxLag) fresh = true;
      const existing = rows[age];
      rows[age] = existing === undefined || sameMinute(existing, point) ? point : null;
    }
    if (!fresh) continue;
    const snapshots = bySymbol.get(symbol);
    if (snapshots) snapshots.push(rows);
    else bySymbol.set(symbol, [rows]);
  }
  return bySymbol;
}

function marketWindow(symbol: string, points: Rows, lag: number, minutes: Period): Market | null {
  const start = lag + minutes,
    before = points[start],
    last = points[lag];
  if (
    !before ||
    !last ||
    !valid(last.ratio) ||
    !valid(last.topRatio) ||
    !valid(last.oi) ||
    !valid(before.oi) ||
    !before.oi ||
    !Number.isFinite(100 * (last.oi / before.oi - 1)) ||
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
  for (let age = start - 1; age >= lag; age--) {
    const p = points[age];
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

// One snapshot must cover the entire window. Never stitch fragments
// together or choose between conflicting observations by arrival order.
function marketAt(symbol: string, snapshots: Rows[], lag: number, minutes: Period) {
  for (const rows of snapshots) {
    const market = marketWindow(symbol, rows, lag, minutes);
    if (!market) continue;
    for (const other of snapshots) {
      if (other === rows) continue;
      for (let age = lag; age <= lag + minutes; age++) {
        if (other[age] !== undefined && !sameMinute(rows[age], other[age])) return null;
      }
    }
    return market;
  }
  return null;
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
  const symbols = new Set(universe);
  const minimum = Math.max(1, Math.ceil(symbols.size * 0.75));
  const latest = Math.floor(now / minute) * minute;
  const maxLag =
    Number.isFinite(now) && Number.isSafeInteger(latest) && latest > 0
      ? Math.floor((maxBiasAge - (now - latest)) / minute)
      : -1;
  const bySymbol = indexSnapshots(series, symbols, latest, maxLag);
  function window(minutes: Period) {
    let stats: ReturnType<typeof summarize> = null;
    let through = 0;
    for (let lag = 0; lag <= maxLag; lag++) {
      const markets: Market[] = [];
      // Keep floating-point sums independent of request completion order.
      for (const symbol of symbols) {
        const snapshots = bySymbol.get(symbol);
        if (!snapshots) continue;
        const market = marketAt(symbol, snapshots, lag, minutes);
        if (market) markets.push(market);
      }
      if (markets.length <= (stats?.count ?? 0)) continue;
      const candidate = summarize(markets, minimum);
      if (!candidate) continue;
      stats = candidate;
      through = latest - lag * minute;
      if (stats.count >= minimum || stats.count === bySymbol.size) break;
    }
    return { minutes, through, stats };
  }
  return { symbols: [...symbols], minimum, windows: periods.map(window) };
}

export type DerivativeOverview = ReturnType<typeof derivativeOverview>;
