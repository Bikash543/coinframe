import { test } from "node:test";
import assert from "node:assert/strict";
import { coreMeter, tradeMeter } from "../src/features/tradeMeter.ts";
import { chartTrend, againstTrend } from "../src/features/signals.ts";

const now = Date.UTC(2026, 10, 3);
const symbols = ["BTC", "ETH", ...Array.from({ length: 498 }, (_, i) => "S" + i)];
const tracked = symbols.slice(0, 20);
const refs = new Map(symbols.map((symbol) => [symbol, { symbol, open: 100, time: now - 14400000 }]));
function quotes(up, down = 500 - up) {
  return symbols.map((symbol, i) => ({
    symbol,
    price: i < up ? 101 : i < up + down ? 99 : 100,
    asOf: now,
    change: i < up ? 2 : i < up + down ? -2 : 0,
  }));
}
const run = (rows, books = "High", live = true, map = refs) =>
  tradeMeter(rows, map, now, tracked, live, books);

test("trade meter requires a majority on both windows and confirmation across the core", () => {
  assert.equal(run(quotes(300)).side, "buy");
  assert.equal(run(quotes(0)).side, "sell");
  assert.equal(run(quotes(299)).side, "wait");
  const r = quotes(500);
  r[0].change = -2;
  assert.equal(run(r).side, "wait");
  assert.equal(run(r).rising, 499);
  assert.equal(run(r).score, 100);
  r[0].asOf = now - 91000;
  assert.equal(run(r).core.ready, false);
  assert.equal(run(quotes(0, 0)).score, 0);
});
test("conflicting short and long windows never produce a trade from a one-sided rally", () => {
  const r = quotes(500);
  for (const q of r) q.change = -1;
  const x = run(r);
  assert.equal(x.score, 0);
  assert.equal(x.side, "wait");
  assert.equal(run(quotes(500), "Low").side, "wait");
  assert.equal(run(quotes(500), null).side, "wait");
  assert.equal(run(quotes(500), "High", false).score, null);
});
test("missing, invalid and duplicate records cannot satisfy coverage", () => {
  const rows = quotes(500).slice(0, 400);
  assert.equal(run(rows).side, "buy");
  for (const extra of [
    { asOf: NaN },
    { asOf: now + 6000 },
    { price: Infinity },
    { change: -100 },
    { price: 0 },
    { asOf: now - 91000 },
  ]) {
    const r = rows.slice(0, 399);
    r.push({ ...rows[399], ...extra }, r[0]);
    assert.equal(run(r).score, null);
  }
  const older = new Map(refs);
  older.set("BTC", { symbol: "BTC", open: 100, time: now - 15000000 });
  assert.equal(run(rows, "High", true, older).side, "wait");
});

test("coverage reconciles unique fresh quotes, invalid opens and expired references", () => {
  const rows = quotes(500);
  rows[0].asOf = now - 90_001;
  rows[1].price = "101";
  rows[2].change = Infinity;
  const map = new Map(refs);
  map.delete(rows[3].symbol);
  map.set(rows[4].symbol, map.get("BTC"));
  map.set(rows[5].symbol, { ...map.get(rows[5].symbol), open: "100" });
  map.set(rows[6].symbol, { ...map.get(rows[6].symbol), open: Infinity });
  map.set(rows[7].symbol, { ...map.get(rows[7].symbol), time: now - 14_700_001 });
  map.set(rows[8].symbol, { ...map.get(rows[8].symbol), time: now - 14_099_999 });
  rows.push(rows[7], rows[8], rows[9]);
  const x = run(rows, "High", true, map);
  assert.deepEqual(x.coverage, { sampled: true, fresh: 497, outsideWindow: 2, missingOpen: 4 });
  assert.equal(x.count, 491);
  assert.equal(x.core.count, 11);
  assert.equal(x.label, "Core incomplete");
  assert.equal(x.side, "wait");
  assert.equal(x.score, 100);
});

test("only the newest valid quote for a listed pair counts at the exact freshness boundaries", () => {
  const rows = quotes(500).slice(0, 400);
  rows[0].asOf = now - 90_000;
  rows[1].asOf = now + 5_000;
  const map = new Map(refs);
  map.set("BTC", { ...map.get("BTC"), time: now - 14_700_000 });
  map.set("ETH", { ...map.get("ETH"), time: now - 14_100_000 });
  const markets = new Set(symbols);
  const check = (input) => tradeMeter(input, map, now, tracked, true, "High", markets);
  assert.equal(check(rows).side, "buy");
  const other = { ...rows[0], symbol: "OTHER" };
  map.set("OTHER", { ...map.get("BTC"), symbol: "OTHER" });
  assert.equal(check([...rows.slice(0, 399), other]).score, null);
  const newer = { ...rows[0], asOf: now, price: 99, change: -2 };
  const x = check([...rows, newer, other]);
  assert.deepEqual(check([other, newer, ...rows]), x);
  assert.equal(x.count, 400);
  assert.equal(x.falling, 1);
  assert.equal(x.label, "Unconfirmed");
  assert.equal(x.side, "wait");
});

test("missing and stale feeds cannot be mistaken for measured mixed breadth", () => {
  const rows = quotes(500);
  const expired = new Map([...refs].map(([key, row]) => [key, { ...row, time: now - 14_700_001 }]));
  const tooRecent = new Map([...refs].map(([key, row]) => [key, { ...row, time: now - 14_099_999 }]));
  for (const [value, label] of [
    [run(rows, "High", false), "No live feed"],
    [tradeMeter(rows, undefined, now, tracked, true, "High"), "Loading"],
    [run(rows, "High", true, expired), "Stale 4h data"],
    [run(rows, "High", true, tooRecent), "No 4h matches"],
    [run(rows, "High", true, new Map()), "No 4h matches"],
    [run(rows.map((row) => ({ ...row, asOf: now - 90_001 }))), "No fresh quotes"],
    [run(rows.slice(0, 399)), "Partial data"],
  ]) {
    assert.equal(value.side, "wait");
    assert.equal(value.label, label);
    assert.equal(value.coverage.sampled, label !== "Loading" && label !== "No live feed");
    assert.equal(value.score, null);
  }
  const split = quotes(200, 200);
  split[400].price = 101;
  split[400].change = -1;
  const x = run(split);
  assert.equal(x.label, "Mixed");
  assert.equal(x.score, 0);
  assert.equal(x.flat, 99);
  assert.equal(x.count - x.rising - x.falling - x.flat, 1);
});

test("a missing order book or low depth blocks a bias without hiding measured breadth", () => {
  const rows = quotes(300);
  for (const [grade, label] of [
    [null, "Awaiting depth"],
    ["Low", "Low liquidity"],
  ]) {
    const x = run(rows, grade);
    assert.equal(x.side, "wait");
    assert.equal(x.label, label);
    assert.equal(x.score, 20);
  }
  assert.equal(run(rows, "Moderate").label, "Bullish bias");
  assert.equal(run(quotes(0), "High").label, "Bearish bias");
});

test("core move threshold, leadership and duplicate filtering work on both sides", () => {
  const moves = tracked.map((symbol, i) => ({ symbol, four: i < 12 ? -0.25 : 0, day: -0.5 }));
  assert.equal(coreMeter(moves).side, "sell");
  moves[11].four = -0.249;
  assert.equal(coreMeter([...moves, ...moves.slice(0, 6)]).side, "wait");
  assert.equal(coreMeter(moves.slice(0, 17)).ready, false);
});
test("trend uses the last closed candle and reports only confirmed range breaks", () => {
  for (const interval of [5, 15, 60, 240, 1440]) {
    const step = interval * 60;
    const bars = Array.from({ length: 48 }, (_, i) => ({
      time: now / 1000 - (48 - i) * step,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100.7 + i,
      volume: 20,
    }));
    const latest = { ...bars.at(-1), time: now / 1000, close: 1, low: 1, closed: false };
    const trend = chartTrend([...bars, latest], interval, now);
    assert.equal(trend.direction, "Bullish");
    assert.equal(trend.breakout, "Breakout");
    assert.ok(againstTrend(trend.direction, "Short"));
    assert.equal(againstTrend(trend.direction, "Long"), false);
    const down = bars.map((b) => ({
      ...b,
      open: 300 - b.open,
      close: 300 - b.close,
      high: 300 - b.low,
      low: 300 - b.high,
    }));
    assert.equal(chartTrend(down, interval, now).breakout, "Breakdown");
    assert.ok(againstTrend(chartTrend(down, interval, now).direction, "Long"));
    assert.equal(chartTrend(down.slice(0, -1), interval, now), null);
    assert.equal(
      chartTrend([...bars.slice(0, -1), { ...bars.at(-1), closed: false }], interval, now),
      null,
    );
  }
  assert.equal(againstTrend("Sideways", "Long"), false);
  assert.equal(againstTrend(undefined, "Short"), false);
});

test("the first live tick cannot change a completed trend or its RSI", () => {
  const bars = Array.from({ length: 120 }, (_, index) => {
    const close = index === 0 ? 1000 : index === 119 ? 100.001 : 100;
    return {
      time: now / 1000 - (120 - index) * 300,
      open: close,
      high: close,
      low: close - 0.01,
      close,
      volume: 20,
      closed: true,
    };
  });
  const live = { ...bars.at(-1), time: now / 1000, closed: false };
  const before = chartTrend(bars, 5, now);
  assert.equal(before.direction, "Bullish");
  assert.equal(before.breakout, "Breakout");
  assert.deepEqual(chartTrend([...bars, live], 5, now), before);
  assert.deepEqual(chartTrend([...bars.slice(1), live], 5, now), before);
});
test("a close at the prior high is inside the range and a flat market has no directional warning", () => {
  const bars = Array.from({ length: 33 }, (_, i) => ({
    time: now / 1000 - (33 - i) * 300,
    open: 100,
    high: 100,
    low: 99,
    close: 100,
    volume: 20,
  }));
  const trend = chartTrend(bars, 5, now);
  assert.equal(trend.direction, "Sideways");
  assert.equal(trend.breakout, "Inside range");
  for (const side of ["Long", "Short"]) assert.equal(againstTrend(trend.direction, side), false);
  const zeroRange = bars.map((bar) => ({ ...bar, low: bar.high }));
  assert.equal(chartTrend(zeroRange, 5, now), null);
});
