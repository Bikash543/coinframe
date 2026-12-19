import type { Candle } from "@/lib/market";

export type Analysis = {
  state: "Long bias" | "Short bias" | "Wait" | "Unavailable";
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  volumeRatio: number | null;
  priceChange: number | null;
  closedAt: number | null;
  reason: string;
};

function unavailable(reason: string): Analysis & { state: "Unavailable" } {
  return {
    state: "Unavailable",
    emaFast: null,
    emaSlow: null,
    rsi: null,
    volumeRatio: null,
    priceChange: null,
    closedAt: null,
    reason,
  };
}

function ema(rows: Candle[], period: number) {
  let average = rows.slice(0, period).reduce((sum, c) => sum + c.close, 0) / period;
  const weight = 2 / (period + 1);
  for (let i = period; i < rows.length; i++) {
    average += weight * (rows[i].close - average);
  }
  return average;
}

// Wilder's RSI starts with 14 close-to-close differences, then smooths each new one.
function rsi14(rows: Candle[]) {
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < rows.length; i++) {
    const move = rows[i].close - rows[i - 1].close;
    const divisor = Math.min(i, 14);
    gain += (Math.max(move, 0) - gain) / divisor;
    loss += (Math.max(-move, 0) - loss) / divisor;
  }
  return gain + loss === 0 ? 50 : 100 * (gain / (gain + loss));
}

// The caller supplies the OI percentage change over this same closed interval.
// OI is a participation filter. Direction comes from price and momentum.
export function analyze(
  candles: Candle[],
  minutes: number,
  oiChange: number | null,
  now: number,
): Analysis {
  return confirmInterest(spotConditions(candles, minutes, now), oiChange);
}

type SpotCondition = Omit<Analysis, "state"> & { state: "Rising" | "Falling" | "Wait" | "Unavailable" };

export function confirmInterest(spot: SpotCondition, oiChange: number | null): Analysis {
  if (spot.state === "Unavailable") return unavailable(spot.reason);
  if (oiChange === null || !Number.isFinite(oiChange))
    return { ...spot, state: "Wait", reason: "Matching open interest data is missing." };
  if (oiChange <= 0) return { ...spot, state: "Wait", reason: "Open interest was flat or fell." };
  if (spot.state === "Wait") return { ...spot, state: "Wait" };
  return {
    ...spot,
    state: spot.state === "Rising" ? "Long bias" : "Short bias",
    reason: spot.reason + " Open interest rose.",
  };
}

export function spotConditions(candles: Candle[], minutes: number, now: number): SpotCondition {
  if (![5, 15, 60].includes(minutes) || !Number.isFinite(now) || now <= 0) {
    return unavailable("Choose a 5m, 15m or 1h interval with a valid timestamp.");
  }
  const step = minutes * 60;
  const boundary = Math.floor(now / (step * 1000)) * step;
  // Ignore the current, still-forming candle, including any provisional values.
  const rows = candles.at(-1)?.time === boundary ? candles.slice(0, -1) : candles;
  if (rows.length < 21) return unavailable("At least 21 closed candles are needed.");
  const last = rows[rows.length - 1];
  if (last?.time !== boundary - step) return unavailable("The latest closed candle is missing or stale.");
  for (const [index, bar] of rows.entries()) {
    if (
      !bar ||
      bar.time !== boundary - (rows.length - index) * step ||
      ![bar.open, bar.close, bar.low, bar.high, bar.volume].every(Number.isFinite) ||
      bar.low <= 0 ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close) ||
      bar.volume < 0
    ) {
      return unavailable("Candle history has invalid values, gaps or duplicates.");
    }
  }

  const baseline = rows.slice(-21, -1).reduce((sum, b) => sum + b.volume, 0) / 20;
  if (!(baseline > 0 && Number.isFinite(baseline)))
    return unavailable("No usable 20-bar volume baseline.");
  const emaFast = ema(rows, 9);
  const emaSlow = ema(rows, 21);
  const rsi = rsi14(rows);
  const volumeRatio = last.volume / baseline;
  const priceChange = (last.close / rows[rows.length - 2].close - 1) * 100;
  if (![emaFast, emaSlow, rsi, volumeRatio, priceChange].every(Number.isFinite)) {
    return unavailable("Candle values are outside the supported range.");
  }
  const metrics = { emaFast, emaSlow, rsi, volumeRatio, priceChange, closedAt: boundary * 1000 };
  if (volumeRatio < 1.2) {
    return { ...metrics, state: "Wait", reason: "Volume was below 1.2× the previous 20-bar average." };
  }
  if (last.close > emaFast && emaFast > emaSlow && priceChange > 0 && rsi >= 55) {
    return {
      ...metrics,
      state: "Rising",
      reason:
        "Price rose and closed above EMA 9 and EMA 21. RSI was at least 55 and volume was elevated.",
    };
  }
  if (last.close < emaFast && emaFast < emaSlow && priceChange < 0 && rsi <= 45) {
    return {
      ...metrics,
      state: "Falling",
      reason:
        "Price fell and closed below EMA 9 and EMA 21. RSI was 45 or lower and volume was elevated.",
    };
  }
  return { ...metrics, state: "Wait", reason: "The latest price move, EMA trend and RSI do not agree." };
}

export type SignalMatch = {
  symbol: string;
  side: "Bullish" | "Bearish";
  priceChange: number;
  oiChange: number;
  volumeRatio: number;
  rsi: number;
};
