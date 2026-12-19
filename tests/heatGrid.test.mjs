import { test } from "node:test";
import assert from "node:assert/strict";
import { binPrice, keepBook, heatGrid } from "../src/features/heatGrid.ts";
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
