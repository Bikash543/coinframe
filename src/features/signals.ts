import type { Candle } from "@/lib/market";

export type Check = {
  name: string;
  passed: boolean | null;
  target: string;
};

export type Analysis = {
  strong: boolean;
  extended: boolean;
  rangeConflict: boolean;
  alertConflict: boolean;
  deepSweep: boolean;
  rangeEvent: "Low reclaimed" | "High rejected" | null;
  atr: number | null;
  distance: number | null;
  priceTrend: "Bullish" | "Bearish" | "Sideways" | null;
  rangeStatus: "Breakout" | "Breakdown" | "Inside range" | null;
  adx: number | null;
  rangeHigh: number | null;
  rangeLow: number | null;
  direction: "Up" | "Down" | "Flat" | null;
  checks: Check[];
  state: "Long bias" | "Short bias" | "Wait" | "Unavailable";
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  volumeRatio: number | null;
  priceChange: number | null;
  close: number | null;
  minutes: number | null;
  closedAt: number | null;
  reason: string;
};

function unavailable(reason: string): Analysis & { state: "Unavailable" } {
  return {
    state: "Unavailable",
    strong: false,
    extended: false,
    rangeConflict: false,
    alertConflict: false,
    deepSweep: false,
    priceTrend: null,
    rangeEvent: null,
    atr: null,
    distance: null,
    rangeStatus: null,
    adx: null,
    rangeHigh: null,
    rangeLow: null,
    direction: null,
    checks: [],
    emaFast: null,
    emaSlow: null,
    rsi: null,
    volumeRatio: null,
    priceChange: null,
    close: null,
    minutes: null,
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

// Wilder's directional movement. The first ADX needs 14 DX readings
// after the initial 14 changes. True range cancels in the DX ratio.
function movement(rows: Candle[]) {
  let plus = 0,
    minus = 0,
    adx = 0;
  for (let i = 1; i < rows.length; i++) {
    const up = rows[i].high - rows[i - 1].high;
    const down = rows[i - 1].low - rows[i].low;
    const period = Math.min(14, i);
    plus += ((up > 0 && up > down ? up : 0) - plus) / period;
    minus += ((down > 0 && down > up ? down : 0) - minus) / period;
    if (i < 14) continue;
    const dx = plus + minus === 0 ? 0 : 100 * (Math.abs(plus - minus) / (plus + minus));
    adx += (dx - adx) / Math.min(i - 13, 14);
  }
  return { adx: rows.length >= 28 ? adx : null, direction: Math.sign(plus - minus) };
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

export type SpotCondition = Omit<Analysis, "state"> & {
  state: "Rising" | "Falling" | "Wait" | "Unavailable";
};

function usableVolatility(atr: number | null, distance: number | null) {
  return (
    atr !== null &&
    Number.isFinite(atr) &&
    atr > 0 &&
    distance !== null &&
    Number.isFinite(distance) &&
    distance >= 0
  );
}

const missingVolatility = "A positive prior ATR and a finite distance from EMA 9 are required.";
const conflictingAlerts = "The failed break and the pullback warning point in opposite directions.";

// Raw spot momentum remains available for comparison with the guarded rule.
function momentumWarning(row: Pick<Analysis, "alertConflict" | "extended" | "rangeConflict">) {
  if (row.alertConflict) return conflictingAlerts;
  if (row.extended)
    return "The close is at least 2 ATR from EMA 9 on at least 2× volume. Momentum is stretched.";
  if (row.rangeConflict)
    return "The candle closed back inside the range against the momentum signal.";
  return null;
}

export function confirmInterest(spot: SpotCondition, oiChange: number | null): Analysis {
  if (spot.state === "Unavailable") return unavailable(spot.reason);
  if (!usableVolatility(spot.atr, spot.distance)) return unavailable(missingVolatility);
  const oi = oiChange !== null && Number.isFinite(oiChange) ? oiChange > 0 : null;
  const checks = [...spot.checks];
  checks.splice(3, 0, { name: "Open interest", passed: oi, target: "Above 0%" });
  const warning = momentumWarning(spot);
  if (warning) return { ...spot, checks, strong: false, state: "Wait", reason: warning };
  if (spot.state === "Wait" || !oi) {
    const reason =
      spot.state === "Wait"
        ? spot.reason
        : oi === null
          ? "Waiting for open interest at this close."
          : "Open interest was flat or fell.";
    return { ...spot, checks, strong: false, state: "Wait", reason };
  }
  return {
    ...spot,
    checks,
    state: spot.state === "Rising" ? "Long bias" : "Short bias",
    reason: spot.strong
      ? "All four core checks passed, with a strong trend and a close outside the previous range."
      : "Price, RSI, volume and open interest agree. The breakout checks are incomplete.",
  };
}

export function spotConditions(candles: Candle[], minutes: number, now: number): SpotCondition {
  if (![5, 15, 60, 240, 1440].includes(minutes) || !Number.isFinite(now) || now <= 0) {
    return unavailable("Choose a supported chart interval with a valid timestamp.");
  }
  const step = minutes * 60;
  const boundary = Math.floor(now / (step * 1000)) * step;
  if (!Array.isArray(candles) || !Number.isSafeInteger(boundary * 1000) || boundary <= 0)
    return unavailable("Candle history or closing time is invalid.");
  // Ignore the current, still-forming candle, including any provisional values.
  // The scanner requests 120 bars including the developing one. Keep the
  // same completed window if the next provisional bar hasn't arrived yet.
  const end = candles.length - (candles.at(-1)?.time === boundary ? 1 : 0);
  const rows = candles.slice(Math.max(0, end - 119), end);
  if (rows.length < 21) return unavailable("At least 21 closed candles are needed.");
  const last = rows[rows.length - 1];
  if (last?.closed === false) return unavailable("The exchange has not finalized this candle yet.");
  if (last?.time !== boundary - step) return unavailable("The latest closed candle is missing or stale.");
  for (const [index, bar] of rows.entries()) {
    if (
      !bar ||
      (bar.closed !== undefined && bar.closed !== true) ||
      bar.time < 0 ||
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
  const prior = rows.slice(-21, -1);
  const rangeHigh = Math.max(...prior.map((b) => b.high));
  const rangeLow = Math.min(...prior.map((b) => b.low));
  // Compare with completed ranges only. The current impulse cannot inflate
  // its own volatility baseline or lower the relative volume threshold.
  const atr =
    rows.slice(-15, -1).reduce((sum, bar, i) => {
      const prev = rows[rows.length - 16 + i].close;
      return sum + (Math.max(bar.high, prev) - Math.min(bar.low, prev));
    }, 0) / 14;
  const distance = Math.abs(last.close - emaFast) / atr;
  if (!usableVolatility(atr, distance)) return unavailable(missingVolatility);
  const rangeEvent = rejectedLevel(last, rangeLow, rangeHigh, volumeRatio);
  const move = movement(rows);
  const side = Math.sign(emaFast - emaSlow);
  const direction: Analysis["direction"] = side > 0 ? "Up" : side < 0 ? "Down" : "Flat";
  const priceTrend =
    side > 0 && last.close > emaFast
      ? "Bullish"
      : side < 0 && last.close < emaFast
        ? "Bearish"
        : "Sideways";
  const rangeStatus =
    last.close > rangeHigh ? "Breakout" : last.close < rangeLow ? "Breakdown" : "Inside range";
  const trend = priceTrend !== "Sideways" && priceChange * side > 0;
  const momentum = side > 0 ? rsi >= 55 : side < 0 && rsi <= 45;
  const volume = volumeRatio >= 1.2;
  const trending = move.adx === null ? null : move.adx > 25 && move.direction === side && side !== 0;
  const breakout = side > 0 ? rangeStatus === "Breakout" : side < 0 && rangeStatus === "Breakdown";
  const checks = [
    {
      name: "Price trend",
      passed: trend,
      target: side > 0 ? "Up, above EMA 9" : side < 0 ? "Down, below EMA 9" : "Needs a trend",
    },
    {
      name: "RSI (14)",
      passed: momentum,
      target: side > 0 ? "At least 55" : side < 0 ? "45 or below" : "Needs a trend",
    },
    { name: "Relative volume", passed: volume, target: "At least 1.2×" },
    { name: "Trend strength", passed: trending, target: "ADX > 25, DI aligned" },
    {
      name: "Range break",
      passed: breakout,
      target: side > 0 ? "Above prior 20 highs" : side < 0 ? "Below prior 20 lows" : "Needs a trend",
    },
  ];
  const ready = trend && momentum && volume;
  const extended = ready && distance >= 2 && volumeRatio >= 2;
  const rangeConflict = ready && rangeEvent === (side > 0 ? "High rejected" : "Low reclaimed");
  // The pullback warning points against the impulse. A sweep in the
  // impulse direction therefore contradicts that warning, at any depth.
  const alertConflict = extended && rangeEvent !== null && !rangeConflict;
  const sweep =
    rangeEvent === "Low reclaimed"
      ? rangeLow - last.low
      : rangeEvent === "High rejected"
        ? last.high - rangeHigh
        : 0;
  // Use the range and volatility from BEFORE the sweep, as in the offline replay.
  const deepSweep = sweep > 0.25 * atr && volumeRatio >= 2;
  return {
    extended,
    rangeConflict,
    alertConflict,
    deepSweep,
    emaFast,
    emaSlow,
    priceTrend,
    rangeStatus,
    rangeEvent,
    atr,
    distance,
    rsi,
    volumeRatio,
    priceChange,
    close: last.close,
    minutes,
    closedAt: boundary * 1000,
    rangeHigh,
    rangeLow,
    adx: move.adx,
    direction,
    checks,
    state: !ready ? "Wait" : side > 0 ? "Rising" : "Falling",
    strong: ready && trending === true && breakout,
    reason: momentumWarning({ alertConflict, extended, rangeConflict }) ??
      (!trend
        ? "Price and the moving averages do not agree."
        : !momentum
          ? "RSI does not confirm the trend."
          : !volume
            ? "Volume is below 1.2× the previous 20-bar average."
            : "The spot price, momentum and volume agree."),
  };
}

// A failed break needs a single-sided sweep, a close back inside the
// old range, a directional body and a finish in the outer third of the bar.
export function rejectedLevel(bar: Candle, low: number, high: number, volumeRatio: number) {
  if (
    (bar.closed !== undefined && bar.closed !== true) ||
    ![low, high, volumeRatio, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) ||
    !(volumeRatio >= 1.2) ||
    !(low > 0 && low < high) ||
    bar.low <= 0 ||
    bar.high < Math.max(bar.open, bar.close) ||
    bar.low > Math.min(bar.open, bar.close) ||
    !(bar.high > bar.low) ||
    bar.close <= low ||
    bar.close >= high
  )
    return null;
  const finish = (bar.close - bar.low) / (bar.high - bar.low);
  if (bar.low < low && bar.high <= high && bar.close > bar.open && finish >= 2 / 3)
    return "Low reclaimed" as const;
  if (bar.high > high && bar.low >= low && bar.close < bar.open && finish <= 1 / 3)
    return "High rejected" as const;
  return null;
}

export type SignalMatch = {
  strong: boolean;
  pullbackRisk: boolean;
  deepSweep: boolean;
  adx: number | null;
  symbol: string;
  side: "Bullish" | "Bearish";
  priceChange: number;
  oiChange: number | null;
  spotSource?: "Binance" | "Bybit" | "Gate";
  oiSource?: "Binance" | "Bybit" | "Gate";
  distance: number | null;
  rangeEvent: Analysis["rangeEvent"];
  volumeRatio: number;
  rsi: number;
};

// A chart reading describes the last closed bar. The signal scanner remains
// stricter because it also requires momentum, volume and futures confirmation.
export function chartTrend(candles: Candle[], minutes: number, now: number) {
  const reading = spotConditions(candles, minutes, now);
  if (
    !reading.priceTrend ||
    !reading.rangeStatus ||
    reading.closedAt === null ||
    reading.rangeHigh === null ||
    reading.rangeLow === null
  )
    return null;
  return {
    direction: reading.priceTrend,
    rangeEvent: reading.rangeEvent,
    alertConflict: reading.alertConflict,
    distance: reading.distance,
    breakout: reading.rangeStatus,
    volume: reading.volumeRatio,
    closedAt: reading.closedAt,
    low: reading.rangeLow,
    high: reading.rangeHigh,
    adx: reading.adx,
    rsi: reading.rsi,
  };
}

export function againstTrend(
  direction: "Bullish" | "Bearish" | "Sideways" | undefined,
  side: "Long" | "Short",
) {
  return (direction === "Bullish" && side === "Short") || (direction === "Bearish" && side === "Long");
}

// Keep price-only observations in their own list. Missing contract data
// must never upgrade them to open-interest-confirmed momentum.
export function scanRow(symbol: string, spot: SpotCondition, change: number | null, end: number) {
  if (
    spot.closedAt !== end ||
    !usableVolatility(spot.atr, spot.distance) ||
    spot.priceChange === null ||
    spot.rsi === null ||
    spot.volumeRatio === null
  )
    return null;
  if (spot.alertConflict) return [];
  const oiChange = change !== null && Number.isFinite(change) ? change : null;
  const analysis = confirmInterest(spot, oiChange);
  const base = {
    symbol,
    pullbackRisk: false,
    deepSweep: false,
    priceChange: spot.priceChange,
    volumeRatio: spot.volumeRatio,
    adx: spot.adx,
    rsi: spot.rsi,
    distance: spot.distance,
    oiChange,
  };
  const matches: SignalMatch[] = [];
  if (analysis.state === "Long bias" || analysis.state === "Short bias") {
    matches.push({
      ...base,
      side: analysis.state === "Long bias" ? "Bullish" : "Bearish",
      strong: analysis.strong,
      rangeEvent: null,
    });
  }
  if (spot.extended)
    matches.push({
      ...base,
      side: spot.state === "Rising" ? "Bearish" : "Bullish",
      strong: false,
      pullbackRisk: true,
      rangeEvent: null,
    });
  if (spot.rangeEvent)
    matches.push({
      ...base,
      deepSweep: spot.deepSweep,
      side: spot.rangeEvent === "Low reclaimed" ? "Bullish" : "Bearish",
      strong: false,
      rangeEvent: spot.rangeEvent,
    });
  return matches;
}

export type ScanFilter = "Momentum" | "Breakouts" | "Failed breaks" | "Pullback risk";
export type ScanSort = "Relative volume" | "OI change" | "Trend strength" | "EMA distance";
export function scanResults(
  matches: SignalMatch[],
  filter: ScanFilter,
  sort: ScanSort,
  watch?: ReadonlySet<string>,
) {
  const selected = matches.filter(
    (r) =>
      (!watch || watch.has(r.symbol)) &&
      (filter === "Pullback risk"
        ? r.pullbackRisk
        : filter === "Failed breaks"
          ? !!r.rangeEvent
          : !r.pullbackRisk && !r.rangeEvent && (filter === "Momentum" || r.strong)),
  );
  const value = (row: SignalMatch) =>
    sort === "EMA distance"
      ? row.distance == null
        ? null
        : -row.distance
      : sort === "Trend strength"
        ? row.adx
        : sort === "OI change"
          ? row.oiChange
          : row.volumeRatio;
  return selected.sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x == null && y != null) return 1;
    if (x != null && y == null) return -1;
    return (y ?? 0) - (x ?? 0) || b.volumeRatio - a.volumeRatio || a.symbol.localeCompare(b.symbol);
  });
}

type Reading = Analysis | SpotCondition;
type ClosedPeriod = Reading & { minutes: number; closedAt: number; close: number };

function usablePeriod(row: Reading | null): row is ClosedPeriod {
  return (
    row != null &&
    row.state !== "Unavailable" &&
    row.minutes !== null &&
    [5, 15, 60].includes(row.minutes) &&
    row.closedAt !== null &&
    Number.isSafeInteger(row.closedAt) &&
    row.closedAt > 0 &&
    row.closedAt % (row.minutes * 60_000) === 0 &&
    row.close !== null &&
    Number.isFinite(row.close) &&
    row.close > 0 &&
    row.priceTrend != null &&
    Number.isFinite(row.priceChange) &&
    Number.isFinite(row.rsi) &&
    Number.isFinite(row.volumeRatio) &&
    usableVolatility(row.atr, row.distance)
  );
}

function interestCheck(row: Reading) {
  return row.checks?.find((check) => check.name === "Open interest")?.passed;
}

// All three periods need data. Only the selected period and one other
// need rising OI and aligned momentum. A measured flat or falling OI
// reading counts toward coverage but never toward confirmation.
export function timeframeSummary(rows: (Analysis | null)[], selected: number) {
  return summarizeTimeframes(rows, selected, "live");
}

// Historical spot proxy. Coverage counts valid price periods here, and
// the replay never fabricates an OI reading or a confirmed Analysis.
export function spotTimeframeSummary(rows: (SpotCondition | null)[], selected: number) {
  return summarizeTimeframes(rows, selected, "spot");
}

function summarizeTimeframes(rows: (Reading | null)[], selected: number, source: "live" | "spot") {
  const spotOnly = source === "spot";
  const current = rows[selected];
  const samples = rows.filter(usablePeriod);
  const available = spotOnly
    ? samples
    : samples.filter((row) => typeof interestCheck(row) === "boolean");
  const covered = new Set(available.map((row) => row.minutes)).size;
  const result = (title: string, detail: string, side: "up" | "down" | "wait" = "wait") => ({
    title,
    detail,
    side,
    covered,
  });
  if (!usablePeriod(current))
    return result(
      "Waiting for data",
      current?.state === "Unavailable" ? current.reason : "Checking closed candles.",
    );
  if (samples.some((row) => row.alertConflict))
    return result(
      "Conflicting alerts",
      current.alertConflict
        ? conflictingAlerts
        : "A failed break and pullback warning disagree on another timeframe.",
    );
  if (current.extended)
    return result(current.direction === "Up" ? "Pullback risk" : "Rebound risk", current.reason);
  if (rows.length !== 3 || new Set(samples.map((row) => row.minutes)).size !== 3)
    return result("Waiting for data", "Closed candles are needed for 5m, 15m and 1h.");
  const latest = Math.max(...samples.map((row) => row.closedAt));
  const prices = new Map<number, number>();
  for (const row of samples) {
    // Larger intervals can still refer to an earlier close in this snapshot.
    const step = row.minutes * 60_000;
    if (row.closedAt !== Math.floor(latest / step) * step)
      return result("Waiting for data", "The timeframes do not share a current snapshot.");
    if (prices.has(row.closedAt) && prices.get(row.closedAt) !== row.close)
      return result("Conflicting closes", "Timeframes ending together report different close prices.");
    prices.set(row.closedAt, row.close);
  }
  const rising = spotOnly ? "Rising" : "Long bias";
  const falling = spotOnly ? "Falling" : "Short bias";
  const supported = available.filter(
    (row) => !momentumWarning(row) && (spotOnly || interestCheck(row) === true),
  );
  const up = supported.filter((row) => row.state === rising).length;
  const down = supported.filter((row) => row.state === falling).length;
  if (up && down)
    return result("Conflicting signals", "Long and short conditions appear on different timeframes.");
  if (current.state === "Wait" || current.rangeConflict) return result("Wait", current.reason);
  if (samples.some((row) => row.extended))
    return result(
      "Wait",
      "Another timeframe is stretched. Check the pullback warning before relying on momentum.",
    );
  const bullish = current.state === rising;
  const count = bullish ? up : down;
  if (samples.some((row) => row.priceTrend === (bullish ? "Bearish" : "Bullish")))
    return result("Mixed trends", "Another timeframe has an opposing price trend.");
  if (samples.some((row) => row.rangeEvent === (bullish ? "High rejected" : "Low reclaimed")))
    return result("Range conflict", "A failed break on one of the timeframes opposes this move.");
  if (covered !== 3)
    return result("Waiting for data", "Open interest is needed at each of the three candle closes.");
  if (!supported.includes(current))
    return result("Wait", "Open interest must rise on the selected timeframe.");
  const checks = spotOnly ? "three spot checks" : "four momentum checks";
  if ((!bullish && current.state !== falling) || count < 2)
    return result("Single timeframe", "Only the selected timeframe meets all " + checks + ".");
  return result(
    (bullish ? "Bullish" : "Bearish") + (spotOnly ? " spot alignment" : " alignment"),
    count + " of " + rows.length + " timeframes meet all " + checks + ".",
    bullish ? "up" : "down",
  );
}
