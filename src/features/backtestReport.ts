import type { Candle } from "@/lib/market";
import type { BacktestResult } from "./backtestEngine";
export type Report = Omit<BacktestResult, "trades"> & {
  trades: BacktestResult["trades"];
  total: number;
  wins: number;
  candles: Candle[];
  low: number;
  high: number;
  side: "Long" | "Short";
};
// Preserve local highs and lows when reducing a full year to an SVG sparkline.
function compactCurve(curve: number[]) {
  const stride = Math.ceil(curve.length / 360);
  if (stride <= 2) return curve;
  const points = [curve[0]];
  for (let i = 1; i < curve.length - 1; i += stride) {
    let low = i,
      high = i;
    for (let j = i + 1; j < Math.min(i + stride, curve.length - 1); j++) {
      if (curve[j] < curve[low]) low = j;
      if (curve[j] > curve[high]) high = j;
    }
    points.push(curve[Math.min(low, high)], curve[Math.max(low, high)]);
  }
  points.push(curve[curve.length - 1]);
  return points;
}
export function buildReport(result: BacktestResult, bars: Candle[], side: "Long" | "Short"): Report {
  const { curve, trades } = result;
  const display = compactCurve(curve);
  // Bound the payload even for many thousands of fills. Summary stats always use all trades.
  const candles = bars.slice(-Math.min(result.count, 1200));
  return {
    ...result,
    curve: display,
    low: Math.min(...display),
    high: Math.max(...display),
    side,
    trades: trades.slice(-1200).reverse(),
    total: trades.length,
    wins: trades.filter((t) => t.profit > 0).length,
    candles,
  };
}
