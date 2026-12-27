import { test } from "node:test";
import assert from "node:assert/strict";
import { derivativeOverview, maxBiasAge } from "../src/lib/derivativeBias.ts";
import { parseContractStats } from "../src/lib/derivatives.ts";

const minute = 60000;
const end = Date.UTC(2026, 10, 1, 12);
const names = Array.from({ length: 20 }, (_, i) => "C" + i);
function basket(count = 20, changes = {}) {
  return names.slice(0, count).map((symbol) => ({
    symbol,
    points: Array.from({ length: 245 }, (_, i) => ({
      time: end - (244 - i) * minute,
      oi: 100 + i,
      mark: 200 + i,
      longs: 1,
      shorts: 9,
      ratio: 2,
      topRatio: 3,
      buySize: 60,
      sellSize: 40,
      ...changes,
    })),
  }));
}
function window(series, minutes = 60, now = end) {
  return derivativeOverview(series, names, now).windows.find((w) => w.minutes === minutes);
}

test("contract history parses mark and paired taker contract sizes, including zero", () => {
  const row = {
    time: end / 1000 - 60,
    open_interest_usd: "1500",
    long_taker_size: "0",
    short_taker_size: "24.75",
    mark_price: "123.45",
  };
  const [point] = parseContractStats([row], end);
  assert.equal(point.mark, 123.45);
  assert.equal(point.buySize, 0);
  assert.equal(point.sellSize, 24.75);
  for (const value of [undefined, "", null, NaN, -10]) {
    const [missing] = parseContractStats([{ ...row, short_taker_size: value, mark_price: value }], end);
    assert.equal(missing.buySize, undefined);
    assert.equal(missing.sellSize, undefined);
    assert.equal(missing.mark, undefined);
  }
});

test("all windows use quote amounts, matching OI endpoints and the exact prior mark", () => {
  const series = basket();
  for (const minutes of [15, 60, 240]) {
    const { stats, through } = window(series, minutes);
    assert.equal(through, end);
    assert.equal(stats.count, 20);
    assert.equal(stats.longs, minutes * 20);
    assert.equal(stats.shorts, minutes * 20 * 9);
    assert.equal(stats.oi, 344 * 20);
    assert.ok(Math.abs(stats.oiChange - (100 * minutes) / (344 - minutes)) < 1e-8);
    assert.equal(stats.bias, "Bullish");
    assert.equal(stats.rising, 20);
    assert.equal(stats.votes.liquidations, minutes === 15 ? 0 : 1);
  }
});
test("bearish bias needs broad declines, with long liquidations counted as selling pressure", () => {
  const series = basket(20, {
    ratio: 0.5,
    topRatio: 0.35,
    buySize: 50,
    sellSize: 50,
    longs: 8,
    shorts: 2,
  });
  for (const market of series) market.points.at(-1).mark = 1;
  const { stats } = window(series);
  assert.equal(stats.bias, "Bearish");
  assert.equal(stats.votes.takers, 0);
  assert.equal(stats.votes.liquidations, -1);
  assert.ok(stats.oiChange > 0);
  assert.equal(stats.falling, 20);
  assert.equal(window(series, 15).stats.bias, "Mixed");
});

test("do not double-count big or duplicated contracts when computing account and taker shares", () => {
  const series = basket(20, { ratio: 1, buySize: 1, sellSize: 1 });
  for (const p of series[0].points) {
    p.ratio = 3;
    p.buySize = 900000;
    p.sellSize = 100000;
    p.longs = 678;
  }
  series.push(series[0], { ...series[0], symbol: "UNLISTED" });
  const { stats } = window(series);
  assert.equal(stats.longShare, 51.25);
  assert.equal(stats.buyShare, 52);
  assert.equal(stats.votes.takers, 1);
  assert.equal(stats.count, 20);
  assert.equal(stats.longs, (678 + 19) * 60);
  assert.equal(stats.markets[0].symbol, names[0]);
});

test("a 2–2 split, weak breadth, or only account support stays Mixed", () => {
  const tied = basket(20, { ratio: 2, topRatio: 0.4, buySize: 40, sellSize: 60 });
  assert.equal(window(tied).stats.bias, "Mixed");
  const uneven = basket();
  for (const m of uneven.slice(0, 9)) m.points.at(-1).mark = 10;
  assert.equal(window(uneven).stats.bias, "Mixed");
  const flat = basket(20, { buySize: 50, sellSize: 50, longs: 0, shorts: 0 });
  const { stats } = window(flat);
  assert.equal(stats.bias, "Mixed");
  assert.equal(stats.shortLiquidated, null);
  assert.equal(stats.longs + stats.shorts, 0);
});
test("use a common fresh close without filling gaps, mixing windows or counting duplicate minutes", () => {
  const series = basket();
  for (const m of series.slice(0, 7)) m.points.pop();
  const { through, stats } = window(series);
  assert.equal(through, end - minute);
  assert.equal(stats.count, 20);
  assert.equal(stats.oi, 20 * 343);
  assert.equal(window(series, 60, end + maxBiasAge).stats.bias, "Insufficient data");
  assert.equal(window(series, 60, end + maxBiasAge + 1).stats, null);
  const withGaps = basket();
  for (const m of withGaps.slice(0, 6)) m.points.splice(-31, 1);
  const bad = window(withGaps).stats;
  assert.equal(bad.bias, "Insufficient data");
  assert.equal(bad.count, 14);
  assert.equal(window(withGaps, 15).stats.count, 20);
  withGaps[7].points.push({ ...withGaps[7].points.at(-1) });
  assert.equal(window(withGaps).stats.longs, 14 * 60);
});
test("exclude missing comparisons, unreported liquidation amounts and invalid volume from every metric", () => {
  const series = basket();
  series[0].points.at(-61).oi = 0;
  series[1].points.at(-61).mark = null;
  series[2].points.at(-1).topRatio = null;
  series[3].points.at(-24).longs = null;
  series[4].points.at(-2).sellSize = -1;
  const { stats } = window(series);
  assert.equal(stats.count, 15);
  assert.equal(stats.bias, "Bullish");
  assert.equal(stats.longs, 15 * 60);
  assert.equal(stats.oi, 15 * 344);
  assert.equal(window(basket(20, { sellSize: 0, buySize: 0 })).stats, null);
  assert.equal(window(basket(20, { ratio: null })).stats, null);
  assert.equal(window([], 60, NaN).stats, null);
});

test("expired, incomplete and repeated snapshots cannot hide or assemble a complete contract", () => {
  const [fresh] = basket(1);
  const sample = (points) => ({ symbol: fresh.symbol, points });
  const stale = sample(fresh.points.slice(0, -6));
  const left = sample(fresh.points.filter((_, i) => i % 2 === 0));
  const right = sample(fresh.points.filter((_, i) => i % 2 !== 0));
  assert.equal(window([left, right]).stats, null);
  const expected = window([fresh]);
  for (const snapshots of [
    [stale, fresh],
    [left, fresh],
    [fresh, right, stale],
    [fresh, structuredClone(fresh)],
  ])
    assert.deepEqual(window(snapshots), expected);
});

test("contradictory closes cannot decide a reading by arrival order", () => {
  const series = basket();
  for (const market of series.slice(0, 6)) {
    const close = market.points.at(-1);
    market.points.push({ ...close, mark: 1 }, { ...close });
  }
  const result = window(series);
  assert.equal(result.through, end - minute);
  assert.equal(result.stats.count, names.length);
  assert.equal(result.stats.oi, 343 * names.length);
  for (const market of series) market.points.reverse();
  assert.deepEqual(window(series), result);
  const expired = window(series, 60, end + maxBiasAge);
  assert.equal(expired.through, end);
  assert.equal(expired.stats.count, 14);
  assert.equal(expired.stats.bias, "Insufficient data");
});

test("conflicting contract histories only exclude windows containing the disputed minute", () => {
  const series = basket();
  const correction = structuredClone(series[0]);
  correction.points.at(-31).buySize = 10;
  const first = window([correction, ...series]);
  assert.equal(first.through, end);
  assert.equal(first.stats.count, 19);
  assert.equal(first.stats.longs, 19 * 60);
  assert.deepEqual(window([...series, correction]), first);
  assert.deepEqual(window([...series, correction], 15), window(series, 15));
  const conflict = { symbol: correction.symbol, points: [{ ...correction.points.at(-1), oi: 1 }] };
  assert.equal(window([...series, conflict]).stats.count, 19);
});

test("invalid per-market changes and overflowing totals never appear as fresh readings", () => {
  const series = basket();
  series[0].points.at(-61).oi = Number.MIN_VALUE;
  assert.equal(window(series).stats.count, 19);
  for (const market of series) market.points.at(-1).oi = Number.MAX_VALUE / 10;
  const fallback = window(series);
  assert.equal(fallback.through, end - minute);
  assert.equal(fallback.stats.oi, names.length * 343);
  assert.equal(window(series, 60, end + maxBiasAge).through, 0);
});

test("unstable response order, future observations and off-grid times cannot change a reading", () => {
  const series = basket();
  for (const [index, market] of series.entries()) market.points.at(-1).oi = index ? 0.03 : 100000000;
  const expected = derivativeOverview(series, names, end + 5000);
  for (const market of series) {
    const last = market.points.at(-1);
    market.points.push(null, { ...last, time: end + minute }, { ...last, time: end + 1 });
  }
  assert.deepEqual(derivativeOverview(series.reverse(), names, end + 5000), expected);
});
