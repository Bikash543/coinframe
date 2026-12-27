import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  available,
  blank,
  expectedEntry,
  orderError,
  paperFees,
  placeOrder,
  processQuote,
} from "../src/features/engine.ts";
import { defaultLeverage, maxLeverage } from "../src/features/simulationLimits.mjs";

const planner = new URL("../src/features/riskPlan.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./engine" && context.parentURL === planner) return next("./engine.ts", context);
    return next(specifier, context);
  },
});
const { planRisk } = await import(planner);
hooks.deregister();

const wallet = { ...blank, balance: 500, startingBalance: 500 };
const quote = (symbol, price, asOf) => ({ symbol, price, asOf });
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, actual + " vs " + expected);

function ticket(account, terms, riskPct = 1) {
  const { side, leverage, stop, target, limit, market } = terms;
  const entry = expectedEntry({ side, limit }, market);
  const fees = paperFees(side, limit, market);
  const input = { side, leverage, entry, stop, target, balance: available(account), riskPct, ...fees };
  const plan = planRisk(input);
  assert.equal(plan.ok, true, plan.error);
  const order = {
    side,
    leverage,
    limit,
    stopLoss: stop,
    takeProfit: target,
    margin: plan.margin,
    ...fees,
  };
  return { input, plan, order };
}

const long = { side: "Long", leverage: defaultLeverage, market: 100, stop: 99, target: 102 };
const short = { side: "Short", leverage: maxLeverage, market: 99, limit: 100, stop: 101, target: 99 };

test("a 20x market long and a resting 50x short reserve and settle separate plans in one wallet", () => {
  assert.equal(defaultLeverage, 20);
  assert.equal(maxLeverage, 50);
  const buy = ticket(wallet, long);
  const opened = placeOrder(wallet, quote("TEST-A", long.market, 1), 1, buy.order);
  assert.equal(opened.positions[0].entryLiquidity, "Taker");
  assert.equal(opened.positions[0].entryFee, buy.plan.entryFee);
  near(available(opened), wallet.balance - buy.plan.margin);

  const sell = ticket(opened, short);
  near(sell.plan.budget, (wallet.balance - buy.plan.margin) / 100);
  const waiting = placeOrder(opened, quote("TEST-B", short.market, 2), 2, sell.order);
  assert.equal(waiting.pending.length, 1);
  near(available(waiting), wallet.balance - buy.plan.margin - sell.plan.margin);

  const filled = processQuote(waiting, quote("TEST-B", short.limit, 3), 3);
  assert.equal(filled.pending.length, 0);
  assert.equal(filled.positions.length, 2);
  assert.equal(available(filled), available(waiting));
  const position = filled.positions.find((p) => p.symbol === "TEST-B");
  assert.equal(position.entryLiquidity, "Maker");
  assert.equal(position.entryFee, sell.plan.entryFee);
  assert.deepEqual(position.entryPlan, {
    stopLoss: short.stop,
    takeProfit: short.target,
    risk: sell.plan.loss,
    reward: sell.plan.reward,
  });

  // The long stop and short target share a price. Only the quoted market should settle.
  const stopped = processQuote(filled, quote("TEST-A", long.stop, 4), 4);
  assert.deepEqual(stopped.positions, [position]);
  assert.equal(stopped.history[0].reason, "Stop loss");
  assert.equal(stopped.history[0].exitFee, buy.plan.stopFee);
  assert.equal(stopped.history[0].profit, -buy.plan.loss);
  near(available(stopped), wallet.balance - buy.plan.loss - sell.plan.margin);

  const closed = processQuote(stopped, quote("TEST-B", short.target, 5), 5);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.history.length, 2);
  assert.equal(closed.history[0].reason, "Take profit");
  assert.equal(closed.history[0].exitFee, sell.plan.targetFee);
  assert.equal(closed.history[0].profit, sell.plan.reward);
  near(available(closed), wallet.balance - buy.plan.loss + sell.plan.reward);
});

test("a stale full-balance plan must be resized after a limit order reserves margin", () => {
  const original = ticket(wallet, long, 100);
  assert.equal(original.plan.margin, wallet.balance);
  const sell = ticket(wallet, short);
  const waiting = placeOrder(wallet, quote("TEST-B", short.market, 1), 1, sell.order);
  const q = quote("TEST-A", long.market, 2);
  assert.match(orderError(waiting, q, 2, original.order), /available balance/i);
  assert.equal(placeOrder(waiting, q, 2, original.order), waiting);

  const resized = ticket(waiting, long, 100);
  assert.equal(resized.plan.limited, true);
  near(resized.plan.margin, wallet.balance - sell.plan.margin);
  const opened = placeOrder(waiting, q, 2, resized.order);
  near(available(opened), 0);
  const closed = processQuote(opened, quote("TEST-A", long.target, 3), 3);
  assert.deepEqual(closed.pending, waiting.pending);
  near(available(closed), resized.plan.margin + resized.plan.reward);
});

test("both sides reject a stop at liquidation and settle a gap past it at the full isolated margin", () => {
  for (const terms of [long, short]) {
    const { input, plan, order } = ticket(wallet, {
      ...terms,
      market: 100,
      limit: undefined,
      leverage: maxLeverage,
    });
    const q = quote("TEST-C", input.entry, 1);
    const invalid = planRisk({ ...input, stop: plan.liquidation });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /liquidation/i);
    const unsafe = { ...order, stopLoss: plan.liquidation };
    assert.match(orderError(wallet, q, 1, unsafe), /liquidation/i);
    assert.equal(placeOrder(wallet, q, 1, unsafe), wallet);

    const opened = placeOrder(wallet, q, 1, order);
    const gap = input.side === "Long" ? 97 : 103;
    const closed = processQuote(opened, quote("TEST-C", gap, 2), 2);
    const [trade] = closed.history;
    assert.equal(trade.entryPlan.risk, plan.loss);
    assert.equal(trade.reason, "Liquidation");
    assert.equal(trade.exit, plan.liquidation);
    assert.equal(trade.profit, -plan.margin);
    assert.ok(-trade.profit > plan.budget);
    near(available(closed), wallet.balance - plan.margin);
  }
});
