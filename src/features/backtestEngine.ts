import type { Candle } from "@/lib/market";
import type { Strategy, Operand, Condition, Clause } from "./strategyText";

export type TestSettings = {
  start: number;
  end: number;
  balance: number;
  leverage: number;
  risk: number;
  stop: number;
  reward: number;
  fee: number;
};

export type BacktestResult = {
  cash: number;
  drawdown: number;
  fees: number;
  trades: {
    from: number;
    to: number;
    exitBar: number; // Candle open in UNIX seconds, including intrabar exits.
    entry: number;
    exit: number;
    profit: number;
    fees: number;
    reason: string;
  }[];
  curve: number[];
  count: number;
};

type Reader = (index: number) => number;

function validate(settings: TestSettings, side: Strategy["side"], minutes: number) {
  const { start, end, balance, leverage, risk, stop, reward, fee } = settings;
  if (
    !Number.isSafeInteger(minutes) ||
    minutes < 1 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start
  )
    throw Error("Choose a valid interval and date range.");
  if (!Number.isFinite(balance) || balance <= 0) throw Error("Enter a positive starting balance.");
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 20)
    throw Error("Choose whole-number leverage from 1× to 20×.");
  if (!Number.isFinite(risk) || risk <= 0 || risk > 100)
    throw Error("Risk must be above 0% and at most 100%.");
  if (!Number.isFinite(stop) || stop <= 0 || stop >= 100 / leverage)
    throw Error("Set a positive stop closer than the liquidation price, or lower leverage.");
  if (
    !Number.isFinite(reward) ||
    reward <= 0 ||
    !Number.isFinite(stop * reward) ||
    (side === "Short" && stop * reward >= 100)
  )
    throw Error("Choose a positive reward multiple that leaves a positive target price.");
  if (!Number.isFinite(fee) || fee < 0 || fee > 5)
    throw Error("Fees must be between 0% and 5% per side.");
  if (side !== "Long" && side !== "Short") throw Error("Choose a long or short strategy.");
}

function windowBars(bars: Candle[], start: number, end: number, step: number) {
  let first = -1;
  let length = 0;
  for (const b of bars) {
    if (b.time + step > end) break;
    if (
      !Number.isSafeInteger(b.time) ||
      b.time < 0 ||
      (length && b.time - bars[length - 1].time !== step) ||
      ![b.open, b.high, b.low, b.close].every((n) => Number.isFinite(n) && n > 0) ||
      b.low > Math.min(b.open, b.close) ||
      b.high < Math.max(b.open, b.close) ||
      !Number.isFinite(b.volume) ||
      b.volume < 0
    )
      throw Error("Missing, invalid or out-of-order candles. Reload the market history.");
    if (first < 0 && b.time >= start) first = length;
    length++;
  }
  if (first < 0 || length - first < 2) throw Error("Select a period with at least two complete candles.");
  if (bars[first].time - start >= step || end - bars[length - 1].time >= 2 * step)
    throw Error("Market history does not cover the requested period.");
  return { first, length };
}

// The deque holds the best prior high or low at its front. Add each bar only
// after emitting its level, so today's high cannot raise its own breakout test.
function channel(bars: Candle[], period: number, high: boolean, values: Float64Array) {
  const prices = (i: number) => (high ? bars[i].high : bars[i].low);
  const queue = new Int32Array(values.length);
  let head = 0,
    tail = 0;
  for (let i = 0; i < values.length; i++) {
    if (head < tail && queue[head] < i - period) head++;
    if (i >= period) values[i] = prices(queue[head]);
    while (
      head < tail &&
      (high ? prices(queue[tail - 1]) <= prices(i) : prices(queue[tail - 1]) >= prices(i))
    )
      tail--;
    queue[tail++] = i;
  }
}

function indicator(bars: Candle[], length: number, kind: string, period: number) {
  if (!Number.isInteger(period) || period < 2 || period > 500)
    throw Error("Indicator periods must be whole numbers from 2 to 500.");
  const values = new Float64Array(length).fill(NaN);
  if (kind === "highest" || kind === "lowest") {
    channel(bars, period, kind === "highest", values);
  } else if (kind === "rsi") {
    let gain = 0,
      loss = 0;
    for (let i = 1; i < length; i++) {
      const move = bars[i].close - bars[i - 1].close;
      const n = Math.min(i, period);
      gain += (Math.max(move, 0) - gain) / n;
      loss += (Math.max(-move, 0) - loss) / n;
      if (i >= period) values[i] = gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
    }
  } else if (kind === "sma" || kind === "ema") {
    let sum = 0;
    const alpha = 2 / (period + 1);
    for (let i = 0; i < length; i++) {
      if (i >= period && kind === "ema") {
        values[i] = values[i - 1] + (bars[i].close - values[i - 1]) * alpha;
      } else {
        sum += bars[i].close;
        if (i >= period) sum -= bars[i - period].close;
        if (i + 1 >= period) values[i] = sum / period;
      }
    }
  } else throw Error("Unsupported indicator.");
  return values;
}

function compile(bars: Candle[], length: number, rules: Strategy) {
  const cache = new Map<string, Float64Array>();
  function read(operand: Operand): Reader {
    if (operand.kind === "close") return (i) => bars[i].close;
    if (operand.kind === "number") {
      if (!Number.isFinite(operand.value)) throw Error("Use finite rule values.");
      return () => operand.value;
    }
    const key = operand.kind + operand.period;
    let values = cache.get(key);
    if (!values) {
      values = indicator(bars, length, operand.kind, operand.period);
      cache.set(key, values);
    }
    return (i) => values[i];
  }
  function condition({ left, op, right }: Condition) {
    const a = read(left),
      b = read(right);
    const compare = (i: number) => {
      const x = a(i),
        y = b(i);
      // Repeated decimal closes can differ from their own mean by a rounding error.
      // Scale the tolerance to the quote, including very low-priced assets.
      if (!Number.isFinite(x) || !Number.isFinite(y)) return NaN;
      const delta = x - y;
      return Math.abs(delta) <= 1e-12 * Math.max(Math.abs(x), Math.abs(y)) ? 0 : delta;
    };
    // Unavailable warm-up values compare as NaN until both indicators are ready.
    switch (op) {
      case "above":
        return (i: number) => compare(i) > 0;
      case "below":
        return (i: number) => compare(i) < 0;
      case "atLeast":
        return (i: number) => compare(i) >= 0;
      case "atMost":
        return (i: number) => compare(i) <= 0;
      case "crossAbove":
        return (i: number) => i > 0 && compare(i - 1) <= 0 && compare(i) > 0;
      case "crossBelow":
        return (i: number) => i > 0 && compare(i - 1) >= 0 && compare(i) < 0;
      default:
        throw Error("Unsupported rule comparison.");
    }
  }
  // Compile the clause tree once. Each side has its own condition budget,
  // while repeated indicators reuse the same cached history across both sides.
  function compileSide(clauses: Clause[]) {
    let leaves = 0;
    function group(items: Clause[], depth: number, any: boolean): (i: number) => boolean {
      if (depth > 8) throw Error("Use at most eight nested groups.");
      if (!Array.isArray(items) || !items.length) throw Error("A rule group needs a condition.");
      if (items.length > 8) throw Error("Use at most eight conditions per side.");
      const tests = items.map((item) => {
        if ("any" in item) return group(item.any, depth + 1, true);
        if ("all" in item) return group(item.all, depth + 1, false);
        if (++leaves > 8) throw Error("Use at most eight conditions per side.");
        return condition(item);
      });
      // Short-circuit without allocating a callback for each candle.
      if (any)
        return (i) => {
          for (const test of tests) if (test(i)) return true;
          return false;
        };
      return (i) => {
        for (const test of tests) if (!test(i)) return false;
        return true;
      };
    }
    return group(clauses, 0, false);
  }
  if (!rules.entry.length) throw Error("Include an entry rule.");
  return {
    enter: compileSide(rules.entry),
    leave: rules.exit.length ? compileSide(rules.exit) : () => false,
  };
}

export function simulate(
  bars: Candle[],
  minutes: number,
  rules: Strategy,
  settings: TestSettings,
): BacktestResult {
  validate(settings, rules.side, minutes);
  const step = minutes * 60;
  const { start, end, balance, leverage, risk, stop, reward, fee } = settings;
  const { first, length } = windowBars(bars, start, end, step);
  const { enter, leave } = compile(bars, length, rules);
  const d = rules.side === "Long" ? 1 : -1;
  const rate = fee / 100;
  const trades: BacktestResult["trades"] = [];
  const curve = [balance];
  let cash = balance,
    peak = balance,
    fees = 0,
    drawdown = 0;

  function open(b: Candle) {
    const entry = b.open;
    const distance = entry * (stop / 100);
    const liquidation = entry - d * (entry / leverage);
    // Risk is the loss at the stop before fees. Reserve margin and both fees at
    // the worst possible exit so even a liquidation gap cannot overdraw cash.
    const cap = cash / (1 / leverage + rate * (1 + liquidation / entry));
    const size = Math.min(cash * (risk / stop), cap);
    const stopPrice = entry - d * distance;
    const target = entry + d * distance * reward;
    if (
      ![size, stopPrice, target].every((x) => Number.isFinite(x) && x > 0) ||
      stopPrice === entry ||
      target === entry
    )
      throw Error("Position size or price is outside the supported numeric range.");
    return { from: b.time, entry, size, stopPrice, target, liquidation };
  }

  type Position = ReturnType<typeof open>;
  function net(p: Position, price: number) {
    return p.size * d * ((price - p.entry) / p.entry) - p.size * rate;
  }

  function close(p: Position, exit: number, exitBar: number, reason: string, at: "open" | "close") {
    const to = at === "open" ? exitBar : exitBar + step;
    const exitFee = p.size * rate * (exit / p.entry);
    const paid = p.size * rate + exitFee;
    const pnl = net(p, exit) - exitFee;
    // Avoid opening another position with a floating-point residue after liquidation.
    const profit = cash + pnl <= Number.EPSILON * cash * 64 ? -cash : pnl;
    if (!Number.isFinite(paid + fees) || !Number.isFinite(cash + profit))
      throw Error("Trade value exceeds the supported range.");
    cash += profit;
    fees += paid;
    trades.push({ from: p.from, to, exitBar, entry: p.entry, exit, profit, fees: paid, reason });
  }

  function record(equity: number) {
    if (!Number.isFinite(equity) || equity < 0) throw Error("Equity is outside the supported range.");
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak);
    curve.push(equity);
  }

  let held: Position | undefined;
  for (let i = first; i < length; i++) {
    const b = bars[i];
    // Signals must come from eligible closed bars, never the warm-up or the fill bar.
    const leaveAtOpen = i > first && held && leave(i - 1);
    if (!held && i > first && cash > 0 && enter(i - 1)) held = open(b);
    if (held) {
      const p = held;
      const adverse = d === 1 ? b.low : b.high;
      const favorable = d === 1 ? b.high : b.low;
      // Resolve observable opening gaps before intrabar touches. Favorable gaps
      // still receive the target, and a bar touching both levels hits the stop first.
      if (d * (b.open - p.liquidation) <= 0) close(p, p.liquidation, b.time, "Liquidation", "open");
      else if (d * (b.open - p.stopPrice) <= 0) close(p, b.open, b.time, "Stop loss", "open");
      else if (d * (b.open - p.target) >= 0) close(p, p.target, b.time, "Take profit", "open");
      else if (leaveAtOpen) close(p, b.open, b.time, "Exit rule", "open");
      else if (d * (adverse - p.stopPrice) <= 0) close(p, p.stopPrice, b.time, "Stop loss", "close");
      else if (d * (favorable - p.target) >= 0) close(p, p.target, b.time, "Take profit", "close");
      else if (i === length - 1) close(p, b.close, b.time, "End of test", "close");
      else {
        record(cash + net(p, b.close));
        continue;
      }
      held = undefined;
    }
    record(cash);
  }
  return { cash, drawdown, fees, trades, curve, count: length - first };
}
