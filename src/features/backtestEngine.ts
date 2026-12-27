import { maxLeverage, validLeverage } from "./simulationLimits.mjs";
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
  slippageBps?: number;
  maxHoldBars?: number; // 0 leaves the strategy in charge of exits.
};

export type BacktestResult = {
  cash: number;
  drawdown: number;
  fees: number;
  slippageCost: number; // Already reflected in fill prices and P&L.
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
  const { start, end, balance, leverage, risk, stop, reward, fee, slippageBps = 0 } = settings;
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
  if (!validLeverage(leverage))
    throw Error("Choose whole-number leverage from 1× to " + maxLeverage + "×.");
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
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 100)
    throw Error("Use 0 to 100 whole basis points of slippage per market fill.");
  const { maxHoldBars = 0 } = settings;
  if (!Number.isSafeInteger(maxHoldBars) || maxHoldBars < 0 || maxHoldBars > 288)
    throw Error("Use 1 to 288 candles for a timed exit, or 0 to turn it off.");
  if (side !== "Long" && side !== "Short") throw Error("Choose a long or short strategy.");
}

function windowBars(bars: Candle[], start: number, end: number, step: number) {
  let first = -1;
  let length = 0;
  for (const b of bars) {
    if (b.time + step > end) break;
    if (
      b.closed === false ||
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
  if (first < 0 || length - first < 2)
    throw Error("Select a period with at least two complete candles.");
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
  } else if (kind === "atr") {
    // Wilder ATR seeds with the first n true ranges. Account for opening
    // gaps using the previous close, except on the first available bar.
    let average = 0;
    for (let i = 0; i < length; i++) {
      const { high, low } = bars[i];
      const previous = i ? bars[i - 1].close : low;
      const range = Math.max(high, previous) - Math.min(low, previous);
      average += (range - average) / Math.min(i + 1, period);
      if (i + 1 >= period) values[i] = average;
    }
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
  } else if (kind === "sma" || kind === "ema" || kind === "volumesma") {
    const field = kind === "volumesma" ? "volume" : "close";
    let sum = 0;
    const alpha = 2 / (period + 1);
    for (let i = 0; i < length; i++) {
      if (i >= period && kind === "ema") {
        values[i] = values[i - 1] + (bars[i].close - values[i - 1]) * alpha;
      } else {
        sum += bars[i][field];
        if (i >= period) sum -= bars[i - period][field];
        if (i + 1 >= period) values[i] = sum / period;
      }
    }
  } else throw Error("Unsupported indicator.");
  return values;
}

function compile(bars: Candle[], length: number, rules: Strategy) {
  const cache = new Map<string, Float64Array>();
  function read(operand: Operand): Reader {
    if (operand.kind === "number") {
      if (!Number.isFinite(operand.value)) throw Error("Use finite rule values.");
      return () => operand.value;
    }
    if (!("period" in operand)) {
      const field = operand.kind;
      if (!["open", "high", "low", "close", "volume"].includes(field))
        throw Error("Unsupported candle field.");
      return (i) => bars[i][field];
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

// The risk input sizes the price move before fees. Reserve margin and both fees
// at liquidation so a gap through the stop cannot overdraw available cash.
function sizing(settings: TestSettings, side: Strategy["side"], cash: number) {
  const { leverage, fee, risk, stop } = settings;
  const d = side === "Long" ? 1 : -1;
  const cap = cash / (1 / leverage + (fee / 100) * (2 - d / leverage));
  const desired = cash * (risk / stop);
  return { amount: Math.min(desired, cap), capped: cap < desired };
}

// Decimal prices such as 0.11 can differ by one rounding bit from
// 0.1 + 0.1 * 10%. Count exact touches on both large and sub-cent quotes.
function reached(price: number, level: number, direction: number) {
  const tolerance = 8 * Number.EPSILON * Math.max(Math.abs(price), Math.abs(level));
  return direction * (price - level) >= -tolerance;
}

// Subtracting decimal fills can leave a fraction of a quote tick at fee
// break-even. Avoid counting that rounding error as a win or a loss.
function afterFees(gross: number, fees: number, size: number) {
  const profit = gross - fees;
  return gross > 0 && fees > 0 && Math.abs(profit) <= 8 * Number.EPSILON * size ? 0 : profit;
}

export function firstPosition(settings: TestSettings, side: Strategy["side"]) {
  const size = sizing(settings, side, settings.balance);
  const d = side === "Long" ? 1 : -1;
  const stop = settings.stop / 100;
  const target = stop * settings.reward;
  const rate = settings.fee / 100;
  // Stops and targets are relative to the filled entry. If slippage alone
  // puts the first print through the stop, the exit starts from that print.
  const slip = (settings.slippageBps ?? 0) / 10000;
  const openingLoss = slip / (1 + d * slip);
  const immediateStop = reached(1 - d * openingLoss, 1 - d * stop, -d);
  const trigger = Math.max(stop, openingLoss);
  const distance = Math.min(1 / settings.leverage, trigger + slip * (1 - d * trigger));
  // A profit target is a resting limit. Stop exits are market orders.
  const loss = size.amount * (distance + rate * (2 - d * distance));
  const gain = afterFees(size.amount * target, size.amount * rate * (2 + d * target), size.amount);
  const netReward = !immediateStop && gain > 0 ? gain / loss : null;
  return { ...size, loss, gain, netReward, immediateStop };
}

export function simulate(
  bars: Candle[],
  minutes: number,
  rules: Strategy,
  settings: TestSettings,
): BacktestResult {
  validate(settings, rules.side, minutes);
  const step = minutes * 60;
  const { first, length } = windowBars(bars, settings.start, settings.end, step);
  return execute(bars, step, rules, settings, first, length, compile(bars, length, rules));
}

// All readers are causal. Reuse the same indicator arrays across validation
// runs, but give each run a fresh portfolio and an independent signal window.
function execute(
  bars:Candle[], step:number, rules:Strategy, settings:TestSettings, first:number, length:number,
  {enter,leave}:ReturnType<typeof compile>,
):BacktestResult {
  const {balance,leverage,stop,reward,fee,maxHoldBars=0}=settings;
  const d = rules.side === "Long" ? 1 : -1;
  const rate = fee / 100;
  const slip = (settings.slippageBps ?? 0) / 10000;
  const trades: BacktestResult["trades"] = [];
  const curve = [balance];
  let cash = balance,
    peak = balance,
    fees = 0,
    slippageCost = 0,
    drawdown = 0;

  function open(b: Candle) {
    // Opening fills cannot depend on the later high or low. The modeled
    // executable quote may differ from the recorded spot prints.
    const entry = b.open + d * b.open * slip;
    const distance = entry * (stop / 100);
    const liquidation = entry - d * (entry / leverage);
    const { amount: size } = sizing(settings, rules.side, cash);
    const stopPrice = entry - d * distance;
    const target = entry + d * distance * reward;
    if (
      ![size, stopPrice, target].every((x) => Number.isFinite(x) && x > 0) ||
      stopPrice === entry ||
      target === entry
    )
      throw Error("Position size or price is outside the supported numeric range.");
    slippageCost += size * (Math.abs(entry - b.open) / entry);
    return {
      from: b.time,
      entry,
      size,
      stopPrice,
      target,
      liquidation,
      pendingExit: false,
      lastClose: b.open,
    };
  }

  type Position = ReturnType<typeof open>;
  function net(p: Position, price: number, exitFee = 0) {
    return afterFees(p.size * d * ((price - p.entry) / p.entry), p.size * rate + exitFee, p.size);
  }

  function close(
    p: Position,
    reference: number,
    exitBar: number,
    reason: "Stop loss" | "Take profit" | "Exit rule" | "Time limit" | "End of test",
    at: "open" | "close",
  ) {
    const to = at === "open" ? exitBar : exitBar + step;
    const limit = reason === "Take profit";
    const fill = limit ? reference : reference - d * reference * slip;
    const liquidated = reached(fill, p.liquidation, -d);
    const exit = liquidated ? p.liquidation : fill;
    // A gap through liquidation settles at the isolated loss cap. Only
    // additional adverse execution up to that cap counts as slippage.
    slippageCost += p.size * (Math.max(0, d * (reference - exit)) / p.entry);
    const exitFee = p.size * rate * (exit / p.entry);
    const paid = p.size * rate + exitFee;
    const pnl = net(p, exit, exitFee);
    // Avoid opening another position with a floating-point residue after liquidation.
    const profit = cash + pnl <= Number.EPSILON * cash * 64 ? -cash : pnl;
    if (
      !Number.isFinite(paid + fees) ||
      !Number.isFinite(cash + profit) ||
      !Number.isFinite(slippageCost)
    )
      throw Error("Trade value exceeds the supported range.");
    cash += profit;
    fees += paid;
    trades.push({
      from: p.from,
      to,
      exitBar,
      entry: p.entry,
      exit,
      profit,
      fees: paid,
      reason: liquidated ? "Liquidation" : reason,
    });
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
    if (held) held.pendingExit ||= leave(i - 1);
    if (b.volume === 0) {
      // No trade printed. Skip new entries and carry a pending exit to the next
      // traded open. A final valuation still uses the last available close.
      if (held && i === length - 1) {
        close(held, held.lastClose, b.time, "End of test", "close");
        record(cash);
      } else record(curve[curve.length - 1]);
      continue;
    }
    if (!held && i > first && cash > 0 && enter(i - 1)) held = open(b);
    if (held) {
      const p = held;
      const adverse = d === 1 ? b.low : b.high;
      const favorable = d === 1 ? b.high : b.low;
      // Resolve observable opening gaps before intrabar touches. Favorable gaps
      // still receive the target, and a bar touching both levels hits the stop first.
      if (reached(b.open, p.stopPrice, -d)) close(p, b.open, b.time, "Stop loss", "open");
      else if (reached(b.open, p.target, d)) close(p, p.target, b.time, "Take profit", "open");
      // A time limit reached on an empty bar waits for the next tradable open.
      else if (maxHoldBars && b.time - p.from >= maxHoldBars * step)
        close(p,b.open,b.time,"Time limit","open");
      else if (p.pendingExit) close(p, b.open, b.time, "Exit rule", "open");
      else if (reached(adverse, p.stopPrice, -d)) close(p, p.stopPrice, b.time, "Stop loss", "close");
      else if (reached(favorable, p.target, d)) close(p, p.target, b.time, "Take profit", "close");
      else if (maxHoldBars && b.time + step - p.from >= maxHoldBars * step)
        close(p,b.close,b.time,"Time limit","close");
      else if (i === length - 1) close(p, b.close, b.time, "End of test", "close");
      else {
        p.lastClose = b.close;
        record(cash + net(p, b.close));
        continue;
      }
      held = undefined;
    }
    record(cash);
  }
  return { cash, drawdown, fees, slippageCost, trades, curve, count: length - first };
}

type ValidationRun = {
  bars: number;
  trades: number;
  wins: number;
  net: number;
  returnPct: number;
  drawdownPct: number;
  costs: number;
};
export type Stability = {
  split: number | null;
  earlier: ValidationRun | null;
  later: ValidationRun | null;
  stress: ValidationRun | null;
  stressFee: number;
  stressSlippage: number;
  skipped: string | null;
};

export function simulateWithChecks(
  bars:Candle[], minutes:number, rules:Strategy, settings:TestSettings,
): { result:BacktestResult; checks:Stability } {
  validate(settings,rules.side,minutes);
  const step=minutes*60;
  const {first,length}=windowBars(bars,settings.start,settings.end,step);
  const signals=compile(bars,length,rules);
  const result=execute(bars,step,rules,settings,first,length,signals);
  const checks:Stability={
    split:null,earlier:null,later:null,stress:null,skipped:null,
    stressFee:Math.min(5,Number((settings.fee+0.02).toFixed(12))),
    stressSlippage:Math.min(100,(settings.slippageBps??0)+2),
  };
  function assess(a:number,b:number,values:TestSettings):ValidationRun {
    const row=execute(bars,step,rules,values,a,b,signals);
    return {
      bars:b-a,trades:row.trades.length,wins:row.trades.filter(trade=>trade.profit>0).length,
      net:row.cash-settings.balance,returnPct:100*(row.cash/settings.balance-1),
      drawdownPct:100*row.drawdown,costs:row.fees+row.slippageCost,
    };
  }
  const pivot=first+Math.floor((length-first)*7/10);
  if(pivot-first>=2 && length-pivot>=2) {
    checks.split=bars[pivot].time;
    checks.earlier=assess(first,pivot,settings);
    checks.later=assess(pivot,length,settings);
  }
  const higher={...settings,fee:checks.stressFee,slippageBps:checks.stressSlippage};
  if(higher.fee===settings.fee && higher.slippageBps===settings.slippageBps)
    checks.skipped="Trading costs are already at the model limit.";
  else if(firstPosition(higher,rules.side).immediateStop)
    checks.skipped="The higher entry slippage would trigger the stop immediately.";
  else checks.stress=assess(first,length,higher);
  return {result,checks};
}
