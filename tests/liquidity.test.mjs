import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateFill, liquidity } from "../src/features/liquidity.ts";

const book = {
  symbol: "BTC",
  time: 1_800_000_000_000,
  bids: [
    [99, 1],
    [98, 2],
    [97, 2.01],
    [96, 1],
    [95, 1],
    [94, 100],
  ],
  asks: [
    [101, 1],
    [102, 2],
    [103, 1.99],
    [104, 1],
    [105, 1],
    [106, 100],
  ],
};

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, actual + " vs " + expected);
}

test("spread uses midpoint, share and walls use visible USDT value rather than quantity", () => {
  const result = liquidity(book, 5);
  assert.equal(result.mid, 100);
  assert.equal(result.spread, 2);
  assert.equal(result.spreadBps, 200);
  close(result.bidValue, 680.97);
  close(result.askValue, 718.97);
  close(result.bidShare, (680.97 / (680.97 + 718.97)) * 100);
  assert.deepEqual(result.bidWall, { price: 98, value: 196 });
  assert.equal(result.askWall.price, 103);
  close(result.askWall.value, 204.97);
  assert.equal(liquidity(book, 10).bidWall.price, 94);
  assert.equal(liquidity(book, 20).askWall.price, 106);
});

test("partial and exact fills at the best quote have zero slippage", () => {
  assert.deepEqual(estimateFill(book, "buy", 50.5, 5), { average: 101, slippageBps: 0, quantity: 0.5 });
  assert.deepEqual(estimateFill(book, "sell", 99, 10), { average: 99, slippageBps: 0, quantity: 1 });
});

test("buy and sell consume the opposite side with positive costs relative to the best quote", () => {
  const buy = estimateFill(book, "buy", 152, 5);
  const sell = estimateFill(book, "sell", 148, 5);
  assert.equal(buy.quantity, 1.5);
  assert.equal(sell.quantity, 1.5);
  close(buy.average, 152 / 1.5);
  close(sell.average, 148 / 1.5);
  close(buy.slippageBps, (buy.average / 101 - 1) * 10000);
  close(sell.slippageBps, (1 - sell.average / 99) * 10000);
});

test("fills respect selected levels and reject insufficient depth or invalid input", () => {
  for (const side of ["buy", "sell"]) {
    const available = side === "buy" ? 718.97 : 680.97;
    assert.ok(estimateFill(book, side, available, 5));
    assert.equal(estimateFill(book, side, available + 0.01, 5), null);
    assert.ok(estimateFill(book, side, available + 0.01, 10));
    for (const amount of [0, -1, NaN, Infinity, 1e9])
      assert.equal(estimateFill(book, side, amount, 20), null);
  }
  assert.equal(estimateFill(book, "buy", 1, -1), null);
  assert.throws(() => liquidity(book, 0));
});
