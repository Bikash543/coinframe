import { test } from "node:test";
import assert from "node:assert/strict";
import { firstPosition, simulate } from "../src/features/backtestEngine.ts";
import { defaultLeverage, maxLeverage } from "../src/features/simulationLimits.mjs";
import { parseStrategy } from "../src/features/strategyText.ts";

const step = 300;
const settings = {
  start: 0,
  balance: 10000,
  leverage: defaultLeverage,
  risk: 100,
  stop: 1,
  reward: 2,
  fee: 0.1,
};

function run(prices, side, changes = {}, exit = "") {
  const bars = prices.map((price, i) => {
    const open = typeof price === "number" ? price : price.open;
    return { time: i * step, open, high: open, low: open, close: open, volume: 1, ...price };
  });
  const strategy = parseStrategy("Go " + side + " when close > 0. " + exit);
  return simulate(bars, 5, strategy, { ...settings, end: bars.length * step, ...changes });
}

function near(value, expected) {
  assert.ok(Math.abs(value - expected) < 1e-8, value + " differs from " + expected);
}

test("a one-time rule exit waits through empty candles for the next traded open", () => {
  const empty = { open: 100, volume: 0 };
  for (const side of ["Long", "Short"]) {
    const open = side === "Long" ? 100.5 : 99.5;
    const result = run(
      [100, 100, empty, empty, { open, high: 110, low: 90 }],
      side,
      {},
      "Exit when volume > 0.",
    );
    assert.equal(result.trades.length, 1);
    const [trade] = result.trades;
    assert.equal(trade.reason, "Exit rule");
    assert.equal(trade.exit, open);
    assert.equal(trade.to, 4 * step);
    assert.deepEqual(result.curve.slice(2, 5), Array(3).fill(result.curve[2]));
  }
});

test("an opening gap after an empty candle takes priority over a pending exit", () => {
  for (const side of ["Long", "Short"]) {
    const gap = side === "Long" ? 90 : 110;
    const result = run(
      [100, 100, { open: 100, volume: 0 }, gap, 100],
      side,
      { leverage: maxLeverage },
      "Exit when volume > 0.",
    );
    assert.equal(result.trades.length, 1);
    assert.equal(result.trades[0].reason, "Liquidation");
    assert.equal(result.trades[0].exit, side === "Long" ? 98 : 102);
    assert.equal(result.cash, 0);
    assert.equal(result.drawdown, 1);
  }
});

test("a final empty candle values the open position at the last traded close", () => {
  const result = run(
    [100, 100, { open: 100, volume: 0 }],
    "Long",
    { slippageBps: 5 },
    "Exit when volume > 0.",
  );
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].reason, "End of test");
  assert.equal(result.trades[0].to, 3 * step);
  near(result.trades[0].exit, 99.95);
  near(result.cash, settings.balance - result.fees - result.slippageCost);
  near(result.drawdown, (settings.balance - result.cash) / settings.balance);
});

test("decimal fills at fee break-even are neutral at the default and maximum leverage", () => {
  assert.equal(defaultLeverage, 20);
  assert.equal(maxLeverage, 50);
  for (const leverage of [defaultLeverage, maxLeverage]) {
    for (const side of ["Long", "Short"]) {
      const d = side === "Long" ? 1 : -1;
      // 0.1% on each fill sums to exactly 0.2 per unit.
      const entry = 100 - d * 0.1;
      const exit = 100 + d * 0.1;
      const plan = firstPosition({ ...settings, leverage }, side);
      const result = run([100, entry, exit], side, { leverage });
      assert.equal(result.trades[0].profit, 0);
      assert.equal(result.cash, settings.balance);
      near(result.fees, (plan.amount / entry) * 0.2);
      near(result.drawdown, (plan.amount * 0.001) / settings.balance);
      for (const change of [-1e-8, 1e-8]) {
        const moved = run([100, entry, exit + d * change], side, { leverage });
        assert.equal(Math.sign(moved.trades[0].profit), Math.sign(change));
      }
    }
  }
});

test("a target that exactly covers fees agrees with its first-position preview", () => {
  for (const side of ["Long", "Short"]) {
    const d = side === "Long" ? 1 : -1;
    const reward = 0.2 / (1 - d * 0.001);
    const preview = firstPosition({ ...settings, reward }, side);
    const result = run([100, 100, 100 + d], side, { reward });
    assert.equal(preview.gain, 0);
    assert.equal(preview.netReward, null);
    assert.equal(result.trades[0].reason, "Take profit");
    assert.equal(result.trades[0].profit, 0);
    assert.equal(result.cash, settings.balance);
  }
});
