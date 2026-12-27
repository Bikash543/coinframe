// Deterministic offline replay. All timestamps except closedAt are UTC seconds.
import assert from "node:assert/strict";
import { aggregateCandles } from "../src/features/archiveCandles.ts";
import { delayedGrossBps } from "../src/features/signalOutcomes.ts";
import { spotConditions, spotTimeframeSummary } from "../src/features/signals.ts";

export const intervals = [5, 15, 60];
export const roundTrips = [0, 5, 10, 20];
export const hold = 3;
export const delay = 1;
const lookback = 119;
export const rules = [
  "Momentum",
  "Breakout",
  "Within 1 ATR",
  "Failed break",
  "Guarded momentum",
  "Stretched move",
  "Pullback risk",
  "Deep sweep",
  "Timeframe alignment",
];

// Decisions are emitted only when the selected period closes. A larger
// timeframe stays on its last COMPLETED bar between its UTC boundaries.
export function* readings(source) {
  const frames = intervals.map((minutes) => ({
    minutes,
    bars: minutes === 5 ? source : aggregateCandles(source, minutes),
    next: 0,
    spot: null,
  }));
  for (const candle of source) {
    const close = candle.time + 300;
    const updated = [];
    for (const [i, frame] of frames.entries()) {
      const { bars, minutes, next } = frame;
      if (bars[next]?.time + minutes * 60 !== close) continue;
      frame.next++;
      if (frame.next < lookback) continue;
      const spot = spotConditions(bars.slice(frame.next - lookback, frame.next), minutes, close * 1000);
      frame.spot = spot;
      if (spot.closedAt !== null && !spot.alertConflict) updated.push(i);
    }
    for (const index of updated) {
      const { spot, bars, next, minutes } = frames[index];
      const impulse = spot.state === "Rising" ? 1 : spot.state === "Falling" ? -1 : 0;
      const sweep = spot.rangeEvent === "Low reclaimed" ? 1 : spot.rangeEvent === "High rejected" ? -1 : 0;
      const guarded = spot.extended || spot.rangeConflict ? 0 : impulse;
      const aligned = guarded && spotTimeframeSummary(frames.map((f) => f.spot), index).side !== "wait";
      const decisions = [
        impulse,
        spot.strong ? impulse : 0,
        spot.distance !== null && spot.distance <= 1 ? impulse : 0,
        sweep,
        guarded,
        spot.extended ? impulse : 0,
        spot.extended ? -impulse : 0,
        spot.deepSweep ? sweep : 0,
        aligned ? guarded : 0,
      ];
      yield { minutes, close, bars, next, decisions };
    }
  }
}

function blank() {
  return { count: 0, hits: 0, wins: roundTrips.map(() => 0), gross: 0, worst: null, best: null };
}

export function group() {
  return rules.map(() => ({ all: blank(), long: blank(), short: blank() }));
}

function record(stats, gross) {
  stats.count++;
  stats.hits += Number(gross > 0);
  for (const [i, cost] of roundTrips.entries())
    stats.wins[i] += Number(cost ? gross - cost > 1e-8 : gross > 0);
  stats.gross += gross;
  stats.worst = Math.min(stats.worst ?? gross, gross);
  stats.best = Math.max(stats.best ?? gross, gross);
}

// Start a fresh ledger on every gap, market and period. Positions that
// would exit after the evaluation cutoff never enter either sample.
export function replaySegment(source, { start, split, end }, onTrade) {
  const blocked = new Map();
  for (const { minutes, close, bars, next, decisions } of readings(source)) {
    if (close < start || next + hold + delay > bars.length) continue;
    const earlier = close < split;
    if (close + (hold + delay) * minutes * 60 > (earlier ? split : end)) continue;
    const period = earlier ? "earlier" : "later";
    for (const [index, direction] of decisions.entries()) {
      if (!direction) continue;
      const key = minutes * rules.length + index;
      if (next < (blocked.get(key) ?? 0)) continue;
      const side = direction === 1 ? "long" : "short";
      const gross = delayedGrossBps(bars, close * 1000, minutes, direction === 1 ? "up" : "down");
      assert.ok(Number.isFinite(gross), "No verified execution window");
      blocked.set(key, next + hold);
      onTrade({ minutes, period, index, side, gross, close });
    }
  }
}

export function addTrade(groups, { index, side, gross }) {
  const rule = groups[index];
  record(rule.all, gross);
  record(rule[side], gross);
}
