import { test } from "node:test";
import assert from "node:assert/strict";
import {
  available,
  adjustFunds,
  minimumStartingBalance,
  realizedProfit,
  maxStartingBalance,
  blank,
  breakEven,
  cancelOrder,
  closePosition,
  estimateExit,
  exitError,
  expectedEntry,
  mark,
  paperFees,
  liquidation,
  openPosition,
  orderError,
  parseAccount,
  pendingExitError,
  placeOrder,
  processQuote,
  runTest,
  updateExits,
  updatePendingExits,
} from "../src/features/engine.ts";

const now = 1_800_000_000_000;
const quote = { symbol: "BTC", price: 100, asOf: now };
const tick = (price, symbol = "BTC") => ({ ...quote, price, symbol });
const buy = { side: "Long", margin: 200, leverage: 5 };
const sell = { ...buy, side: "Short" };
const reload = (a) => parseAccount(JSON.stringify(a));

test("paper trades persist, enforce margin limits and reject stale or wrong-market fills", () => {
  for (const margin of [0, -100, 10001, 1.001, Infinity, NaN]) {
    assert.equal(openPosition(blank, quote, now, margin, 5, "Long"), blank);
  }
  assert.equal(openPosition(blank, quote, now + 46_000, 20, 2, "Short"), blank);
  const active = openPosition(blank, quote, now, 200, 5, "Long");
  const { id } = active.positions[0];
  assert.deepEqual(reload(active), active);
  assert.equal(parseAccount("{}"), null);
  assert.equal(parseAccount("{"), null);
  assert.equal(closePosition(active, id, tick(100, "SOL"), now), active);
  assert.equal(closePosition(active, id, quote, now + 46_000), active);
  const done = closePosition(active, id, tick(110), now);
  assert.equal(done.balance, 10100);
  assert.equal(done.history.length, 1);
  assert.equal(done.history[0].reason, "Manual");
  assert.equal(closePosition(done, id, quote, now), done);
});

test("both directions liquidate at the isolated margin and never beyond", () => {
  for (const [side, limit, gap] of [
    ["Long", 80, 60],
    ["Short", 120, 180],
  ]) {
    const a = openPosition(blank, quote, now, 200, 5, side);
    assert.equal(mark(a.positions[0], tick(limit), now).liquidated, true);
    const b = closePosition(a, a.positions[0].id, tick(gap), now);
    assert.equal(b.balance, 9800);
    assert.equal(b.history[0].exit, limit);
    assert.equal(b.history[0].reason, "Liquidation");
  }
  const short = openPosition(blank, quote, now, 1000, 2, "Short");
  assert.equal(closePosition(short, short.positions[0].id, tick(90), now).balance, 10200);
});

test("estimated entry uses the market for immediate fills and the limit for resting orders", () => {
  for (const [terms, resting, crossing] of [
    [buy, 94, 105],
    [sell, 104, 95],
  ]) {
    for (const limit of [undefined, 100, crossing, resting]) {
      const order = { ...terms, limit };
      const entry = expectedEntry(order, quote.price);
      assert.equal(entry, limit === resting ? limit : quote.price);
      const a = placeOrder(blank, quote, now, order);
      assert.equal(entry, a.positions[0]?.entry ?? a.pending[0]?.limit);
    }
  }
});

test("profit and ROI estimates match live marks on targets, stops and gaps", () => {
  for (const [terms, target, stop, threshold, gap] of [
    [buy, 110, 95, 80, 63],
    [sell, 90, 105, 120, 145],
  ]) {
    const p = placeOrder(blank, quote, now, terms).positions[0];
    for (const [price, profit, liquidated] of [
      [target, 100, false],
      [100, 0, false],
      [stop, -50, false],
      [threshold, -200, true],
      [gap, -200, true],
    ]) {
      const estimate = estimateExit(p, price);
      assert.deepEqual(estimate, { profit, roi: profit / p.margin, liquidated });
      assert.equal(estimate.profit, mark(p, tick(price), now).profit);
    }
  }
});

test("incomplete or invalid order fields suppress estimates", () => {
  const order = { ...buy, entry: 100 };
  for (const n of [0, -1, NaN, Infinity, undefined]) {
    assert.equal(estimateExit(order, n), null);
    for (const key of ["margin", "leverage", "entry"]) {
      assert.equal(estimateExit({ ...order, [key]: n }, 105), null);
    }
  }
  assert.equal(estimateExit({ ...order, side: "invalid" }, 105), null);
  assert.equal(estimateExit({ ...order, leverage: 21 }, 105), null);
  assert.equal(estimateExit({ ...order, margin: 10.001 }, 105), null);
});

test("slider accepts every whole multiplier from 1 to 20, and invalid tickets fail without a fill", () => {
  for (let leverage = 1; leverage <= 20; leverage++) {
    const a = placeOrder(blank, quote, now, { ...buy, leverage });
    assert.equal(a.positions[0].leverage, leverage);
  }
  for (const overrides of [
    { leverage: 0 },
    { leverage: 1.5 },
    { leverage: 21 },
    { side: "Other" },
    { limit: 0 },
    { limit: NaN },
    { limit: Infinity },
    { stopLoss: -1 },
    { takeProfit: NaN },
    { takeProfit: 100 },
    { stopLoss: 101 },
    { stopLoss: 80 },
    { stopLoss: 79 },
    { ...sell, takeProfit: 101 },
    { ...sell, stopLoss: 100 },
    { ...sell, stopLoss: 120 },
    { limit: 95, stopLoss: 97 },
    { limit: 110, stopLoss: 105 },
    { ...sell, limit: 105, takeProfit: 108 },
  ]) {
    const order = { ...buy, ...overrides };
    assert.ok(orderError(blank, quote, now, order));
    assert.equal(placeOrder(blank, quote, now, order), blank);
  }
});

test("multiple positions and pending orders reserve cash independently, even for identical tickets", () => {
  const first = placeOrder(blank, quote, now, buy);
  const second = placeOrder(first, quote, now, buy);
  const third = placeOrder(second, quote, now, { ...sell, limit: 110, margin: 9600 });
  assert.equal(third.balance, blank.balance);
  assert.equal(available(third), 0);
  const [b, a] = third.positions;
  assert.notEqual(a.id, b.id);
  assert.equal(placeOrder(third, quote, now, buy), third);
  assert.equal(cancelOrder(third, b.id), third);
  assert.equal(closePosition(third, third.pending[0].id, quote, now), third);
  const closed = closePosition(third, a.id, tick(110), now);
  assert.deepEqual(closed.positions, [b]);
  assert.equal(closed.history[0].id, a.id);
  assert.equal(available(closed), 300);
  const cancelled = cancelOrder(closed, third.pending[0].id);
  assert.equal(available(cancelled), 9900);
  assert.deepEqual(cancelled.positions, [b]);
  assert.deepEqual(reload(cancelled), cancelled);
});

test("limits fill at the first qualifying quote, including better prices, for buys and sells", () => {
  for (const [terms, resting, improved, marketable] of [
    [buy, 95, 92, 107],
    [sell, 105, 108, 92],
  ]) {
    for (const limit of [100, marketable]) {
      const immediate = placeOrder(blank, quote, now, { ...terms, limit });
      assert.equal(immediate.positions[0].entry, 100);
      assert.equal(immediate.pending.length, 0);
    }
    const queued = placeOrder(blank, quote, now, { ...terms, limit: resting });
    assert.equal(queued.positions.length, 0);
    assert.equal(queued.pending.length, 1);
    assert.deepEqual(reload(queued), queued);
    assert.equal(processQuote(queued, quote, now), queued);
    assert.equal(processQuote(queued, tick(improved, "ETH"), now), queued);
    assert.equal(processQuote(queued, tick(improved), now + 46_000), queued);
    assert.equal(processQuote(queued, { ...tick(improved), asOf: now - 1 }, now), queued);
    for (const price of [resting, improved]) {
      const filled = processQuote(queued, tick(price), now + 5);
      assert.equal(filled.pending.length, 0);
      assert.equal(filled.positions[0].entry, price);
      assert.equal(filled.positions[0].id, queued.pending[0].id);
      assert.equal(available(filled), available(queued));
      assert.equal(processQuote(filled, tick(price), now + 6), filled);
    }
  }
});

test("one tick fills and settles every matching order, leaving other symbols and limits alone", () => {
  let a = placeOrder(blank, quote, now, { ...buy, takeProfit: 108 });
  a = placeOrder(a, quote, now, { ...sell, stopLoss: 109 });
  a = placeOrder(a, quote, now, { ...sell, limit: 108, takeProfit: 105 });
  a = placeOrder(a, quote, now, { ...sell, limit: 109 });
  a = placeOrder(a, quote, now, { ...sell, limit: 111 });
  a = placeOrder(a, tick(100, "ETH"), now, { ...buy, takeProfit: 101 });
  a = placeOrder(a, tick(100, "ETH"), now, { ...sell, limit: 101 });
  const b = processQuote(reload(a), tick(110), now);
  assert.deepEqual(
    b.positions.map((p) => p.entry),
    [110, 110, 100],
  );
  assert.deepEqual(
    b.pending.map((p) => p.limit),
    [101, 111],
  );
  assert.deepEqual(
    b.history.map((trade) => trade.reason),
    ["Stop loss", "Take profit"],
  );
  assert.equal(b.balance, blank.balance);
  assert.equal(available(b), 9000);
  assert.deepEqual(reload(b), b);
  assert.equal(processQuote(b, tick(110), now), b);
});

test("protective exits honor both directions, observed gap prices, stale quotes and liquidation priority", () => {
  for (const [order, takeProfit, stopLoss, gap, extreme] of [
    [buy, 110, 95, 90, 70],
    [sell, 90, 105, 110, 130],
  ]) {
    const a = placeOrder(blank, quote, now, { ...order, takeProfit, stopLoss });
    assert.equal(processQuote(a, tick(takeProfit), now + 46_000), a);
    assert.equal(processQuote(a, tick(stopLoss, "ETH"), now), a);
    assert.equal(processQuote(a, tick(stopLoss), now).history[0].reason, "Stop loss");
    const stopped = processQuote(a, tick(gap), now);
    assert.equal(stopped.history[0].exit, gap);
    assert.equal(stopped.balance, 9900);
    const won = processQuote(a, tick(takeProfit), now);
    assert.equal(won.history[0].reason, "Take profit");
    assert.equal(won.balance, 10100);
    const liquidated = processQuote(a, tick(extreme), now);
    assert.equal(liquidated.history[0].reason, "Liquidation");
    assert.equal(liquidated.balance, 9800);
  }
});

test("a gap through a resting limit and stop cannot leave an unprotected position", () => {
  for (const [order, limit, stopLoss, gap] of [
    [buy, 95, 90, 89],
    [sell, 105, 110, 111],
  ]) {
    const a = placeOrder(blank, quote, now, { ...order, limit, stopLoss });
    const b = processQuote(a, tick(gap), now);
    assert.equal(b.pending.length + b.positions.length, 0);
    assert.equal(b.history[0].id, a.pending[0].id);
    assert.equal(b.history[0].entry, gap);
    assert.equal(b.history[0].exit, gap);
    assert.equal(b.history[0].reason, "Stop loss");
    assert.equal(b.balance, blank.balance);
    assert.deepEqual(reload(b), b);
  }
});

test("editing and clearing exits targets one position, including a stop locking in profit", () => {
  const a = placeOrder(placeOrder(blank, quote, now, buy), quote, now, sell);
  const [other, p] = a.positions;
  const exits = { stopLoss: 102, takeProfit: 108 };
  assert.ok(exitError(p, quote, now, exits));
  assert.equal(updateExits(a, p.id, quote, now, exits), a);
  assert.equal(updateExits(a, p.id, tick(105), now + 46_000, exits), a);
  assert.equal(updateExits(a, p.id, tick(105, "ETH"), now, exits), a);
  const b = updateExits(a, p.id, tick(105), now, exits);
  assert.equal(b.positions[0], other);
  assert.deepEqual(reload(b), b);
  assert.equal(updateExits(b, p.id, tick(109), now, {}), b);
  assert.equal(processQuote(b, tick(102), now).history[0].profit, 20);
  const cleared = updateExits(b, p.id, tick(105), now, {});
  assert.deepEqual(cleared, a);
  assert.equal(processQuote(cleared, tick(102), now), cleared);
});

test("pending exits can be changed or cleared before a fill without replacing the order", () => {
  for (const [order, limit, takeProfit, stopLoss, liquidation] of [
    [buy, 95, 97, 90, 76],
    [sell, 105, 103, 110, 126],
  ]) {
    const first = placeOrder(blank, quote, now, { ...order, limit });
    const a = placeOrder(first, quote, now, { ...order, limit });
    const [other, p] = a.pending;
    const exits = { takeProfit, stopLoss };
    assert.equal(pendingExitError(p, exits), null);
    for (const bad of [
      { takeProfit: limit },
      { stopLoss: limit },
      { stopLoss: liquidation },
      { takeProfit: NaN },
    ]) {
      assert.ok(pendingExitError(p, bad));
      assert.equal(updatePendingExits(a, p.id, bad), a);
    }
    assert.equal(updatePendingExits(a, "missing", exits), a);
    const b = updatePendingExits(a, p.id, exits);
    assert.equal(b.pending[0], other);
    assert.deepEqual(b.pending[1], { ...p, ...exits });
    assert.equal(available(b), available(a));
    assert.deepEqual(reload(b), b);
    assert.equal(updatePendingExits(b, p.id, exits), b);
    assert.deepEqual(updatePendingExits(b, p.id, { stopLoss }).pending[1], { ...p, stopLoss });
    assert.deepEqual(updatePendingExits(b, p.id, {}), a);
    const filled = processQuote(b, tick(limit), now + 1);
    assert.equal(updatePendingExits(filled, p.id, {}), filled);
    assert.equal(processQuote(filled, tick(takeProfit), now + 2).history[0].id, p.id);
    assert.equal(processQuote(filled, tick(stopLoss), now + 2).history[0].reason, "Stop loss");
  }
});

test("legacy positions and closed trades migrate with stable IDs, and invalid accounts stay unreadable", () => {
  const position = { ...buy, symbol: "BTC", entry: 100, opened: now };
  const trade = { ...position, exit: 80, profit: -200, closed: now, liquidated: true };
  const legacy = { balance: 9800, position, history: [trade] };
  const migrated = reload(legacy);
  assert.deepEqual(reload(legacy), migrated);
  assert.deepEqual(reload(migrated), migrated);
  assert.deepEqual(reload({ balance: 10000, position: null, history: [] }), blank);
  assert.equal(migrated.positions[0].entry, 100);
  assert.equal(migrated.history[0].reason, "Liquidation");
  assert.equal(available(migrated), 9600);
  assert.equal(reload({ ...migrated, positions: [...migrated.positions, ...migrated.positions] }), null);
  assert.equal(reload({ ...migrated, balance: 100 }), null);
  assert.equal(
    reload({ ...blank, pending: [{ ...migrated.positions[0], placed: now, limit: -1 }] }),
    null,
  );
  assert.equal(reload({ ...migrated, positions: [{ ...migrated.positions[0], stopLoss: null }] }), null);
});

const start = now / 1000;
const bars = [100, 100, 100, 110, 131, 142, 98, 90].map((close, i) => ({
  time: start + i * 300,
  open: i === 4 ? 121 : close,
  high: close,
  low: i === 4 ? 121 : close,
  close,
  volume: 20,
}));
const settings = { mode: "sma", fast: 2, slow: 3, fee: 0 };

test("crossovers and breakouts execute only at the next open, skipping the unfinished bar", () => {
  for (const mode of ["sma", "breakout"]) {
    const result = runTest(bars, 5, { ...settings, mode }, now + 7 * 300000 + 1);
    assert.equal(result.count, 7);
    assert.equal(result.trades.length, 1);
    assert.equal(result.trades[0].entry, 121);
    assert.equal(result.trades[0].from, bars[4].time);
    assert.equal(result.trades[0].exit, 98);
    assert.equal(result.trades[0].final, true);
    assert.ok(Math.abs(result.cash - (10000 * 98) / 121) < 1e-8);
    const full = runTest(bars, 5, { ...settings, mode, fee: 1 }, now + 8 * 300000);
    assert.equal(full.trades[0].exit, 90);
    assert.equal(full.trades[0].final, false);
    assert.ok(Math.abs(full.cash - (10000 / (121 * 1.01)) * 90 * 0.99) < 1e-8);
    assert.ok(full.drawdown > 0);
  }
});

test("backtests reject invalid parameters and do not invent trades", () => {
  assert.throws(() => runTest(bars, 5, { ...settings, fee: 6 }, now));
  assert.throws(() => runTest(bars, 5, { ...settings, fast: 5 }, now));
  assert.throws(() => runTest([], 5, settings, now));
  const flat = bars.map((b) => ({ ...b, open: 1, high: 1, low: 1, close: 1 }));
  const session = runTest(flat, 5, settings, now + 8 * 300000);
  assert.equal(session.cash, 10000);
  assert.equal(session.trades.length, 0);
});

// No exchange or account access. All fixtures use the local paper engine.
test("maker and taker fees use actual fills and settle once with recorded funding", () => {
  for (const side of ["Long", "Short"]) {
    const d = side === "Long" ? 1 : -1;
    const resting = 100 - 5 * d;
    for (const [limit, maker] of [
      [undefined, false],
      [100, false],
      [100 + 5 * d, false],
      [resting, true],
    ]) {
      const terms = { ...buy, side, limit, ...paperFees(side, limit, 100), fundingEnabled: true };
      const expectedPct = maker ? 0.02 : 0.05;
      const order = placeOrder(blank, quote, now, terms);
      assert.equal(available(order), 9800);
      assert.equal(order.balance, 10000);
      if (maker) {
        assert.equal(order.pending[0].feePct, expectedPct);
        assert.equal(cancelOrder(order, order.pending[0].id).balance, 10000);
      }
      const entered = maker ? processQuote(reload(order), tick(resting - 2 * d), now) : order;
      const p = entered.positions[0];
      assert.equal(p.entryLiquidity, maker ? "Maker" : "Taker");
      assert.equal(p.entryFee, maker ? 0.2 : 0.5);
      assert.equal(p.entry, maker ? resting - 2 * d : 100);
      assert.equal(available(entered), 9800);
      const next = { ...entered, positions: [{ ...p, fundingPaid: d * 0.75, fundingThrough: now }] };
      const afterEdit = updateExits(next, p.id, tick(p.entry), now, { stopLoss: p.entry - 2 * d });
      assert.deepEqual(reload(afterEdit), afterEdit);
      const exit = p.entry * (1 + 0.1 * d);
      const expectedExitFee = 0.5 * (1 + 0.1 * d);
      const expectedNet = 100 - p.entryFee - expectedExitFee - 0.75 * d;
      const estimate = estimateExit(afterEdit.positions[0], exit);
      const done = closePosition(reload(afterEdit), p.id, tick(exit), now);
      const trade = done.history[0];
      assert.ok(Math.abs(trade.exitFee - expectedExitFee) < 1e-10);
      assert.ok(Math.abs(trade.profit - expectedNet) < 1e-10);
      assert.equal(estimate.profit, trade.profit);
      assert.equal(mark(afterEdit.positions[0], tick(exit), now).profit, trade.profit);
      assert.equal(available(done), done.balance);
      assert.ok(Math.abs(done.balance - (10000 + expectedNet)) < 1e-9);
      assert.equal(processQuote(done, tick(exit), now), done);
    }
  }
});

test("liquidation includes both fees and signed funding, and never exceeds the isolated margin", () => {
  for (const side of ["Long", "Short"]) {
    const d = side === "Long" ? 1 : -1;
    const a = placeOrder(blank, quote, now, {
      ...buy,
      side,
      feePct: 0.02,
      exitFeePct: 0.05,
      fundingEnabled: true,
    });
    const p = { ...a.positions[0], fundingPaid: 2 };
    const threshold = liquidation(p, p.entry);
    const gross = d * 1000 * (threshold / 100 - 1);
    const fees = 0.2 + (0.5 * threshold) / 100;
    assert.ok(Math.abs(gross - fees - 2 + 200) < 1e-9);
    const near = mark(p, tick(threshold + 0.01 * d), now);
    assert(!near.liquidated && near.profit > -200);
    const done = processQuote({ ...a, positions: [p] }, tick(threshold - 10 * d), now);
    assert.equal(done.history[0].exit, threshold);
    assert.equal(done.history[0].profit, -200);
    assert.equal(done.balance, 9800);
    assert.deepEqual(reload(done), done);
  }
});

test("rejects invalid fee input and preserves zero-cost orders", () => {
  for (const key of ["feePct", "exitFeePct"]) {
    for (const value of [-1, 1.01, null, NaN, Infinity, "0.05"])
      assert.equal(placeOrder(blank, quote, now, { ...buy, [key]: value }), blank);
  }
  const order = placeOrder(blank, quote, now, {
    ...buy,
    ...paperFees("Long", undefined, 100, { maker: 0, taker: 0 }),
  });
  assert.equal(mark(order.positions[0], tick(100), now).profit, 0);
});

test("a stop set after a funding credit remains readable after the credit is offset", () => {
  const a = placeOrder(blank, quote, now, { ...buy, fundingEnabled: true });
  const p = { ...a.positions[0], fundingPaid: -20, fundingThrough: now + 1 };
  const edited = updateExits({ ...a, positions: [p] }, p.id, quote, now + 1, { stopLoss: 79 });
  assert.equal(edited.positions[0].stopLoss, 79);
  const next = {
    ...edited,
    positions: [{ ...edited.positions[0], fundingPaid: 0, fundingThrough: now + 2 }],
  };
  assert.deepEqual(reload(next), next);
  const closed = processQuote(next, tick(79), now + 3);
  assert.equal(closed.history[0].reason, "Liquidation");
  assert.deepEqual(reload(closed), closed);
});

test("break-even uses actual entry cost, exit fee and recorded funding for both sides", () => {
  for (const trade of [buy, sell]) {
    for (const fundingPaid of [-3, 0, 2]) {
      const p = { ...trade, entry: 100, feePct: 0.05, entryFee: 0.2, exitFeePct: 0.05, fundingPaid };
      const level = breakEven(p);
      assert.ok(Math.abs(estimateExit(p, level).profit) < 1e-9);
      assert.equal(breakEven({ ...trade, entry: 100 }), 100);
    }
  }
});

test("adjusting starting funds preserves realized results, reserves, fills and pending orders", () => {
  const first = placeOrder(blank, quote, now, buy);
  const closed = closePosition(first, first.positions[0].id, tick(96), now + 1);
  const open = placeOrder(closed, quote, now + 2, sell);
  const both = placeOrder(open, quote, now + 3, { ...buy, limit: 85 });
  assert.equal(realizedProfit(both), -40);
  assert.equal(minimumStartingBalance(both), 440);
  assert.equal(adjustFunds(both, 439.99), null);
  const reduced = adjustFunds(both, 440);
  assert.equal(available(reduced), 0);
  assert.equal(reduced.balance, 400);
  assert.equal(reduced.positions, both.positions);
  assert.equal(reduced.pending, both.pending);
  assert.equal(reduced.history, both.history);
  const more = reload(adjustFunds(reduced, 2222.22));
  assert.equal(more.balance, 2182.22);
  assert.equal(realizedProfit(more), -40);
  assert.deepEqual(adjustFunds(more, 10000), both);
  const final = closePosition(more, more.positions[0].id, tick(99), now + 4);
  assert.equal(final.startingBalance, 2222.22);
  assert.equal(realizedProfit(final), -30);
});
test("fund changes validate precision and limits and retain results beyond 100 closes", () => {
  for (const n of [0, null, -1, "100", NaN, Infinity, 1.001, maxStartingBalance + 0.01]) {
    assert.equal(adjustFunds(blank, n), null);
    assert.equal(reload({ ...blank, startingBalance: n }), null);
  }
  assert.equal(adjustFunds(blank, 10000), blank);
  assert.equal(adjustFunds(blank, 1).balance, 1);
  assert.equal(adjustFunds(blank, maxStartingBalance).balance, maxStartingBalance);
  const legacy = { ...blank, balance: 12345.67 };
  assert.ok(Math.abs(realizedProfit(adjustFunds(legacy, 100)) - 2345.67) < 1e-8);
  const loss = { ...blank, balance: 9900.998 };
  assert.equal(minimumStartingBalance(loss), 99.01);
  assert.equal(adjustFunds(loss, 99), null);
  assert.ok(available(adjustFunds(loss, 99.01)) > 0);
  assert.equal(adjustFunds({ ...blank, balance: 0 }, 9999.99), null);
});
