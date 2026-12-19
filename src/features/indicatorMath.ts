import type { Candle } from "@/lib/market";

export type IndicatorSettings = {
  sma: boolean;
  ema: boolean;
  bands: boolean;
  rsi: boolean;
  macd: boolean;
  smaPeriod: number;
  emaPeriod: number;
};

export const defaultIndicators: IndicatorSettings = {
  sma: false,
  ema: false,
  bands: false,
  rsi: false,
  macd: false,
  smaPeriod: 20,
  emaPeriod: 50,
};

export type IndicatorKey =
  "sma" | "ema" | "basis" | "upper" | "lower" | "rsi" | "macd" | "signal" | "histogram";
type Point = { time: number } & Partial<Record<IndicatorKey, number>>;
type State = {
  sum?: number;
  ema?: number;
  gain?: number;
  loss?: number;
  fast?: number;
  slow?: number;
  signal?: number;
};

// Seed each EMA with the arithmetic mean of its first full window.
function ema(previous: number | undefined, sample: number, count: number, period: number) {
  if (previous === undefined) return sample;
  const alpha = count <= period ? 1 / count : 2 / (period + 1);
  return previous + (sample - previous) * alpha;
}

function step(candles: Candle[], i: number, settings: IndicatorSettings, prev: State) {
  const { time, close } = candles[i];
  const point: Point = { time };
  const next: State = {};
  const { smaPeriod, emaPeriod } = settings;
  if (settings.sma && Number.isInteger(smaPeriod) && smaPeriod > 0) {
    next.sum = (prev.sum ?? 0) + close - (i >= smaPeriod ? candles[i - smaPeriod].close : 0);
    if (i + 1 >= smaPeriod) point.sma = next.sum / smaPeriod;
  }
  if (settings.ema && Number.isInteger(emaPeriod) && emaPeriod > 0) {
    next.ema = ema(prev.ema, close, i + 1, emaPeriod);
    if (i + 1 >= emaPeriod) point.ema = next.ema;
  }
  if (settings.bands && i >= 19) {
    // Welford's population variance avoids cancellation on nearly flat prices.
    let mean = 0;
    let squares = 0;
    for (let j = 0; j < 20; j++) {
      const value = candles[i - 19 + j].close;
      const diff = value - mean;
      mean += diff / (j + 1);
      squares += diff * (value - mean);
    }
    const width = 2 * Math.sqrt(Math.max(0, squares / 20));
    point.basis = mean;
    point.upper = mean + width;
    point.lower = mean - width;
  }
  if (settings.rsi && i > 0) {
    // Wilder's first 14 observations are price changes, requiring 15 closes.
    const change = close - candles[i - 1].close;
    const n = Math.min(14, i);
    const { gain = 0, loss = 0 } = prev;
    next.gain = gain + (Math.max(0, change) - gain) / n;
    next.loss = loss + (Math.max(0, -change) - loss) / n;
    if (i >= 14) {
      const total = next.gain + next.loss;
      point.rsi = total === 0 ? 50 : (100 * next.gain) / total;
    }
  }
  if (settings.macd) {
    next.fast = ema(prev.fast, close, i + 1, 12);
    next.slow = ema(prev.slow, close, i + 1, 26);
    if (i >= 25) {
      point.macd = next.fast - next.slow;
      next.signal = ema(prev.signal, point.macd, i - 24, 9);
      if (i >= 33) {
        point.signal = next.signal;
        point.histogram = point.macd - next.signal;
      }
    }
  }
  return { point, next };
}

// Keep the state before the active candle so repeated ticks never count as new closes.
// The feed also handles appends, exchange history corrections and rolling windows.
export function createIndicatorFeed(settings: IndicatorSettings) {
  let previous: Candle[] = [];
  let beforeLast: State = {};
  let last: State = {};
  return (candles: Candle[]) => {
    const points: Point[] = [];
    if (candles === previous) return { replace: false, points };
    let start = 0;
    while (start < candles.length && start < previous.length) {
      const a = candles[start];
      const b = previous[start];
      if (a !== b && (a.time !== b.time || a.close !== b.close)) break;
      start++;
    }
    const replace =
      !previous.length ||
      candles.length < previous.length ||
      start < previous.length - 1 ||
      (start < previous.length && previous[start].time !== candles[start]?.time);
    if (replace) {
      start = 0;
      last = {};
    } else if (start < previous.length) {
      last = beforeLast;
    }
    for (let i = start; i < candles.length; i++) {
      const { point, next } = step(candles, i, settings, last);
      beforeLast = last;
      last = next;
      points.push(point);
    }
    previous = candles;
    return { replace, points };
  };
}
