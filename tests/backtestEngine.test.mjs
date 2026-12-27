import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStrategy } from "../src/features/strategyText.ts";
import { simulate, firstPosition } from "../src/features/backtestEngine.ts";

const start = 1_800_000_000;
const dt = 300;
const time = (i) => start + i * dt;
const number = (value) => ({ kind: "number", value });
const close = { kind: "close" };
const compare = (left, op, right) => ({ left, op, right });
const always = compare(close, "above", number(0));
const long = { side: "Long", entry: [always], exit: [] };
const short = { ...long, side: "Short" };

function bars(prices) {
  return prices.map((value, i) => {
    const open = typeof value === "number" ? value : value.open;
    return { time: time(i), open, low: open, high: open, close: open, volume: 1, ...value };
  });
}

function run(prices, strategy = long, settings = {}) {
  return simulate(bars(prices), 5, strategy, {
    start,
    end: time(prices.length),
    balance: 10000,
    leverage: 5,
    risk: 1,
    stop: 5,
    reward: 2,
    fee: 0,
    ...settings,
  });
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} is not close to ${expected}`);
}

test("entry and exit evaluate all conditions on closed bars before the next open", () => {
  const rules = {
    ...long,
    entry: [compare(close, "above", number(98)), compare(close, "above", number(101))],
    exit: [compare(close, "below", number(101)), compare(close, "below", number(100))],
  };
  const result = run([100, 102, 100, 99, { open: 101, low: 65 }], rules);
  assert.equal(result.count, 5);
  assert.deepEqual(result.trades, [
    {
      from: time(2),
      to: time(4),
      exitBar: time(4),
      entry: 100,
      exit: 101,
      fees: 0,
      profit: 20,
      reason: "Exit rule",
    },
  ]);
  assert.deepEqual(result.curve, [10000, 10000, 10000, 10000, 9980, 10020]);
  near(result.drawdown, 0.002);
});

test("pre-window candles warm up comparisons without triggering trades themselves", () => {
  const strategy = {
    ...long,
    entry: [compare({ kind: "sma", period: 2 }, "crossAbove", { kind: "ema", period: 3 })],
  };
  const history = [100, 100, 100, 100, 106, 104, 101, 101];
  // A 2-period average first exceeds the 3-period EMA at index 5.
  const full = run(history, strategy, { start: time(5), end: time(7) });
  assert.equal(full.count, 2);
  assert.equal(full.trades.length, 1);
  assert.equal(full.trades[0].from, time(6));
  assert.equal(full.trades[0].to, time(7));
  assert.equal(run(history, strategy, { start: time(6) }).trades.length, 0);
  assert.equal(run([100, 100, 110, 111], strategy).trades.length, 0);
});

test("Wilder RSI cross below needs a previous initialized value and can open a short", () => {
  const strategy = { ...short, entry: [compare({ kind: "rsi", period: 2 }, "crossBelow", number(50))] };
  const result = run([98, 99, 100, 97, 99, 98], strategy);
  assert.equal(result.trades[0].from, time(4));
  assert.equal(result.trades[0].entry, 99);
  assert.equal(result.trades[0].exit, 98);
  near(result.trades[0].profit, 2000 / 99);
  assert.equal(run([100, 99, 98, 97], strategy).trades.length, 0);
});

test("rolling highs and lows exclude the signal bar and expire old extremes", () => {
  for (const [base, kind, op, prices] of [
    [long, "highest", "above", [120, 100, 101, 102, 104]],
    [short, "lowest", "below", [80, 100, 99, 98, 96]],
  ]) {
    const strategy = { ...base, entry: [compare(close, op, { kind, period: 2 })] };
    const result = run(prices, strategy);
    assert.equal(result.trades.length, 1);
    assert.equal(result.trades[0].from, time(4));
    assert.equal(result.trades[0].entry, prices[4]);
  }
});

test("both sides honor stops before targets when an intrabar sequence is unknowable", () => {
  for (const [strategy, expected] of [
    [long, 95],
    [short, 105],
  ]) {
    const result = run([100, { open: 100, high: 150, low: 50 }], strategy);
    const [trade] = result.trades;
    assert.equal(trade.reason, "Stop loss");
    assert.equal(trade.exit, expected);
    assert.equal(trade.to, time(2));
    assert.equal(trade.exitBar, time(1));
    assert.equal(result.cash, 9900);
    assert.equal(result.drawdown, 0.01);
  }
});

test("adverse opening gaps fill at open until liquidation and favorable gaps fill at target", () => {
  for (const [strategy, gap, favorable, target, extreme, cap] of [
    [long, 92, 120, 110, 62, 80],
    [short, 108, 80, 90, 131, 120],
  ]) {
    const stopped = run([100, 100, gap], strategy);
    assert.equal(stopped.trades[0].exit, gap);
    assert.equal(stopped.trades[0].to, time(2));
    assert.equal(stopped.trades[0].exitBar, time(2));
    assert.equal(stopped.cash, 9840);
    const won = run([100, 100, { open: favorable, low: 70, high: 130 }], strategy);
    assert.equal(won.trades[0].reason, "Take profit");
    assert.equal(won.trades[0].exit, target);
    assert.equal(won.cash, 10200);
    const liquidated = run([100, 100, extreme], strategy);
    assert.equal(liquidated.trades[0].reason, "Liquidation");
    assert.equal(liquidated.trades[0].exit, cap);
    assert.equal(liquidated.cash, 9600);
  }
});

test("entry and exit fees use each fill value, including force-close on final completed candle", () => {
  const result = run([100, 100, { open: 100, close: 104, high: 104 }, 120], long, {
    fee: 0.1,
    end: time(3) + 1,
  });
  assert.equal(result.count, 3);
  assert.equal(result.trades[0].reason, "End of test");
  assert.equal(result.trades[0].exit, 104);
  assert.equal(result.trades[0].to, time(3));
  assert.equal(result.trades[0].exitBar, time(2));
  assert.equal(result.curve[2], 9998);
  near(result.fees, 2 + 2.08);
  near(result.trades[0].profit, 80 - result.fees);
  near(result.cash, 10080 - result.fees);
  assert.equal(result.curve.at(-1), result.cash);
});

test("risk compounds on the settled balance and leverage limits notional", () => {
  const result = run([100, { open: 100, high: 110 }, { open: 100, low: 95 }]);
  assert.equal(result.trades.length, 2);
  assert.equal(result.trades[0].profit, 200);
  assert.equal(result.trades[1].profit, -102);
  assert.equal(result.cash, 10098);
  const capped = run([100, { open: 100, low: 95 }], long, { leverage: 2, risk: 100 });
  assert.equal(capped.cash, 9000);
});

test("fully leveraged liquidation reserves two fees, cannot overdraw or re-enter on residual cash", () => {
  for (const [rules, gap] of [
    [long, 70],
    [short, 140],
  ]) {
    const result = run([100, 100, gap, 100], rules, { risk: 100, fee: 0.1 });
    assert.equal(result.cash, 0);
    assert.equal(result.drawdown, 1);
    assert.equal(result.trades.length, 1);
    assert.equal(result.trades[0].reason, "Liquidation");
    assert.ok(result.fees > 0);
    assert.ok(result.curve.every((v) => v >= 0));
  }
});

test("invalid settings, missing bars and malformed prices abort before simulation", () => {
  for (const input of [
    { start: time(-1) },
    { end: time(5) },
    { end: start },
    { leverage: 0 },
    { leverage: 1.5 },
    { leverage: 51, stop: 1 },
    { stop: 20 },
    { stop: 0 },
    { risk: 101 },
    { risk: 0 },
    { reward: 0 },
    { fee: NaN },
    { fee: 6 },
    { balance: -20 },
  ])
    assert.throws(() => run([100, 100, 100, 100], long, input));
  assert.throws(() => run([100, 100, 100], short, { reward: 20 }));
  assert.throws(() => run([100, { open: 100, low: 102 }]));
  assert.throws(() => run([100, { open: 100, volume: -1 }]));
  assert.throws(() => run([100, { open: 100, time: start }]));
  assert.throws(() => run([100, { open: 100, time: time(2) }, { open: 100, time: time(3) }]));
  assert.throws(() => run([100, 100], { ...long, entry: [] }));
  assert.throws(() =>
    run([100, 100], { ...long, entry: [compare(close, "above", { kind: "ema", period: 0 })] }),
  );
});

test("flat decimal prices never trigger false crosses, even for sub-cent assets", () => {
  for (const price of [0.1, 0.00000000123]) {
    const flat = Array(200).fill(price);
    for (const op of ["above", "below", "crossAbove", "crossBelow"]) {
      const strategy = { ...long, entry: [compare(close, op, { kind: "sma", period: 10 })] };
      assert.equal(run(flat, strategy).trades.length, 0);
      const shifted = price * (op === "above" || op === "crossAbove" ? 1.001 : 0.999);
      assert.equal(run([...flat, shifted, shifted], strategy).trades[0].from, time(201));
    }
  }
});

test("inclusive comparisons include equality and decimals but wait for initialized indicators", () => {
  for (const [op, miss, hit] of [
    ["atLeast", 99, 101],
    ["atMost", 101, 99],
  ]) {
    const strategy = { ...long, entry: [compare(close, op, number(100))] };
    assert.equal(run([miss, 100, 101], strategy).trades[0].from, time(2));
    assert.equal(run([miss, hit, 101], strategy).trades[0].from, time(2));
    assert.equal(run([miss, miss, hit], strategy).trades.length, 0);
    const flat = { ...short, entry: [compare(close, op, { kind: "sma", period: 10 })] };
    assert.equal(run(Array(13).fill(0.1), flat).trades[0].from, time(10));
  }
});

test("grouped AND and OR preserve the top-level AND and fill only after a completed signal", () => {
  const entry = [
    compare(close, "above", number(97)),
    {
      any: [
        compare(close, "below", number(98)),
        { all: [compare(close, "atLeast", number(100)), compare(close, "atMost", number(102))] },
      ],
    },
  ];
  const exit = [
    {
      any: [
        { all: [compare(close, "above", number(99)), compare(close, "below", number(100))] },
        compare(close, "crossBelow", number(99)),
      ],
    },
  ];
  const rules = { ...short, entry, exit };
  // 96 fails the outer AND, 103 fails the inner AND, 102 satisfies both bounds.
  const result = run([96, 103, 102, 100, 99, 98, 97], rules);
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].from, time(3));
  assert.equal(result.trades[0].to, time(6));
  assert.equal(result.trades[0].reason, "Exit rule");
  assert.equal(result.trades[0].exit, 97);
  assert.equal(run([96, 103, 102], rules).trades.length, 0);
});

test("a ready OR branch can signal while another branch waits for its indicator", () => {
  const cold = compare({ kind: "rsi", period: 14 }, "atLeast", number(60));
  const ready = compare(close, "atMost", number(100));
  for (const any of [
    [cold, ready],
    [ready, cold],
  ]) {
    const rules = { ...long, entry: [{ any }] };
    assert.equal(run([100, 102, 103], rules).trades[0].from, time(1));
    assert.equal(run([100, 102, 103], { ...rules, entry: [{ all: any }] }).trades.length, 0);
  }
});

test("nested groups enforce separate per-side budgets and reject empty or too-deep rules", () => {
  const repeated = Array(4).fill(always);
  const eight = [{ any: repeated }, { all: repeated }];
  const atLimit = { ...long, entry: eight, exit: eight };
  assert.equal(run([100, 100, 100], atLimit).trades[0].reason, "Exit rule");
  for (const side of ["entry", "exit"]) {
    assert.throws(() => run([100, 100], { ...long, [side]: [...eight, always] }), /eight conditions/);
    for (const group of [{ all: [] }, { any: [] }]) {
      assert.throws(() => run([100, 100], { ...long, [side]: [group] }), /condition/);
    }
  }
  let clause = always;
  for (let depth = 0; depth < 8; depth++) clause = { any: [clause] };
  assert.equal(run([100, 100], { ...long, entry: [clause] }).trades.length, 1);
  assert.throws(() => run([100, 100], { ...long, entry: [{ all: [clause] }] }), /nested groups/);
});

test("first-position estimates match net fills at stop and target, including capped shorts", () => {
  for (const strategy of [long, short]) {
    for (const risk of [1, 100]) {
      const settings = { balance: 10000, leverage: 5, fee: 0.1, stop: 5, reward: 2, risk };
      const plan = firstPosition(settings, strategy.side);
      const up = strategy === long;
      const stop = run(
        [100, { open: 100, low: up ? 94 : 100, high: up ? 100 : 106 }],
        strategy,
        settings,
      );
      const target = run(
        [100, { open: 100, low: up ? 100 : 89, high: up ? 111 : 100 }],
        strategy,
        settings,
      );
      near(plan.loss, -stop.trades[0].profit);
      near(plan.gain, target.trades[0].profit);
      near(plan.netReward, plan.gain / plan.loss);
      assert.equal(plan.capped, risk === 100);
    }
  }
  const narrow = firstPosition(
    { balance: 10000, leverage: 2, fee: 0.1, stop: 0.05, reward: 1, risk: 1 },
    "Long",
  );
  assert.ok(narrow.gain < 0);
  assert.equal(narrow.netReward, null);
});

test("flat spot prices lose exactly modeled bid/ask slippage and fees, once, on both sides", () => {
  for (const strategy of [long, short]) {
    const result = run([100, 100, 100], strategy, { slippageBps: 10, fee: 0.1 });
    const d = strategy === long ? 1 : -1;
    const [trade] = result.trades;
    const entry = 100 + d * 0.1;
    const exit = 100 - d * 0.1;
    const quantity = 2000 / entry;
    near(trade.entry, entry);
    near(trade.exit, exit);
    near(result.slippageCost, quantity * 0.2);
    near(result.fees, quantity * (entry + exit) * 0.001);
    near(result.cash, 10000 - result.slippageCost - result.fees);
    near(result.curve[2], 10000 - quantity * 0.1 - 2);
    near(trade.profit, result.cash - 10000);
    assert.equal(trade.reason, "End of test");
    assert.deepEqual(run([100, 100], strategy), run([100, 100], strategy, { slippageBps: 0 }));
  }
});

test("opening exits respect the actual open before adverse slippage, without looking at later wicks", () => {
  for (const [strategy, gap, normal, d] of [
    [long, 92, 101, 1],
    [short, 108, 99, -1],
  ]) {
    const rules = { ...strategy, exit: [always] };
    for (const [open, reason] of [
      [gap, "Stop loss"],
      [normal, "Exit rule"],
    ]) {
      const result = run([100, 100, { open, high: 150, low: 50 }], rules, { slippageBps: 25 });
      const [trade] = result.trades;
      const quantity = 2000 / trade.entry;
      assert.equal(trade.reason, reason);
      assert.equal(trade.to, time(2));
      near(trade.entry, 100 + d * 0.25);
      near(trade.exit, open - d * open * 0.0025);
      near(result.slippageCost, quantity * (0.25 + open * 0.0025));
      near(result.cash, 10000 + quantity * d * (open - 100) - result.slippageCost);
    }
  }
});

test("with slippage, planned risk matches stop exits and targets remain resting limits", () => {
  for (const strategy of [long, short]) {
    const settings = {
      balance: 10000,
      leverage: 5,
      fee: 0.1,
      stop: 5,
      reward: 2,
      risk: 1,
      slippageBps: 20,
    };
    const plan = firstPosition(settings, strategy.side);
    const d = strategy === long ? 1 : -1;
    const entry = 100 + 0.2 * d;
    const quantity = plan.amount / entry;
    const stop = run([100, { open: 100, high: 150, low: 50 }], strategy, settings);
    const trigger = entry * (1 - d * 0.05);
    assert.equal(stop.trades[0].reason, "Stop loss");
    near(stop.trades[0].exit, trigger * (1 - d * 0.002));
    near(stop.slippageCost, quantity * (0.2 + trigger * 0.002));
    near(stop.trades[0].profit, -plan.loss);
    assert.equal(plan.immediateStop, false);
    const target = run([100, 100, 100 + d * 20], strategy, settings);
    assert.equal(target.trades[0].reason, "Take profit");
    near(target.trades[0].exit, entry * (1 + d * 0.1));
    near(target.trades[0].profit, plan.gain);
    near(target.slippageCost, quantity * 0.2);
  }
});

test("a slipped stop cannot exceed the liquidation cap or consume more than the balance", () => {
  for (const strategy of [long, short]) {
    const settings = {
      balance: 10000,
      leverage: 20,
      fee: 0.1,
      stop: 4.9,
      reward: 2,
      risk: 100,
      slippageBps: 100,
    };
    const plan = firstPosition(settings, strategy.side);
    const d = strategy === long ? 1 : -1;
    const entry = 100 + d;
    const result = run([100, { open: 100, high: 130, low: 70 }, 100], strategy, settings);
    assert.equal(result.trades.length, 1);
    const [trade] = result.trades;
    assert.equal(trade.reason, "Liquidation");
    near(trade.exit, entry * (1 - d * 0.05));
    near(result.slippageCost, (plan.amount / entry) * (1 + entry * 0.001));
    near(-trade.profit, plan.loss);
    near(result.cash, 0);
    const gap = run([100, 100, 100 - d * 30], strategy, settings);
    near(gap.slippageCost, plan.amount / entry);
    near(gap.cash, 0);
  }
});

test("a stop inside the opening slippage exits immediately, even on a flat bar", () => {
  for (const strategy of [long, short]) {
    const settings = {
      balance: 10000,
      leverage: 3,
      fee: 0.1,
      stop: 0.1,
      reward: 2,
      risk: 1,
      slippageBps: 50,
    };
    const plan = firstPosition(settings, strategy.side);
    assert.equal(plan.immediateStop, true);
    assert.equal(plan.netReward, null);
    const [trade] = run([100, 100], strategy, settings).trades;
    assert.equal(trade.from, trade.to);
    assert.equal(trade.reason, "Stop loss");
    near(trade.profit, -plan.loss);
  }
});

test("the engine rejects invalid slippage and provisional bars, and skips empty entry bars", () => {
  for (const slippageBps of [-1, 1.5, 101, NaN, Infinity, "2", null]) {
    assert.throws(() => run([100, 100], long, { slippageBps }), /slippage/);
  }
  assert.throws(() => run([100, { open: 101, closed: false }]), /candles/);
  const result = run([100, { open: 100, volume: 0 }, 101]);
  assert.equal(result.trades[0].from, time(2));
  const once = { ...long, entry: [compare(close, "above", number(100))] };
  assert.equal(run([101, { open: 100, volume: 0 }, 101], once).trades.length, 0);
});

test("parsed OHLC and volume conditions use closed bars and the current volume average", () => {
  const strategy = parseStrategy(
    "Buy when high > 102 and low < 98 and close > open and volume > volumeSMA(2). Exit when volume < volumeSMA(2).",
  );
  const prices = [
    { open: 100, volume: 100 },
    { open: 100, volume: 10 },
    { open: 100, high: 103, low: 97, close: 102, volume: 14 },
    { open: 102, close: 103, high: 104, low: 101, volume: 13 },
    104,
  ];
  const [trade] = run(prices, strategy).trades;
  assert.equal(trade.from, time(3));
  assert.equal(trade.entry, 102);
  assert.equal(trade.to, time(4));
  assert.equal(trade.reason, "Exit rule");
  assert.equal(trade.exit, 104);
  const avg = parseStrategy("Go long when volumeSMA(2) >= 12 and volumeSMA(2) <= 12.");
  assert.equal(run(prices, avg).trades[0].from, time(3));
  assert.equal(run(prices.slice(0, 2), avg).trades.length, 0);
});

test("Wilder ATR seeds from n bars including gaps, then smooths each new true range", () => {
  // True ranges of 2, 6 and 1 give ATR(2) of 4 and 2.5, in price units.
  const prices = [
    { open: 100, high: 101, low: 99 },
    { open: 105, high: 106, low: 105 },
    { open: 105, high: 106, low: 105 },
    105,
  ];
  const initial = parseStrategy("Buy when ATR(2) >= 4 and ATR(2) <= 4.");
  const cross = parseStrategy("Go short when ATR(2) crosses below 3 and ATR(2) >= 2.5.");
  assert.equal(run(prices, initial).trades[0].from, time(2));
  assert.equal(run(prices, cross).trades[0].from, time(3));
  const cold = parseStrategy("Buy when ATR(2) > 0.");
  assert.equal(run(prices.slice(0, 2), cold).trades.length, 0);
  const gapDown = [prices[0], { open: 95, high: 95, low: 94 }, 96];
  assert.equal(run(gapDown, initial).trades[0].from, time(2));
});

test("decimal touches at a stop or target count despite floating-point rounding", () => {
  for (const [strategy, entry, price, reason] of [
    [long, 0.12, 0.114, "Stop loss"],
    [long, 0.1, 0.11, "Take profit"],
    [short, 0.1, 0.105, "Stop loss"],
    [short, 0.19, 0.171, "Take profit"],
  ]) {
    for (const scale of [1, 1e-8]) {
      const open = entry * scale;
      const exact = price * scale;
      const miss = exact + (open - exact) * 1e-6;
      const touch = (n) => ({ open, high: Math.max(open, n), low: Math.min(open, n) });
      assert.equal(run([open, touch(exact)], strategy).trades[0].reason, reason);
      assert.equal(run([open, open, exact], strategy).trades[0].reason, reason);
      assert.equal(run([open, touch(miss)], strategy).trades[0].reason, "End of test");
    }
  }
});
