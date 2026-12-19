import { test } from "node:test";
import assert from "node:assert/strict";
import { extendChart } from "../src/lib/extendChart.ts";
const candles = (start, count) =>
  Array.from({ length: count }, (_, i) => ({ time: (start + i) * 300, close: 1 }));
test("refresh replaces current candles and keeps the preceding historical candles", () => {
  const old = candles(0, 720),
    current = candles(717, 4);
  current[2].close = 12;
  const rows = extendChart(old, current, 5);
  assert.equal(rows.length, 720);
  assert.equal(rows[0].time, 300);
  assert.equal(rows.at(-2).close, 12);
  assert.equal(old.at(-1).close, 1);
});
test("gaps, reordered or stale observations require a fresh chart", () => {
  const old = candles(0, 12);
  for (const batch of [
    [],
    candles(12, 3),
    candles(5, 4),
    candles(9, 4).reverse(),
    [...candles(8, 2), ...candles(11, 2)],
  ]) {
    assert.equal(extendChart(old, batch, 5), null);
  }
});
