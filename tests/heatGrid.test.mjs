import { test } from "node:test";
import assert from "node:assert/strict";
import { binPrice, keepBook, heatGrid, levelPrice, sameBookSecond } from "../src/features/heatGrid.ts";
const book = (sec, symbol = "BTC") => ({
  time: sec * 1000,
  symbol,
  bids: [
    [100, 2],
    [99, 3],
  ],
  asks: [
    [101, 4],
    [102, 5],
  ],
});
test("heatmap retains real seconds only and resets on market change", () => {
  const first = [book(400)];
  assert.equal(keepBook(first, book(400.9)), first);
  assert.equal(keepBook(first, book(399)), first);
  const later = keepBook(first, book(402));
  assert.deepEqual(keepBook(later, book(403, "ETH")), [book(403, "ETH")]);
  assert.deepEqual(keepBook(later, book(700)), [book(402), book(700)]);
  const grid = heatGrid(later, 2, 30);
  assert.equal(grid.columns.at(-2), null);
  assert.equal(grid.columns.at(-3).mid, 100.5);
  assert.equal(grid.columns.at(-1).cells.at(-1).bid, 297);
  assert.equal(grid.columns.at(-1).cells[0].ask, 510);
  assert.equal(grid.peak, 510);
});
test("heatmap clips the time window and visible levels, preserving side totals", () => {
  const grid = heatGrid([book(2), book(70), book(99)], 1, 30);
  assert.equal(grid.columns.length, 30);
  assert.equal(grid.start, 70);
  assert.equal(grid.columns.filter(Boolean).length, 2);
  assert.equal(grid.peak, 404);
  assert.equal(
    grid.columns.at(-1).cells.reduce((s, c) => s + c.bid, 0),
    200,
  );
  assert.equal(heatGrid([], 20, 60), null);
});

test("heatmap labels follow the price spacing for large and small markets", () => {
  assert.equal(binPrice(47187.453589743585, 0.18), "47,187.45");
  assert.equal(binPrice(0.000012345678, 0.00000009), "0.00001235");
  assert.notEqual(binPrice(1.0001, 0.0001), binPrice(1.0002, 0.0001));
});

test("sampling skips only updates within one second of the same market", () => {
  const initial = book(400);
  const changed = { ...book(400.999), bids: [[98, 9]] };
  assert.equal(sameBookSecond(initial, changed), true);
  assert.equal(sameBookSecond(initial, book(401)), false);
  assert.equal(sameBookSecond(initial, book(399.999)), false);
  assert.equal(sameBookSecond(initial, book(400, "ETH")), false);
  assert.equal(sameBookSecond(initial, null), false);
  assert.equal(sameBookSecond(null, initial), false);
  assert.equal(sameBookSecond(null, null), true);
  assert.deepEqual(keepBook([initial], changed), [initial]);
});

test("partial ladders preserve both sides of a shared bin and exclude old markets", () => {
  const stale = { ...book(399, "ETH"), asks: [[10000, 500]] };
  const partial = { ...book(400), asks: [[100.01, 4]] };
  const wide = {
    ...book(402),
    bids: [
      [99, 1],
      [90, 1],
    ],
    asks: [[110, 1]],
  };
  const grid = heatGrid([stale, partial, wide], 20, 30, 5);
  assert.equal(grid.step, 5);
  assert.equal(grid.columns.at(-4), null);
  assert.equal(grid.columns.at(-2), null);
  assert.deepEqual(grid.columns.at(-3).cells[2], { bid: 497, ask: 400.04 });
  assert.equal(grid.peak, 497);
  assert.equal(heatGrid([partial, wide], 1, 30, 5).peak, 400.04);
});

test("reused price formatters keep exchange precision separate from bin rounding", () => {
  assert.equal(levelPrice(1234), "1,234.00");
  assert.equal(levelPrice(0.001234567891), "0.001234567891");
  assert.equal(binPrice(0.125, 0.01), "0.13");
  assert.equal(binPrice(0.125, 0.001), "0.125");
  assert.equal(levelPrice(1.00000001), "1.00000001");
  assert.equal(binPrice(1234, 1), "1,234.00");
});
