import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptQuote,
  available,
  blank,
  cancelOrder,
  closePosition,
  exitError,
  mark,
  orderError,
  paperFees,
  parseAccount,
  pendingActionError,
  pendingExitError,
  placeOrder,
  processQuote,
  usable,
  updateExits,
  updatePendingExits,
} from "../src/features/engine.ts";

const now = Date.UTC(2026, 11, 1);
const quote = (price, dt = 0, symbol = "BTC") => ({ price, asOf: now + dt, symbol });
const buy = { margin: 200, leverage: 5, side: "Long" };
const reload = (a) => parseAccount(JSON.stringify(a));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " vs " + b);

test("a neutral tick blocks older stops without writing a wallet on every tick", () => {
  const opened = placeOrder(blank, quote(100), now, { ...buy, stopLoss: 98 });
  const seen = new Map();
  const tick = (q) => acceptQuote(seen, q, now) ? processQuote(opened, q, now) : opened;
  assert.equal(tick(quote(101, 500)), opened);
  assert.equal(tick(quote(97, 400)), opened);
  assert.equal(acceptQuote(seen, quote(100, 100, "ETH"), now), true);
  assert.equal(acceptQuote(seen, quote(0, 700), now), false);
  assert.equal(acceptQuote(seen, quote(100, 5_001), now), false);
  assert.equal(acceptQuote(seen, quote(100, -45_001, "SOL"), now), false);
  assert.equal(acceptQuote(seen, quote(100, 0, " "), now), false);
  assert.equal(seen.get("BTC"), now + 500);
  assert.equal(seen.size, 2);
  // Distinct trades can share a millisecond.
  assert.equal(tick(quote(97, 500)).history[0].reason, "Stop loss");
});

test("a newer close protects sibling stops, orders and manual actions across reload", () => {
  let a = placeOrder(blank, quote(100), now, { ...buy, stopLoss: 95 });
  a = placeOrder(a, quote(100), now, { ...buy, limit: 94 });
  a = placeOrder(a, quote(100), now, { ...buy, takeProfit: 105 });
  const b = reload(processQuote(a, quote(106, 300), now + 300));
  assert.equal(b.history[0].asOf, now + 300);
  const late = quote(90, 200);
  const [position] = b.positions;
  const [resting] = b.pending;
  assert.equal(processQuote(b, late, now + 400), b);
  assert.equal(closePosition(b, position.id, late, now + 400), b);
  assert.equal(updateExits(b, position.id, quote(101, 200), now + 400, {}), b);
  assert.equal(cancelOrder(b, resting.id, quote(101, 200), now + 400), b);
  assert.equal(placeOrder(b, late, now + 400, buy), b);
  assert.ok(orderError(b, late, now + 400, buy));
  assert.equal(orderError(b, quote(90, 200, "ETH"), now + 400, buy), null);
  const current = processQuote(b, quote(90, 400), now + 400);
  assert.equal(current.history[0].reason, "Stop loss");
  assert.equal(current.positions[0].id, resting.id);
  assert.equal(current.positions[0].entry, 90);
});

test("a pending edit remembers its quote and cannot clear a stop after the limit is hit", () => {
  for (const [side, dir] of [["Long", 1], ["Short", -1]]) {
    const limit = 100 - dir * 5;
    const stopLoss = limit - dir * 2;
    const a = placeOrder(blank, quote(100), now, { ...buy, side, limit });
    const id = a.pending[0].id;
    const b = updatePendingExits(a, id, { stopLoss }, quote(100, 100), now + 100);
    const p = b.pending[0];
    assert.equal(p.asOf, now + 100);
    assert.equal(p.stopLoss, stopLoss);
    assert.equal(processQuote(reload(b), quote(limit, 50), now + 100).pending[0].id, id);
    for (const q of [quote(100, 50), quote(101, 200, "ETH"), quote(limit, 200), quote(stopLoss, 200)]) {
      assert.ok(pendingActionError(p, q, now + 200));
      assert.ok(pendingExitError(p, {}, q, now + 200));
      assert.equal(updatePendingExits(b, id, {}, q, now + 200), b);
      assert.equal(cancelOrder(b, id, q, now + 200), b);
    }
    assert.equal(cancelOrder(b, id, quote(100, 200), now + 200).pending.length, 0);
    assert.equal(cancelOrder(b, id).pending.length, 0);
  }
});

test("buy and sell gaps through a resting stop settle exactly once at the observed price", () => {
  for (const [side, dir] of [["Long", 1], ["Short", -1]]) {
    const limit = 100 - 5 * dir;
    const stopLoss = limit - 3 * dir;
    const takeProfit = limit + 6 * dir;
    const gap = stopLoss - 2 * dir;
    const terms = { ...buy, side, limit, stopLoss, takeProfit, ...paperFees(side, limit, 100) };
    const a = placeOrder(blank, quote(100), now, terms);
    const q = quote(gap, 100);
    const b = processQuote(a, q, now + 100);
    assert.equal(b.pending.length + b.positions.length, 0);
    assert.equal(b.history.length, 1);
    const [trade] = b.history;
    assert.equal(trade.id, a.pending[0].id);
    assert.equal(trade.entry, gap);
    assert.equal(trade.exit, gap);
    assert.equal(trade.entryPlan.risk, undefined);
    assert.equal(trade.entryPlan.stopLoss, stopLoss);
    assert.equal(trade.reason, "Stop loss");
    near(trade.entryFee, 0.2);
    near(trade.exitFee, 0.5);
    near(trade.profit, -0.7);
    near(available(b), blank.balance - 0.7);
    assert.deepEqual(reload(b), b);
    assert.equal(processQuote(b, q, now + 100), b);
    assert.equal(closePosition(b, trade.id, q, now + 100), b);
    assert.equal(updateExits(b, trade.id, q, now + 100, {}), b);
  }
});

test("a change between resting and crossing requires a fresh fee preview on either side", () => {
  for (const [side, dir] of [["Long", 1], ["Short", -1]]) {
    const limit = 100 - 2 * dir;
    const maker = { ...buy, side, limit, ...paperFees(side, limit, 100) };
    const taker = { ...maker, ...paperFees(side, limit, limit) };
    assert.equal(placeOrder(blank, quote(limit), now, maker), blank);
    assert.equal(placeOrder(blank, quote(100), now, taker), blank);
    const actual = placeOrder(blank, quote(limit - dir), now, taker).positions[0];
    assert.equal(actual.entry, limit - dir);
    near(actual.entryFee, 0.5);
    assert.equal(actual.entryLiquidity, "Taker");
  }
});

test("invalid quote arithmetic cannot corrupt a wallet or an exit plan", () => {
  const a = placeOrder(blank, quote(100), now, buy);
  const [p] = a.positions;
  const huge = quote(Number.MAX_VALUE);
  assert.equal(placeOrder(blank, quote(Number.MIN_VALUE), now, buy), blank);
  assert.equal(mark(p, huge, now), null);
  assert.equal(closePosition(a, p.id, huge, now), a);
  assert.ok(exitError(p, quote(100), now, { takeProfit: huge.price }));
  assert.equal(placeOrder(blank, quote(100), now, { ...buy, takeProfit: huge.price }), blank);
  assert.deepEqual(reload(a), a);
});

test("trade execution stops immediately at the 30 second freshness boundary", () => {
  assert.equal(usable(quote(100), now + 29_999), true);
  assert.equal(usable(quote(100), now + 30_000), false);
  assert.equal(usable(quote(100, 5001), now), false);
});
