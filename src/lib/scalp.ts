import type { Candle, SpotSource } from "./market";

// Shared spot rules. Live scans default to 5m. Offline comparisons can change the bar length. Archive simulation and the live scan
// call the same function. Only the next bar's timestamp and open are inputs.
export const SCALP_MODEL = "scalp-4";
// The dashboard preload and the scanner must use the identical URL. A model
// change also invalidates history responses with a different replay layout.
export function scalpEndpoint(query: string) {
  return "/api/scalp?" + query + "&v=" + SCALP_MODEL;
}
export const STEP = 300;
export type RadarRatio = 2 | 3;
export const DEFAULT_RATIO: RadarRatio = 2;
export const RATIOS = [2, 3] as const;
export const HISTORY = 48;
export const HOLD = 6;
export const TAKER = 0.0005;
export const SLIP = 0.0001;
export const MIN_TRIALS = 30;
export const MAX_AGE = 65 * 86400;
// These thresholds apply after the original trigger and cooldown. They
// change which setups qualify, never their direction, price, exits or horizon.
export const FOCUS = { minAtrPct: 0.2, range: 2, volume: 1.5 } as const;
export type Activity = { range: number; volume: number };
export function passesFocus(atrPct: number, activity: Activity) {
  return (
    Number.isFinite(atrPct) &&
    Number.isFinite(activity.range) &&
    Number.isFinite(activity.volume) &&
    atrPct >= FOCUS.minAtrPct &&
    activity.range >= FOCUS.range &&
    activity.volume >= FOCUS.volume
  );
}
export type Direction = "Long" | "Short";
export type RadarMode = "selective" | "focused" | "all";
// The entry screen is deliberately independent of the target, stop and timing.
// All activity and momentum use the 48 *closed* candles ending with the trigger.
export type Selection = {
  qualifies: boolean;
  reason: string;
  turnover: number;
  move48: number;
  move24: number;
  wick: number;
};
type Screening = Pick<Selection, "turnover" | "move48" | "move24" | "wick"> & {
  atrPct: number;
  range: number;
  volume: number;
};
export function entryScreen(side: Direction, m: Screening): string | null {
  if (
    ![m.atrPct, m.turnover, m.move48, m.move24, m.wick, m.range, m.volume].every(Number.isFinite) ||
    m.atrPct <= 0 ||
    m.wick < 0 ||
    m.range <= 0 ||
    m.volume <= 0
  )
    return "Incomplete activity data";
  if (m.move48 < 0) return "Against the 48-bar move";
  if (side === "Long") {
    if (m.atrPct >= 0.08) return "Long needs ATR below 0.08%";
    if (m.turnover < 50000) return "Average turnover below 50k USDT";
    if (m.range < 1) return "Recent range below average";
    if (m.volume < 1) return "Recent volume below average";
    return null;
  }
  if (m.atrPct < 0.5 || m.atrPct > 1) return "Short needs ATR of 0.50–1.00%";
  if (m.turnover < 250000) return "Average turnover below 250k USDT";
  if (m.move24 > 2) return "24-bar drop exceeds 2 ATR";
  if (m.wick > 0.3) return "Lower wick exceeds 0.3 ATR";
  return null;
}

export type Pattern = "Breakout" | "Pullback";
export type Volatility = "Calm" | "Normal" | "Fast";
export function regime(atrPct: number): Volatility {
  return atrPct < 0.12 ? "Calm" : atrPct < 0.25 ? "Normal" : "Fast";
}
export type ScalpPlan = {
  ratio: RadarRatio;
  focused: boolean;
  selection: Selection;
  regime: Volatility;
  side: Direction;
  pattern: Pattern;
  time: number;
  entry: number;
  stop: number;
  target: number;
  leverage: number;
  risk: number;
  reward: number;
};
export type ScalpRead = {
  plan: ScalpPlan | null;
  reason: string;
  trend: "Up" | "Down" | "Flat";
  volumeRatio: number;
  activity: Activity;
  atrPct: number;
  range: [number, number];
};
export type Outcome = "Target" | "Stop" | "Timeout";
// Small wire format for a single market's replay. Prices are USDT, net is the
// percentage of unlevered notional, bar is the 1-based exit bar.
export type Trial = [
  time: number,
  side: Direction,
  pattern: Pattern,
  entry: number,
  stop: number,
  target: number,
  leverage: number,
  outcome: Outcome,
  exit: number,
  bar: number,
  net: number,
  regime: Volatility,
  focused: 0 | 1,
  selective: 0 | 1,
];
// An unresolved signal reached a data gap or the end of the archive before
// either price. Never manufacture an exit or a return for it.
export type UnresolvedTrial = [
  time: number,
  side: Direction,
  pattern: Pattern,
  entry: number,
  stop: number,
  target: number,
  leverage: number,
  outcome: "Unresolved",
  exit: null,
  bar: number,
  net: null,
  regime: Volatility,
  focused: 0 | 1,
  selective: 0 | 1,
];
export type ReplayTrial = Trial | UnresolvedTrial;
export type Study = {
  unresolved: number;
  count: number;
  hits: number;
  stops: number;
  positive: number;
  mean: number | null;
  interval: [number, number] | null;
  estimate: number | null;
};
export type Evidence = {
  ratio: RadarRatio;
  start: number;
  end: number; // exclusive
  source: SpotSource;
  bars: number;
  sets: Record<string, Study>;
};
export type Replay = { symbol: string; archive: Omit<Evidence, "sets">; trades: ReplayTrial[] };

export function validBar(b: Candle) {
  return (
    [b.time, b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite) &&
    b.time > 0 &&
    b.time % STEP === 0 &&
    b.volume >= 0 &&
    b.low > 0 &&
    b.low <= Math.min(b.open, b.close) &&
    b.high >= Math.max(b.open, b.close)
  );
}

export function netReturn(side: Direction, entry: number, exit: number) {
  const sign = side === "Long" ? 1 : -1;
  const filledEntry = entry * (1 + SLIP * sign);
  const filledExit = exit * (1 - SLIP * sign);
  return (100 * ((filledExit - filledEntry) * sign - (filledExit + filledEntry) * TAKER)) / entry;
}

// Solve netReturn(entry, target) = ratio × |netReturn(entry, stop)|.
// The exit fee depends on the exit price. Apply both sides' costs before
// sizing the target, then round outwards by a few floating-point units.
export function targetFor(side: Direction, entry: number, stop: number, ratio: RadarRatio) {
  const sign = side === "Long" ? 1 : -1;
  if (
    (ratio !== 2 && ratio !== 3) ||
    !Number.isFinite(entry) ||
    !Number.isFinite(stop) ||
    entry <= 0 ||
    stop <= 0 ||
    sign * (entry - stop) <= 0
  )
    return NaN;
  const risk = -netReturn(side, entry, stop) / 100;
  const aim =
    entry * ((ratio * risk + (sign + TAKER) * (1 + sign * SLIP)) / ((sign - TAKER) * (1 - sign * SLIP)));
  const target = aim * (1 + sign * Number.EPSILON * 8);
  return Number.isFinite(target) && target > 0 && sign * (target - entry) > 0 ? target : NaN;
}
export function pricePlan(p: ScalpPlan, ratio: RadarRatio, entry = p.entry): ScalpPlan {
  const target = targetFor(p.side, entry, p.stop, ratio);
  return {
    ...p,
    entry,
    ratio,
    target,
    risk: -netReturn(p.side, entry, p.stop),
    reward: netReturn(p.side, entry, target),
  };
}

export function readScalp(
  input: Candle[],
  time: number,
  entry: number,
  interval = STEP,
): ScalpRead | null {
  if (
    input.length < HISTORY ||
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isSafeInteger(time) ||
    !Number.isSafeInteger(interval) ||
    interval < STEP ||
    interval % STEP ||
    time % interval
  )
    return null;
  const bars = input.slice(-HISTORY);
  if (
    bars.some(
      (bar, i) => !validBar(bar) || bar.closed === false || bar.time !== time - (HISTORY - i) * interval,
    )
  )
    return null;
  const last = bars[HISTORY - 1];
  let fast = bars[0].close,
    slow = fast,
    past = slow,
    priorFast = fast;
  let high = -Infinity,
    low = Infinity,
    volume = 0,
    atr = 0;
  let totalRange = bars[0].high - bars[0].low,
    totalVolume = bars[0].volume;
  let recentRange = 0,
    recentVolume = 0;
  for (let i = 1; i < HISTORY; i++) {
    const b = bars[i],
      prev = bars[i - 1];
    totalRange += b.high - b.low;
    totalVolume += b.volume;
    if (i >= HISTORY - 3) {
      recentRange += b.high - b.low;
      recentVolume += b.volume;
    }
    priorFast = fast;
    fast += ((b.close - fast) * 2) / 10;
    slow += ((b.close - slow) * 2) / 22;
    if (i === HISTORY - 5) past = slow;
    if (i >= HISTORY - 14) atr += Math.max(b.high, prev.close) - Math.min(b.low, prev.close);
    if (i < HISTORY - 1 && i >= HISTORY - 21) volume += b.volume;
    if (i < HISTORY - 1 && i >= HISTORY - 13) {
      high = Math.max(high, b.high);
      low = Math.min(low, b.low);
    }
  }
  atr /= 14;
  const volumeRatio = volume > 0 ? (20 * last.volume) / volume : 0;
  const trend = fast > slow && slow > past ? "Up" : fast < slow && slow < past ? "Down" : "Flat";
  // The three most recent CLOSED bars versus the last 48 closed bars.
  const activity = {
    range: totalRange > 0 ? (recentRange * HISTORY) / (3 * totalRange) : 0,
    volume: totalVolume > 0 ? (recentVolume * HISTORY) / (3 * totalVolume) : 0,
  };
  const read: ScalpRead = {
    activity,
    plan: null,
    reason: "",
    trend,
    volumeRatio,
    atrPct: (100 * atr) / last.close,
    range: [low, high],
  };
  const wait = (reason: string) => ({ ...read, reason });
  if (!(atr > 0) || !volume || !last.volume || high === low) return wait("Quiet or empty candles");
  if (Math.abs(entry / last.close - 1) > 0.003) return wait("Opening gap above 0.3%");
  if (atr / entry > 0.016 || last.high - last.low > 3 * atr) return wait("Volatility outside the model");
  if (trend === "Flat") return wait("Waiting for a trend");
  const sign = trend === "Up" ? 1 : -1;
  if (sign * (last.close - last.open) <= 0 || sign * (last.close - fast) <= 0)
    return wait("Waiting for a trend close");
  const prev = bars[HISTORY - 2];
  const broke = sign === 1 ? last.close > high : last.close < low;
  const reclaimed = sign * (prev.close - priorFast) <= 0;
  if (!broke && !reclaimed) return wait("No range break or EMA reclaim");
  if (volumeRatio < (broke ? 1.15 : 0.9)) return wait("Volume below trigger");
  const side: Direction = sign === 1 ? "Long" : "Short";
  const pattern: Pattern = broke ? "Breakout" : "Pullback";
  const distance = Math.max(entry * 0.0035, atr * 1.2);
  const stop = entry - sign * distance;
  const target = targetFor(side, entry, stop, DEFAULT_RATIO);
  if (!Number.isFinite(target)) return wait("Target outside valid prices");
  const risk = -netReturn(side, entry, stop);
  const reward = netReturn(side, entry, target);
  // Illustrative margin multiple only. Cap modeled loss at 3% of margin before
  // gaps. No liquidation, borrowing, funding or exchange execution is assumed.
  const leverage = Math.max(1, Math.min(5, Math.floor(3 / risk)));
  // Keep every base trigger for cooldown and comparison. Selection never
  // changes the entry, stop, target or exit rule on a retained setup.
  const metrics = {
    turnover: (totalVolume / HISTORY) * entry,
    move48: (sign * (last.close - bars[0].open)) / atr,
    move24: (sign * (last.close - bars[HISTORY - 24].open)) / atr,
    wick: (sign === 1 ? last.high - last.close : last.close - last.low) / atr,
  };
  const rejected = entryScreen(side, { ...metrics, ...activity, atrPct: read.atrPct });
  return {
    ...read,
    plan: {
      time,
      side,
      pattern,
      ratio: DEFAULT_RATIO,
      focused: passesFocus(read.atrPct, activity),
      selection: {
        ...metrics,
        qualifies: rejected === null,
        reason: rejected ?? (side === "Long" ? "Quiet expansion" : "Liquid decline"),
      },
      regime: regime(read.atrPct),
      entry,
      stop,
      target,
      risk,
      reward,
      leverage,
    },
    reason: broke ? "12-bar range break" : "9 EMA reclaimed",
  };
}

// A gap beyond the stop fills at the open, a favorable gap is capped at target.
// Without intrabar ordering a simultaneous touch is scored as a stop.
export function touched(p: ScalpPlan, bar: Pick<Candle, "open" | "high" | "low">) {
  const long = p.side === "Long";
  if (long ? bar.open <= p.stop : bar.open >= p.stop)
    return { outcome: "Stop" as const, exit: bar.open };
  if (long ? bar.open >= p.target : bar.open <= p.target)
    return { outcome: "Target" as const, exit: p.target };
  if (long ? bar.low <= p.stop : bar.high >= p.stop) return { outcome: "Stop" as const, exit: p.stop };
  if (long ? bar.high >= p.target : bar.low <= p.target)
    return { outcome: "Target" as const, exit: p.target };
  return null;
}

function round(n: number) {
  return Number(n.toPrecision(11));
}
// Higher-timeframe replays still observe every available five-minute candle
// for price ordering. Indexes always refer to five-minute observation bars.
export function settle(p: ScalpPlan, future: Candle[], limit = HOLD): Trial | null {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > HOLD * 288) return null;
  for (let i = 0; i < limit; i++) {
    const bar = future[i];
    if (
      !bar ||
      !validBar(bar) ||
      bar.closed === false ||
      bar.time !== p.time + i * STEP ||
      (!i && bar.open !== p.entry)
    )
      return null;
    const hit = touched(p, bar);
    if (!hit && i + 1 < limit) continue;
    const exit = hit?.exit ?? bar.close;
    return [
      p.time,
      p.side,
      p.pattern,
      round(p.entry),
      round(p.stop),
      round(p.target),
      p.leverage,
      hit?.outcome ?? "Timeout",
      round(exit),
      i + 1,
      round(netReturn(p.side, p.entry, exit)),
      p.regime,
      p.focused ? 1 : 0,
      p.selection?.qualifies ? 1 : 0,
    ];
  }
  return null;
}

// Cooldown depends on the previous five raw closes, never on a future exit.
// It can be reconstructed identically from a rolling live window or an archive.
export function scanScalp(input: Candle[], time: number, entry: number, interval = STEP) {
  const read = readScalp(input, time, entry, interval);
  if (!read?.plan) return read;
  if (input.length < HISTORY + HOLD - 1) return null;
  for (let i = 1; i < HOLD; i++) {
    const prior = readScalp(
      input.slice(-HISTORY - i, -i),
      time - i * interval,
      input[input.length - i].open,
      interval,
    );
    if (!prior) return null;
    if (prior.plan?.pattern === read.plan.pattern && prior.plan.side === read.plan.side)
      return { ...read, plan: null, reason: "Repeat setup within " + (interval * HOLD) / 60 + " min" };
  }
  return read;
}

// Continue from the end of the comparison window until the first price exit.
// Index into the original data to avoid repeatedly copying the rest of the archive.
export function followLevels(
  p: ScalpPlan,
  bars: Candle[],
  index: number,
  trial: Trial,
  until = Infinity,
): ReplayTrial {
  if (trial[7] !== "Timeout") return trial;
  let count = trial[9];
  for (; index + count < bars.length; count++) {
    const bar = bars[index + count];
    if (
      bar.time >= until ||
      bar.time !== p.time + count * STEP ||
      bar.closed === false ||
      !validBar(bar)
    )
      break;
    const hit = touched(p, bar);
    if (hit)
      return [
        p.time,
        p.side,
        p.pattern,
        round(p.entry),
        round(p.stop),
        round(p.target),
        p.leverage,
        hit.outcome,
        round(hit.exit),
        count + 1,
        round(netReturn(p.side, p.entry, hit.exit)),
        p.regime,
        p.focused ? 1 : 0,
        p.selection?.qualifies ? 1 : 0,
      ];
  }
  return [
    p.time,
    p.side,
    p.pattern,
    round(p.entry),
    round(p.stop),
    round(p.target),
    p.leverage,
    "Unresolved",
    null,
    count,
    null,
    p.regime,
    p.focused ? 1 : 0,
    p.selection?.qualifies ? 1 : 0,
  ];
}

export function replayScalps(
  bars: Candle[],
  ratio: RadarRatio = DEFAULT_RATIO,
  exit: "levels" | "window" = "levels",
) {
  const trades: ReplayTrial[] = [];
  // Require a complete horizon even if a setup would win in the first bar.
  // This avoids selectively counting quick wins at gaps or at the file end.
  for (let i = HISTORY + HOLD - 1; i + HOLD <= bars.length; i++) {
    const bar = bars[i];
    const plan = scanScalp(bars.slice(i - HISTORY - HOLD + 1, i), bar.time, bar.open)?.plan;
    if (!plan) continue;
    const p = ratio === plan.ratio ? plan : pricePlan(plan, ratio);
    const next = bars.slice(i, i + HOLD);
    if (next.some((b, j) => !validBar(b) || b.closed === false || b.time !== p.time + j * STEP))
      continue;
    const result = settle(p, next);
    if (result) trades.push(exit === "levels" ? followLevels(p, bars, i, result) : result);
  }
  return trades;
}

export function summarizeScalps(sample: ReplayTrial[]): Study {
  const trials = sample.filter((t): t is Trial => t[7] !== "Unresolved");
  const count = trials.length;
  const hits = trials.filter((t) => t[7] === "Target").length;
  const stops = trials.filter((t) => t[7] === "Stop").length;
  const positive = trials.filter((t) => t[10] > 0).length;
  const mean = count ? round(trials.reduce((sum, t) => sum + t[10], 0) / count) : null;
  const summary = { count, hits, stops, positive, mean, unresolved: sample.length - count };
  if (count < MIN_TRIALS) return { ...summary, estimate: null, interval: null };
  // Wilson interval for the observed proportion. Overlapping trades and
  // common market events mean these observations can be correlated.
  const z = 1.959964,
    rate = hits / count,
    denom = 1 + (z * z) / count;
  const center = (rate + (z * z) / (2 * count)) / denom;
  const half = (z * Math.sqrt((rate * (1 - rate)) / count + (z * z) / (4 * count * count))) / denom;
  return {
    ...summary,
    estimate: 100 * rate,
    interval: [Math.max(0, 100 * (center - half)), Math.min(100, 100 * (center + half))],
  };
}

export function makeEvidence(
  bars: Candle[],
  source: SpotSource,
  trials: ReplayTrial[],
  ratio: RadarRatio = DEFAULT_RATIO,
): Evidence {
  const sets: Record<string, Study> = {};
  for (const pattern of ["Breakout", "Pullback"])
    for (const side of ["Long", "Short"]) {
      const group = trials.filter((t) => t[1] === side && t[2] === pattern);
      for (const speed of ["Calm", "Normal", "Fast"]) {
        const exact = group.filter((t) => t[11] === speed);
        sets[pattern + side + speed] = summarizeScalps(exact);
        sets[pattern + side + speed + "Selective"] = summarizeScalps(exact.filter((t) => t[13] === 1));
        sets[pattern + side + speed + "Focused"] = summarizeScalps(exact.filter((t) => t[12] === 1));
      }
    }
  return {
    ratio,
    start: bars[0].time,
    end: bars[bars.length - 1].time + STEP,
    source,
    bars: bars.length,
    sets,
  };
}

export function studyFor(
  p: ScalpPlan,
  source: SpotSource,
  archive?: Evidence,
  mode: RadarMode = p.focused ? "focused" : "all",
): Study | null {
  if (
    !archive ||
    p.ratio !== archive.ratio ||
    archive.source !== source ||
    p.time < archive.end ||
    p.time - archive.end > MAX_AGE
  )
    return null;
  if (mode === "selective" && !p.selection?.qualifies) return null;
  const suffix = mode === "selective" ? "Selective" : mode === "focused" ? "Focused" : "";
  return archive.sets[p.pattern + p.side + p.regime + suffix] ?? null;
}
