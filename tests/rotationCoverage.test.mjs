import assert from "node:assert/strict";
import { test } from "node:test";
import { freshQuotes } from "../src/features/marketTiles.ts";
import { rotationSummary, spreadText } from "../src/features/rotation.ts";

const now = 1_800_000_000_000;

function snapshot() {
  // BTC plus 499 peers. Pairs of equal turnovers straddle both band boundaries.
  return Array.from({ length: 500 }, (_, i) => ({
    symbol: i ? "X" + String(i).padStart(3, "0") : "BTC",
    volume: 500 - Math.floor(i / 2),
    change: i ? [-1.001, -1, -0.999][i % 3] : -1,
    price: 10,
    high: 11,
    low: 9,
    asOf: now,
    statsAsOf: now,
  }));
}

function rotation(rows, stars = [], time = now) {
  return rotationSummary(freshQuotes(rows, time), stars);
}

test("500 quotes preserve turnover ties and count tiny BTC differences before display rounding", () => {
  const rows = snapshot().reverse();
  const stars = ["X101", "X100", "BTC", "X020", "X021", "X020"];
  const [all, top, middle, rest, watch] = rotation(rows, stars).groups;

  assert.deepEqual([all.ahead, all.tied, all.behind], [166, 167, 166]);
  assert.equal(all.turnover, 187250);
  assert.equal(spreadText(all.spread), "0.00 pp");
  assert.deepEqual([top.rows.at(-1).symbol, middle.rows[0].symbol], ["X020", "X021"]);
  assert.deepEqual([middle.rows.at(-1).symbol, rest.rows[0].symbol], ["X100", "X101"]);
  assert.deepEqual(
    watch.rows.map((r) => [r.rank, spreadText(r.spread)]),
    [
      [20, "+<0.01 pp"],
      [21, "−<0.01 pp"],
      [100, "0.00 pp"],
      [101, "+<0.01 pp"],
    ],
  );
});

test("a recent trade cannot extend the 90-second lifetime of peer or benchmark statistics", () => {
  const rows = snapshot();
  rows[20].statsAsOf = now - 90_000;
  rows[0].statsAsOf = now - 89_999;
  const stars = ["X020", "X021", "X101"];
  const atLimit = rotation(rows, stars);
  assert.deepEqual(
    atLimit.groups[4].rows.map((r) => r.rank),
    [20, 21, 101],
  );

  const [all, top, middle, , watch] = rotation(rows, stars, now + 1).groups;
  assert.deepEqual([all.ahead, all.tied, all.behind], [165, 167, 166]);
  assert.deepEqual(watch.rows, [top.rows.at(-1), middle.rows.at(-1)]);
  assert.deepEqual(
    watch.rows.map((r) => r.symbol),
    ["X021", "X101"],
  );
  assert.equal(rotation(rows, stars, now + 2), null);
  assert.equal(rotation(rows.slice(1), stars), null);
});

test("malformed peers and duplicate updates cannot inflate turnover or watchlist breadth", () => {
  const rows = snapshot();
  const stars = rows.slice(1, 8).map((r) => r.symbol);
  rows[1].price = 0;
  rows[2].symbol = "X-002";
  rows[3].statsAsOf = now + 1;
  rows[4].volume = 0;
  rows[5].change = -100;
  rows[6].volume = NaN;
  rows.push({ ...rows[7], volume: 10_000, change: 10, asOf: now - 1, statsAsOf: now - 1 });

  const [all, , , , watch] = rotation(rows, stars).groups;
  assert.equal(all.rows.length, 493);
  assert.deepEqual(watch.rows, [{ ...rows[7], rank: 1, spread: 0 }]);
  assert.deepEqual([watch.ahead, watch.tied, watch.behind, watch.turnover], [0, 1, 0, 497]);
});

test("the watchlist median distinguishes exact decimal ties from small real differences", () => {
  const rows = snapshot();
  const stars = ["X001", "X002"];
  for (const [benchmark, lower, upper] of [
    [0.15, 0.1, 0.2],
    [-0.3, -0.4, -0.2],
    [0.014, 0.013, 0.015],
  ]) {
    rows[0].change = benchmark;
    rows[1].change = lower;
    rows[2].change = upper;
    const watch = rotation(rows, stars).groups[4];
    assert.deepEqual([watch.ahead, watch.tied, watch.behind], [1, 0, 1]);
    assert.equal(watch.spread, 0);
    assert.equal(spreadText(watch.spread), "0.00 pp");

    rows[2].change = upper + 0.001;
    assert.equal(spreadText(rotation(rows, stars).groups[4].spread), "+<0.01 pp");
  }
});
