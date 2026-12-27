import { test } from "node:test";
import assert from "node:assert/strict";
import { percentExits, priceInput, rewardPerRisk } from "../src/features/orderDraft.ts";
import { expectedEntry, estimateExit, paperFees, orderError, blank } from "../src/features/engine.ts";

const draft = { takeProfit: "2", stopLoss: "0.5" };
test("percentages use opposite moves for buy and sell, leaving blanks untouched", () => {
  assert.deepEqual(percentExits("Long", 100, draft), { takeProfit: "102", stopLoss: "99.5" });
  assert.deepEqual(percentExits("Short", 100, draft), { takeProfit: "98", stopLoss: "100.5" });
  assert.deepEqual(percentExits("Short", 50, { ...draft, takeProfit: "" }), { stopLoss: "50.25" });
  assert.deepEqual(percentExits("Long", 2e-8, draft), { takeProfit: "2.04e-8", stopLoss: "1.99e-8" });
});

test("invalid or unavailable prices cannot apply percentage presets", () => {
  for (const entry of [NaN, Infinity, null, -1, 0]) {
    assert.equal(percentExits("Long", entry, draft), null);
  }
  for (const value of ["", "  ", "0.00", "0x1", "-1", "100", "1e", "2%", "1e-99"]) {
    assert.equal(percentExits("Short", 100, { takeProfit: value, stopLoss: "" }), null);
  }
  assert.equal(priceInput("   "), undefined);
  assert.equal(priceInput("  .125 "), 0.125);
  assert.equal(priceInput("2.5e-9"), 2.5e-9);
  assert.ok(Number.isNaN(priceInput("0x10")));
});

test("net risk and reward use signed simulated outcomes and do not invent ratios", () => {
  assert.equal(rewardPerRisk(20, -10), 2);
  for (const [target, stop] of [
    [undefined, -10],
    [1, undefined],
    [1, 0],
    [1, 2],
    [-1, -2],
    [0, -5],
    [Infinity, -1],
  ])
    assert.equal(rewardPerRisk(target, stop), null);
});

test("marketable limits use current prices and resting orders use their limit for both sides", () => {
  const quote = { symbol: "BTC", price: 100, asOf: 1800000000000 };
  for (const side of ["Long", "Short"]) {
    for (const limit of [90, 110, undefined]) {
      const input = { side, limit, margin: 100, leverage: 3, ...paperFees(side, limit, quote.price) };
      const entry = expectedEntry(input, quote.price);
      const resting = (side === "Long" && limit === 90) || (side === "Short" && limit === 110);
      assert.equal(entry, resting ? limit : 100);
      const prices = percentExits(side, entry, draft);
      const target = priceInput(prices.takeProfit),
        stop = priceInput(prices.stopLoss);
      assert.equal(
        orderError(blank, quote, quote.asOf, { ...input, takeProfit: target, stopLoss: stop }),
        null,
      );
      const basis = { ...input, entry };
      const reward = estimateExit(basis, target).profit;
      const risk = estimateExit(basis, stop).profit;
      assert.ok(rewardPerRisk(reward, risk) > 0 && rewardPerRisk(reward, risk) < 4);
    }
  }
});
