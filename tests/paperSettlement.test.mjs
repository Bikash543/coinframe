import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adjustFunds,
  available,
  blank,
  cancelOrder,
  closePosition,
  estimateExit,
  mark,
  orderError,
  paperFees,
  parseAccount,
  placeOrder,
  processQuote,
} from "../src/features/engine.ts";

const now = Date.UTC(2026, 11, 1);
const quote = (price, dt = 0, symbol = "BTC") => ({ price, asOf: now + dt, symbol });
const reload = (account) => parseAccount(JSON.stringify(account));
const buy = { margin: 100, leverage: 20, side: "Long" };

test("decimal liquidation touches and stops agree at 20x and 50x after both taker fees", () => {
  // Each boundary gives exactly -100 net with a 0.05% fee on each traded value.
  for (const [side, leverage, entry, touch] of [
    ["Long", 20, 5.997, 5.703],
    ["Short", 20, 6.003, 6.297],
    ["Long", 50, 33.983, 33.337],
    ["Short", 50, 6.003, 6.117],
  ]) {
    const order = { ...buy, side, leverage, ...paperFees(side, undefined, entry) };
    const safe = touch + (side === "Long" ? 1 : -1) * 1e-9;
    const a = placeOrder(blank, quote(entry), now, order);
    const [p] = a.positions;
    assert.equal(processQuote(a, quote(safe), now), a);
    assert.equal(orderError(blank, quote(entry), now, { ...order, stopLoss: safe }), null);
    assert.match(orderError(blank, quote(entry), now, { ...order, stopLoss: touch }), /liquidation/);
    assert.deepEqual(estimateExit(p, touch), { profit: -100, roi: -1, liquidated: true });
    assert.equal(mark(p, quote(touch), now).liquidated, true);
    const b = processQuote(a, quote(touch), now);
    assert.equal(b.balance, blank.balance - 100);
    assert.equal(b.history[0].reason, "Liquidation");
    assert.deepEqual(reload(b), b);
  }
});

test("an older pending order with a stop one rounding unit from liquidation stays readable", () => {
  const pending = placeOrder(blank, quote(15), now, { ...buy, limit: 12.34 });
  const legacy = { ...pending, pending: [{ ...pending.pending[0], stopLoss: 11.723 }] };
  const a = reload(legacy);
  assert.deepEqual(a, legacy);
  const b = processQuote(a, quote(12.34, 1), now + 1);
  assert.deepEqual(reload(b), b);
  const c = processQuote(b, quote(11.723, 2), now + 2);
  assert.equal(c.history[0].reason, "Liquidation");
  assert.deepEqual(reload(c), c);
});

test("canceling the newest order protects same-market siblings across a reload", () => {
  for (const online of [false, true]) {
    let a = placeOrder(blank, quote(100), now, { ...buy, stopLoss: 99 });
    a = placeOrder(a, quote(100), now, { ...buy, limit: 98 });
    a = placeOrder(a, quote(100, 0, "ETH"), now, { ...buy, stopLoss: 99 });
    a = placeOrder(a, quote(100, 10), now + 10, { ...buy, limit: 95 });
    const cutoff = online ? 20 : 10;
    const current = online ? quote(100, cutoff) : undefined;
    const b = reload(cancelOrder(a, a.pending[0].id, current, now + cutoff));
    const old = quote(98, cutoff - 1);
    assert.equal(processQuote(b, old, now + cutoff), b);
    assert.equal(closePosition(b, b.positions[1].id, old, now + cutoff), b);
    assert.equal(processQuote(b, { ...old, symbol: "ETH" }, now + cutoff).history[0].symbol, "ETH");
    const c = processQuote(b, quote(98, cutoff), now + cutoff);
    assert.equal(c.history[0].reason, "Stop loss");
    assert.equal(c.positions[0].id, b.pending[0].id);
  }
});

test("a close still protects siblings after 100 other closes push it out of history", () => {
  let a = placeOrder(blank, quote(100), now, { ...buy, stopLoss: 99 });
  a = placeOrder(a, quote(100), now, { ...buy, limit: 98 });
  a = placeOrder(a, quote(100), now, { ...buy, takeProfit: 101 });
  a = processQuote(a, quote(101, 10), now + 10);
  for (let i = 0; i < 100; i++) {
    a = placeOrder(a, quote(100, 11, "ETH"), now + 11, { ...buy, margin: 1 });
  }
  const b = reload(processQuote(a, quote(90, 12, "ETH"), now + 12));
  assert.equal(b.history.length, 100);
  assert.ok(b.history.every((t) => t.symbol === "ETH"));
  assert.equal(processQuote(b, quote(98, 9), now + 12), b);
  const c = processQuote(b, quote(98, 10), now + 12);
  assert.equal(c.history[0].reason, "Stop loss");
  assert.equal(c.positions[0].id, b.pending[0].id);
});

test("one wick and reversal in the same millisecond settle all four independent exits once", () => {
  let a = blank;
  for (const [side, leverage, exits] of [
    ["Long", 20, { takeProfit: 101 }],
    ["Short", 50, { stopLoss: 101 }],
    ["Long", 50, { stopLoss: 99 }],
    ["Short", 20, { takeProfit: 99 }],
  ]) {
    a = placeOrder(a, quote(100), now, {
      ...buy,
      side,
      leverage,
      ...exits,
      ...paperFees(side, undefined, 100),
    });
  }
  const up = processQuote(a, quote(101, 1), now + 1);
  assert.equal(up.positions.length, 2);
  assert.equal(processQuote(up, quote(101, 1), now + 1), up);
  const down = processQuote(up, quote(99, 1), now + 1);
  assert.equal(down.positions.length, 0);
  assert.equal(down.history.length, 4);
  assert.equal(new Set(down.history.map((t) => t.id)).size, 4);
  assert.equal(down.history.filter((t) => t.reason === "Stop loss").length, 2);
  assert.equal(down.history.filter((t) => t.reason === "Take profit").length, 2);
  // Gross -60, entry fees 7, exit fees 7.
  assert.ok(Math.abs(available(down) - 9926) < 1e-9);
  assert.deepEqual(reload(down), down);
  assert.equal(processQuote(down, quote(100, 1), now + 1), down);
});

test("many fractional liquidations leave fully reserved funds intact and readable", () => {
  for (const margin of [1.01, 1.05]) {
    const reserve = 10_000_000 - 20 * margin;
    const wallet = adjustFunds(blank, 10_000_000);
    let a = placeOrder(wallet, quote(100, 0, "ETH"), now, { ...buy, margin: reserve });
    for (let i = 0; i < 20; i++) a = placeOrder(a, quote(100), now, { ...buy, margin });
    const b = processQuote(a, quote(90, 1), now + 1);
    assert.equal(b.history.length, 20);
    assert.equal(b.positions.length, 1);
    assert.equal(b.balance, reserve);
    assert.equal(available(b), 0);
    assert.deepEqual(reload(b), b);
  }
});

test("isolated losses on separate ticks cannot draw from a pending order", () => {
  const wallet = adjustFunds(blank, 10_000_000);
  const reserve = 10_000_000 - 21;
  let a = placeOrder(wallet, quote(100, 0, "ETH"), now, { ...buy, margin: reserve, limit: 98 });
  for (let i = 0; i < 20; i++) a = placeOrder(a, quote(100), now, { ...buy, margin: 1.05 });
  for (let dt = 1; dt <= 20; dt++) {
    a = closePosition(a, a.positions[0].id, quote(90, dt), now + dt);
    assert.deepEqual(reload(a), a);
  }
  assert.equal(a.pending.length, 1);
  assert.equal(a.balance, reserve);
  assert.equal(available(a), 0);
});
