import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  blank,
  breakEven,
  estimateExit,
  liquidation,
  orderError,
  placeOrder,
  processQuote,
} from "../src/features/engine.ts";

const planner = new URL("../src/features/riskPlan.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./engine" && context.parentURL === planner) return next("./engine.ts", context);
    return next(specifier, context);
  },
});
const { planRisk } = await import(planner);
hooks.deregister();

const base = {
  side: "Long",
  balance: 1000,
  riskPct: 1,
  entry: 100,
  stop: 98,
  target: 104,
  leverage: 5,
  feePct: 0,
  exitFeePct: 0,
};
const quote = (price) => ({ symbol: "BTC", price, asOf: 1 });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " vs " + b);

function valid(changes = {}) {
  const input = Object.freeze({ ...base, ...changes });
  const plan = planRisk(input);
  assert.equal(plan.ok, true, plan.error);
  assert.ok(plan.margin <= input.balance && plan.margin >= 1);
  assert.ok(plan.loss > 0 && plan.loss <= plan.budget);
  assert.ok(plan.reward > 0 && plan.ratio === plan.reward / plan.loss);
  assert.ok(Object.values(plan).every((v) => typeof v === "boolean" || Number.isFinite(v)));
  const order = { ...input, margin: plan.margin, stopLoss: input.stop, takeProfit: input.target };
  assert.equal(orderError({ ...blank, balance: input.balance }, quote(input.entry), 1, order), null);
  const next = Number((plan.margin + 0.01).toFixed(2));
  if (next <= input.balance)
    assert.ok(-estimateExit({ ...order, margin: next }, input.stop).profit > plan.budget);
  return plan;
}

function invalid(changes, reason) {
  const plan = planRisk({ ...base, ...changes });
  assert.equal(plan.ok, false, JSON.stringify(changes));
  assert.match(plan.error, reason);
}

test("a fee-free plan sizes the exact risk budget and returns a positive reward per unit of risk", () => {
  assert.deepEqual(valid(), {
    ok: true,
    budget: 10,
    margin: 100,
    notional: 500,
    quantity: 5,
    loss: 10,
    reward: 20,
    ratio: 2,
    liquidation: 80,
    breakEven: 100,
    limited: false,
    entryFee: 0,
    stopFee: 0,
    targetFee: 0,
  });
});

test("long and short outcomes match simulated fills and settlement with different entry and exit fees", () => {
  for (const [side, d] of [
    ["Long", 1],
    ["Short", -1],
  ]) {
    const input = {
      ...base,
      side,
      stop: 100 - 2 * d,
      target: 100 + 4 * d,
      feePct: 0.02,
      exitFeePct: 0.05,
    };
    const plan = valid(input);
    const order = { ...input, margin: plan.margin, stopLoss: input.stop, takeProfit: input.target };
    const opened = placeOrder({ ...blank, balance: input.balance }, quote(input.entry), 1, order);
    const [position] = opened.positions;
    assert.equal(plan.entryFee, position.entryFee);
    assert.equal(plan.liquidation, liquidation(position, input.entry));
    assert.equal(plan.breakEven, breakEven(position));
    const [stop] = processQuote(opened, quote(input.stop), 1).history;
    const [target] = processQuote(opened, quote(input.target), 1).history;
    assert.equal(plan.loss, -stop.profit);
    assert.equal(plan.stopFee, stop.exitFee);
    assert.equal(plan.reward, target.profit);
    assert.equal(plan.targetFee, target.exitFee);
    assert.ok(plan.ratio < 2);
    assert.equal(plan.limited, false);
  }
});

test("available money caps margin at whole cents even when the balance has fractional cents", () => {
  for (const [balance, expected] of [
    [1, 1],
    [1.15, 1.15],
    [1.1599, 1.15],
    [200.019, 200.01],
  ]) {
    const plan = valid({ balance, riskPct: 100, leverage: 1 });
    assert.equal(plan.margin, expected);
    assert.equal(plan.limited, true);
  }
  assert.equal(valid({ balance: 10, riskPct: 10 }).limited, false);
});

test("the minimum margin is valid at the exact budget, and impossible below it", () => {
  assert.equal(valid({ balance: 10 }).margin, 1);
  invalid({ balance: 9.999 }, /risk budget.*1 USDT/i);
  assert.equal(valid({ balance: 10.09999 }).margin, 1);
  assert.equal(valid({ balance: 10.101 }).margin, 1.01);
});

test("sub-cent asset prices retain their precision up to 50x", () => {
  const entry = 2e-10;
  const plan = valid({
    entry,
    stop: 1.98e-10,
    target: 2.04e-10,
    leverage: 50,
    feePct: 0.02,
    exitFeePct: 0.05,
  });
  near(plan.quantity * entry, plan.notional);
  assert.ok(plan.breakEven > entry && plan.breakEven < 2.04e-10);
  assert.ok(plan.liquidation > 0 && plan.liquidation < 1.98e-10);
});

test("the stop must precede liquidation and target profits must exceed fees on either side", () => {
  for (const [side, d] of [
    ["Long", 1],
    ["Short", -1],
  ]) {
    const input = { ...base, side, stop: 100 - d, target: 100 + d, feePct: 0.02, exitFeePct: 0.05 };
    const plan = valid(input);
    for (const stop of [plan.liquidation, plan.liquidation - d])
      invalid({ ...input, stop }, /liquidation/i);
    for (const target of [plan.breakEven, 100 + 0.01 * d]) invalid({ ...input, target }, /fees/i);
    for (const stop of [100, input.target]) invalid({ ...input, stop }, /stop/i);
    for (const target of [100, input.stop]) invalid({ ...input, target }, /target/i);
  }
  invalid({ leverage: 50, feePct: 1, exitFeePct: 1 }, /fees.*margin/i);
});

test("invalid ranges, nonnumeric inputs and overflow cannot produce a plan", () => {
  for (const key of Object.keys(base)) {
    for (const value of [NaN, Infinity, -Infinity, undefined, null, "1"]) invalid({ [key]: value }, /./);
  }
  invalid({ side: "Buy" }, /side/i);
  invalid({ balance: 0.99 }, /balance/i);
  for (const key of ["entry", "stop", "target"]) invalid({ [key]: 0 }, /price/i);
  for (const riskPct of [-1, 0, 101]) invalid({ riskPct }, /risk/i);
  for (const leverage of [0, 1.5, 51]) invalid({ leverage }, /leverage/i);
  for (const key of ["feePct", "exitFeePct"]) {
    for (const fee of [-1, 1.01]) invalid({ [key]: fee }, /fee/i);
  }
  invalid({ balance: Number.MAX_VALUE }, /range/i);
  invalid({ target: Number.MAX_VALUE }, /range/i);
  invalid({ entry: 1e-307, stop: 9.8e-308, target: 1.04e-307 }, /range/i);
});
