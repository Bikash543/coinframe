import test from "node:test";
import assert from "node:assert/strict";
import {
  heatmapRows,
  freshQuotes,
  marketSummary,
  heatBand,
  marketTiles,
  partition,
  neighbor,
} from "../src/features/marketTiles.ts";
const now = 1699000000000;
const quote = (symbol, volume = 1, change = 1, asOf = now) => ({
  symbol,
  volume,
  price: 123,
  change,
  asOf,
});
test("heatmap uses current unique 24-hour USDT quotes with valid prices and volume", () => {
  const rows = [
    quote("OLD", 1, 1, now - 90001),
    quote("FUTURE", 1, 1, now + 5001),
    quote("BTC", 5, 1, now - 1),
    quote("ETH", 4, 2, now - 90000),
    quote("BTC", 3, -1),
    quote("BAD", NaN),
    quote("NAN", 10, Infinity),
    quote("NEG", -1),
    quote("NEW", 0),
    { ...quote("BTC", 10), price: 0 },
  ];
  assert.deepEqual(
    heatmapRows(rows, now, "All", [], "Volume").map((t) => t.symbol),
    ["ETH", "BTC"],
  );
  assert.deepEqual(
    heatmapRows(rows, now, "Watchlist", ["BTC", "NEW"], "Equal").map((t) => t.symbol),
    ["BTC", "NEW"],
  );
  assert.deepEqual(heatmapRows(rows, now, "Watchlist", [], "Equal"), []);
  assert.deepEqual(heatmapRows(rows, 0, "All", [], "Volume"), []);
});
test("top filters rank by quote volume, even when tile sizes are equal", () => {
  const rows = Array.from({ length: 500 }, (_, i) => quote("C" + i, i + 1));
  for (const count of [30, 100]) {
    const shown = heatmapRows(rows, now, "Top " + count, [], "Equal");
    assert.equal(shown.length, count);
    assert.equal(shown.at(-1).volume, 501 - count);
    assert.equal(shown[0].volume, 500);
  }
});
test("breadth and market leaders count only the visible selection and distinguish flat markets", () => {
  const rows = [quote("BTC", 3, 5), quote("ETH", 2, 6), quote("XRP", 1, -1), quote("XYZ", 4, 0)];
  assert.deepEqual(marketSummary(rows), {
    volume: 10,
    up: 2,
    down: 1,
    flat: 1,
    gainer: rows[1],
    loser: rows[2],
  });
  assert.equal(marketSummary(rows.slice(0, 2)).loser, undefined);
  assert.equal(marketSummary(rows.slice(2)).gainer, undefined);
  assert.deepEqual(
    [-8, -5, -4, -2, -0.01, 0, 0.01, 2, 4, 5, 12].map(heatBand),
    [-3, -3, -2, -2, -1, 0, 1, 2, 2, 3, 3],
  );
});
test("the map fills its viewport without overlap and tile area follows the selected metric", () => {
  const rows = Array.from({ length: 500 }, (_, i) => quote("T" + i, 1e9 / (i + 1) ** 1.6));
  for (const [w, h] of [
    [320, 570],
    [1400, 500],
  ])
    for (const metric of ["Volume", "Equal"]) {
      const total = rows.reduce((sum, t) => sum + t.volume, 0);
      const tiles = marketTiles(partition(rows, metric, w, h), rows, metric, w, h);
      assert.equal(tiles.length, 500);
      for (let i = 0; i < tiles.length; i++) {
        const tile = tiles[i];
        const area = (metric === "Equal" ? 1 / 500 : rows[i].volume / total) * w * h;
        assert.equal(tile.symbol, rows[i].symbol);
        assert(Math.abs(tile.w * tile.h - area) < 1e-6);
        assert(tile.x >= 0 && tile.y >= 0 && tile.x + tile.w <= w + 1e-6 && tile.y + tile.h <= h + 1e-6);
        for (let j = 0; j < i; j++) {
          const t = tiles[j];
          assert(
            t.x + t.w <= tile.x + 1e-6 ||
              t.y + t.h <= tile.y + 1e-6 ||
              tile.x + tile.w <= t.x + 1e-6 ||
              tile.y + tile.h <= t.y + 1e-6,
          );
        }
      }
    }
});
test("updates preserve the original partition even if volume ranks flip", () => {
  const rows = [quote("A", 2), quote("B", 1)];
  const tree = partition(rows, "Volume", 300, 100);
  const updated = marketTiles(tree, [quote("B", 2), quote("A", 1)], "Volume", 300, 100);
  assert.deepEqual(updated, [
    { symbol: "A", x: 0, y: 0, w: 100, h: 100 },
    { symbol: "B", x: 100, y: 0, w: 200, h: 100 },
  ]);
  assert.deepEqual(marketTiles(null, [], "Equal", 300, 100), []);
  assert.deepEqual(marketTiles(tree, rows, "Volume", 0, 100), []);
});
test("arrow keys move between adjacent tiles without wrapping", () => {
  const rows = ["A", "B", "C", "D"].map((s) => quote(s));
  const tiles = marketTiles(partition(rows, "Equal", 600, 500), rows, "Equal", 600, 500);
  assert.equal(neighbor(tiles, tiles[0], "ArrowLeft"), undefined);
  assert.equal(neighbor(tiles, tiles[0], "ArrowUp"), undefined);
  assert.equal(neighbor(tiles, tiles[0], "ArrowRight").symbol, "C");
  assert.equal(neighbor(tiles, tiles[0], "ArrowDown").symbol, "B");
  assert.equal(neighbor(tiles, tiles[3], "ArrowUp").symbol, "C");
});

test("watchlist, search and landing keep only the latest validated quote for a symbol", () => {
  const fresh = quote("BTC", 0, -1, now);
  const late = quote("BTC", 500, 2, now - 12000);
  assert.deepEqual(
    freshQuotes(
      [
        fresh,
        late,
        quote("OLD", 1, 1, now - 90001),
        quote("FUTURE", 1, 1, now + 5001),
        quote("INVALID", Infinity),
      ],
      now,
    ),
    [fresh],
  );
  assert.deepEqual(freshQuotes([fresh], 0), []);
});
