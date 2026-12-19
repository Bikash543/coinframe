import { test } from "node:test";
import assert from "node:assert/strict";
import { liquidationWindow, accountShares } from "../src/features/positioning.ts";
const rows = Array.from({ length: 300 }, (_, i) => ({ time: (500 + i) * 60000, longs: 2, shorts: 1 }));
test("tracks completed minutes at the right edge only", () => {
  const w = liquidationWindow(rows, 240);
  assert.equal(w.buckets.length, 48);
  assert.equal(w.observed, 240);
  assert.equal(w.buckets.at(-1).longs, 10);
  assert.equal(w.longs, 480);
  assert.equal(w.shorts, 240);
  assert.equal(w.peak, 10);
  assert.equal(w.end - w.start, 240 * 60000);
  assert.equal(liquidationWindow(rows, 15).longs, 30);
});
test("separates gaps from zero and ignores duplicate prints", () => {
  const latest = rows.at(-1);
  const window = liquidationWindow(
    [rows.at(-7), rows.at(-7), { ...rows.at(-4), longs: null }, { ...latest, longs: 0, shorts: 0 }],
    60,
  );
  assert.equal(window.observed, 2);
  assert.equal(window.buckets.at(-1).observed, 1);
  assert.equal(window.buckets.at(-2).observed, 0);
  assert.equal(window.longs, 2);
  assert.equal(liquidationWindow([], 15), null);
});
test("account ratio implies two complementary shares", () => {
  assert.deepEqual(accountShares(3), { long: 75, short: 25 });
  assert.deepEqual(accountShares(0.25), { long: 20, short: 80 });
  assert.deepEqual(accountShares(0), { long: 0, short: 100 });
  for (const n of [-1, null, undefined, NaN, Infinity]) assert.equal(accountShares(n), null);
});
