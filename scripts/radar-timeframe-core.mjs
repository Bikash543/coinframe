// Replay the unchanged signal logic on UTC candles aggregated from 5m archives.
// The exit clock stays on 5m prints. Never use the entry candle's high, low,
// close or volume to decide whether the trade should open.
import {
  STEP,
  HISTORY,
  HOLD,
  scanScalp,
  settle,
  validBar,
  pricePlan,
  RATIOS,
  followLevels,
} from "../src/lib/scalp.ts";
export const intervals = [5, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440];
export const title = (m) => (m === 1440 ? "1d" : m % 60 === 0 ? m / 60 + "h" : m + "m");

export function aggregate(raw, minutes) {
  if (!intervals.includes(minutes)) throw Error("Unsupported interval");
  const interval = minutes * 60,
    n = interval / STEP;
  const bars = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    if (!validBar(a) || a.closed === false || (i && a.time <= raw[i - 1].time))
      throw Error("Invalid source candles");
    if (!(a.time % interval) && i + n <= raw.length && raw[i + n - 1].time === a.time + (n - 1) * STEP) {
      let high = a.high,
        low = a.low,
        volume = 0;
      for (let k = 0; k < n; k++) {
        const x = raw[i + k];
        high = Math.max(high, x.high);
        low = Math.min(low, x.low);
        volume += x.volume;
      }
      bars.push({
        time: a.time,
        open: a.open,
        high,
        low,
        close: raw[i + n - 1].close,
        volume,
        closed: true,
        index: i,
      });
    }
  }
  return bars;
}

// Same entry population for every ratio and horizon. Track TP/SL indefinitely
// within each continuous data segment, alongside the six-bar comparison.
export function simulateAll(raw, minutes, start, end) {
  const interval = minutes * 60,
    n = interval / STEP;
  const bars = aggregate(raw, minutes),
    samples = RATIOS.map((ratio) => ({ ratio, levels: [], window: [] }));
  const required = HISTORY + HOLD - 1;
  const length = HOLD * n;
  for (let i = required; i + HOLD <= bars.length; i++) {
    const { index, time, open } = bars[i];
    if (time < start || time + HOLD * interval > end) continue;
    if (
      bars[i - required].time !== time - required * interval ||
      bars[i + HOLD - 1].time !== time + (HOLD - 1) * interval
    )
      continue;
    const plan = scanScalp(bars.slice(i - required, i), time, open, interval)?.plan;
    if (!plan) continue;
    const future = raw.slice(index, index + length);
    for (const sample of samples) {
      const p = sample.ratio === plan.ratio ? plan : pricePlan(plan, sample.ratio);
      const trade = settle(p, future, length);
      if (!trade) throw Error("Unexpected missing exit");
      sample.window.push(trade);
      sample.levels.push(followLevels(p, raw, index, trade, end));
    }
  }
  return samples;
}
