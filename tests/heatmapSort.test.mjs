import test from "node:test";
import assert from "node:assert/strict";
import { initialHeatmapSort, nextHeatmapSort, sortedHeatmapRows } from "../src/features/heatmapSort.ts";
import { heatmapRows } from "../src/features/marketTiles.ts";

const rows = [
  { symbol: "SOL", price: 20, change: -8, volume: 10 },
  { symbol: "BTC", price: 120, change: 0, volume: 40 },
  { symbol: "ETH", price: 10, change: 2, volume: 0 },
  { symbol: "ADA", price: 0.1, change: -1, volume: 20 },
];
const order = (sort, input = rows) => sortedHeatmapRows(input, sort).map((row) => row.symbol);

test("the heatmap starts at highest volume and includes zero volume in either direction", () => {
  assert.deepEqual(order(initialHeatmapSort), ["BTC", "ADA", "SOL", "ETH"]);
  const low = nextHeatmapSort(initialHeatmapSort, "volume");
  assert.deepEqual(order(low), ["ETH", "SOL", "ADA", "BTC"]);
  assert.deepEqual(nextHeatmapSort(low, "volume"), initialHeatmapSort);
  assert.deepEqual(
    rows.map((row) => row.symbol),
    ["SOL", "BTC", "ETH", "ADA"],
  );
});

test("signed change sorts gainers, flat markets and losers by value", () => {
  const high = nextHeatmapSort(initialHeatmapSort, "change");
  assert.deepEqual(order(high), ["ETH", "BTC", "ADA", "SOL"]);
  assert.deepEqual(order(nextHeatmapSort(high, "change")), ["SOL", "ADA", "BTC", "ETH"]);
});

test("switching columns starts alphabetically for symbols and numerically high for prices", () => {
  const alpha = nextHeatmapSort(initialHeatmapSort, "symbol");
  assert.deepEqual(order(alpha), ["ADA", "BTC", "ETH", "SOL"]);
  assert.deepEqual(order(nextHeatmapSort(alpha, "symbol")), ["SOL", "ETH", "BTC", "ADA"]);
  const price = nextHeatmapSort(alpha, "price");
  assert.deepEqual(order(price), ["BTC", "SOL", "ETH", "ADA"]);
  assert.deepEqual(order(nextHeatmapSort(price, "price")), ["ADA", "ETH", "SOL", "BTC"]);
});

test("tied numeric values stay alphabetical across directions and changing feed order", () => {
  for (const column of ["price", "change", "volume"]) {
    const tied = rows.map((row) => ({ ...row, [column]: 1 }));
    for (const direction of ["ascending", "descending"]) {
      const expected = ["ADA", "BTC", "ETH", "SOL"];
      assert.deepEqual(order({ column, direction }, tied), expected);
      assert.deepEqual(order({ column, direction }, tied.toReversed()), expected);
    }
  }
});

test("sorting the selected markets never changes the scope or its default volume order", () => {
  const now = 1699000000000;
  const selected = heatmapRows(
    rows.map((row) => ({ ...row, asOf: now })),
    now,
    "Watchlist",
    ["BTC", "ETH"],
    "Equal",
  );
  const byMove = nextHeatmapSort(initialHeatmapSort, "change");
  assert.deepEqual(order(byMove, selected), ["ETH", "BTC"]);
  assert.deepEqual(
    selected.map((row) => row.symbol),
    ["BTC", "ETH"],
  );
  assert.deepEqual(order(byMove, []), []);
});
