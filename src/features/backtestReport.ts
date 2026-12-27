import type { TestRequest } from "./testWindow";
import type { Candle } from "@/lib/market";
import type { BacktestResult, Stability } from "./backtestEngine";

type Bucket = { trades: number; wins: number; net: number; fees: number };
export type Report = BacktestResult & {
  checks?: Stability;
  total: number;
  wins: number;
  profitFactor: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  avgNet: number | null;
  candles: Candle[];
  low: number;
  high: number;
  side: "Long" | "Short";
  indices: number[];
  underwater: number[];
  hold: number[];
  months: (Bucket & { month: string })[];
  exits: (Bucket & { reason: string })[];
  best: number | null;
  worst: number | null;
  maxLossStreak: number;
};

// Keep the actual candle indices of extremes. Equal time buckets can have very
// different shapes, and a prolonged drawdown can begin or end between peaks.
function sample(series: number[][]) {
  const length = series[0].length;
  if (length <= 720) return Array.from({ length }, (_, i) => i);
  const points = new Set([0, length - 1]);
  const stride = Math.ceil(length / 120);
  for (let i = 1; i < length - 1; i += stride) {
    for (const values of series) {
      let low = i,
        high = i;
      for (let j = i + 1; j < Math.min(i + stride, length - 1); j++) {
        if (values[j] < values[low]) low = j;
        if (values[j] > values[high]) high = j;
      }
      points.add(low);
      points.add(high);
    }
  }
  return [...points].sort((a, b) => a - b);
}
const empty = (): Bucket => ({ trades: 0, wins: 0, net: 0, fees: 0 });
function add(bucket: Bucket, trade: BacktestResult["trades"][number]) {
  bucket.trades++;
  if (trade.profit > 0) bucket.wins++;
  bucket.net += trade.profit;
  bucket.fees += trade.fees;
}
const monthOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 7);

export function buildReport(
  result: BacktestResult,
  bars: Candle[],
  side: "Long" | "Short",
  costs: Pick<TestRequest, "fee" | "slippageBps"> = { fee: 0 },
): Report {
  const { curve, trades } = result;
  const first = bars.length - result.count;
  const months = new Map<string, Bucket>();
  const exits = new Map<string, Bucket>();
  const underwater = [0];
  let peak = curve[0];
  // Fully invested 1x long. Reserve the entry fee in cash. Mark open equity
  // at each close, with the sell fee and adverse exit fill only at the end.
  const hold = [curve[0]];
  const fee = costs.fee / 100;
  const slip = (costs.slippageBps ?? 0) / 10000;
  const units = curve[0] / ((bars[first]?.open ?? 0) * (1 + slip) * (1 + fee));
  let nextMonth = -1;
  for (let i = 1; i < curve.length; i++) {
    peak = Math.max(peak, curve[i]);
    underwater.push(peak ? 100 * ((curve[i] - peak) / peak) : 0);
    const bar = bars[first + i - 1];
    if (!bar) continue;
    if (bar.time >= nextMonth) {
      const date = new Date(bar.time * 1000);
      months.set(monthOf(bar.time), empty());
      nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000;
    }
    if (Number.isFinite(units))
      hold.push(units * bar.close * (i === curve.length - 1 ? (1 - slip) * (1 - fee) : 1));
  }
  const hasBenchmark = hold.length === curve.length && hold.every(Number.isFinite);
  const indices = sample(hasBenchmark ? [curve, underwater, hold] : [curve, underwater]);
  const display = indices.map((i) => curve[i]);
  let wins = 0,
    losses = 0,
    gains = 0,
    lost = 0,
    streak = 0,
    maxLossStreak = 0;
  let best = -Infinity,
    worst = Infinity;
  for (const trade of trades) {
    const { profit, reason, exitBar } = trade;
    best = Math.max(best, profit);
    worst = Math.min(worst, profit);
    streak = profit < 0 ? streak + 1 : 0;
    maxLossStreak = Math.max(maxLossStreak, streak);
    if (profit > 0) {
      wins++;
      gains += profit;
    } else if (profit < 0) {
      losses++;
      lost -= profit;
    }
    if (Number.isFinite(exitBar)) {
      const bucket = months.get(monthOf(exitBar));
      if (bucket) add(bucket, trade);
    }
    if (!exits.has(reason)) exits.set(reason, empty());
    add(exits.get(reason)!, trade);
  }
  // All aggregates use the full untruncated result. Bound only the display payload.
  return {
    ...result,
    indices,
    underwater: indices.map((i) => underwater[i]),
    hold: hasBenchmark ? indices.map((i) => hold[i]) : [],
    months: Array.from(months, ([month, values]) => ({ month, ...values })),
    exits: Array.from(exits, ([reason, values]) => ({ reason, ...values })).sort(
      (a, b) => b.trades - a.trades,
    ),
    best: trades.length ? best : null,
    worst: trades.length ? worst : null,
    maxLossStreak,
    curve: display,
    low: Math.min(...display),
    high: Math.max(...display),
    side,
    trades: trades.slice(-1200).reverse(),
    total: trades.length,
    wins,
    profitFactor: lost ? gains / lost : null,
    avgWin: wins ? gains / wins : null,
    avgLoss: losses ? -lost / losses : null,
    avgNet: trades.length ? (gains - lost) / trades.length : null,
    candles: bars.slice(-Math.min(result.count, 1200)),
  };
}

// Explicit allowlist for downloaded data. Never include session or account information.
export function testSnapshot(request: TestRequest, report: Report) {
  const {
    symbol,
    minutes,
    start,
    end,
    text,
    balance,
    leverage,
    risk,
    stop,
    reward,
    fee,
    slippageBps = 0,
  } = request;
  const {
    side,
    cash,
    fees,
    drawdown,
    total,
    wins,
    avgNet,
    avgWin,
    avgLoss,
    profitFactor,
    count,
    slippageCost,
    months,
    exits,
    best,
    worst,
    maxLossStreak,
  } = report;
  return {
    version: 2,
    source: "Binance spot · USDT · inclusive UTC dates",
    settings: {
      symbol,
      minutes,
      start,
      end,
      text,
      balance,
      leverage,
      risk,
      stop,
      reward,
      fee,
      slippageBps,
      maxHoldBars: request.maxHoldBars ?? 0,
    },
    units:
      "USDT. Risk and stop in percent before costs. Reward as a multiple. Fee in percent per side. Slippage in basis points per market fill, included in returns. Monthly net by UTC exit candle.",
    results: {
      side,
      candles: count,
      finalBalance: cash,
      validation: report.checks ?? null,
      net: cash - balance,
      fees,
      slippageCost,
      returnPct: (cash / balance - 1) * 100,
      buyAndHoldFinal: report.hold.at(-1) ?? null,
      drawdownPct: drawdown * 100,
      trades: total,
      wins,
      avgNet,
      avgWin,
      avgLoss,
      profitFactor,
      best,
      worst,
      maxLossStreak,
      months,
      exits,
    },
  };
}

export function tradesCsv(trades: Report["trades"], side: Report["side"]) {
  const timestamp = (t: number) => new Date(t * 1000).toISOString();
  return [
    "Entry UTC,Exit UTC,Side,Entry price,Exit price,Reason,Fees USDT,Net USDT",
    ...trades.map((t) =>
      [timestamp(t.from), timestamp(t.to), side, t.entry, t.exit, t.reason, t.fees, t.profit].join(","),
    ),
  ].join("\r\n");
}
