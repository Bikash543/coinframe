import { test } from "node:test";
import assert from "node:assert/strict";
import { compareMarkets, matchMarkets, spans } from "../src/features/marketComparison.ts";
const end = 1800000000;
const candles = (price, step, count) =>
  Array.from({ length: count + 2 }, (_, i) => ({
    time: end - (count + 1 - i) * step,
    close: price + i,
  }));
test("comparisons use the same confirmed closes and exclude the developing candle", () => {
  for (const [span, { minutes, count }] of Object.entries(spans)) {
    const step = minutes * 60;
    const cut = Math.floor(end / step) * step;
    const history = candles(100, step, count).map((c) => ({ ...c, time: c.time + cut - end }));
    const { times, lines } = compareMarkets(
      { BTC: history.slice().reverse(), ETH: history.map((c) => ({ ...c, close: c.close * 2 })) },
      span,
      (cut + step - 1) * 1000,
    );
    assert.equal(times.at(-1), cut);
    assert.equal(times[0], cut - count * step);
    assert.equal(lines[0].prices.at(-1), 100 + count);
    assert.equal(lines[0].values[0], 0);
    assert.deepEqual(lines[0].values, lines[1].values);
    assert.ok(Math.abs(lines[0].change - count) < 1e-8);
  }
});
test("gaps never become flat movement or a shorter comparison period", () => {
  const arr = candles(50, 900, 96);
  arr[23].close = NaN;
  arr[41].close = 0;
  const {
    lines: [a, b, c],
  } = compareMarkets({ A: arr, B: arr.slice(1), C: arr.slice(0, 90) }, "24h", end * 1000);
  assert.equal(a.gaps, 2);
  assert.equal(a.values[23], null);
  assert.equal(a.values[41], null);
  assert.equal(b.change, null);
  assert.equal(b.high, null);
  assert.equal(c.change, null);
});
test("pair, partial name and watchlist searches keep the best match first", () => {
  const pairs = ["BTCT", "ETH", "BTC", "XBT"];
  const names = { BTC: "Bitcoin", ETH: "Ethereum" };
  assert.equal(matchMarkets(" btc/USDT ", pairs, names)[0], "BTC");
  assert.equal(matchMarkets("ethusdt", pairs, names)[0], "ETH");
  assert.deepEqual(matchMarkets("bitc", pairs, names), ["BTC"]);
  assert.deepEqual(matchMarkets("", pairs, names, ["XBT"]), ["XBT", "BTCT", "ETH", "BTC"]);
  assert.deepEqual(matchMarkets("abcd", pairs, names), []);
});

test("provisional and conflicting closes are gaps and hide unreliable ranges", () => {
  const rows = candles(50, 900, 96);
  rows[9].closed = false;
  rows.push({ ...rows[25], close: 99 });
  const line = compareMarkets({ TEST: rows }, "24h", end * 1000).lines[0];
  assert.equal(line.gaps, 2);
  assert.equal(line.prices[9], null);
  assert.equal(line.prices[25], null);
  assert.equal(line.high, null);
  assert.equal(line.low, null);
  assert.equal(line.drawdown, null);
  assert.notEqual(line.change, null);
});
test("drawdown uses earlier peaks and excludes the unclosed candle", () => {
  const rows = candles(100, 900, 96);
  rows[10].close = 200;
  rows[11].close = 100;
  rows.at(-1).close = 0.01;
  const line = compareMarkets({ TEST: rows }, "24h", end * 1000).lines[0];
  assert.equal(line.drawdown, -50);
  assert.equal(line.high, 100);
  assert.equal(line.low, 0);
});

test("each UTC boundary shifts the window once and never carries a stale price forward", () => {
  const midnight = Date.UTC(2028, 2, 1);
  for (const [span, { minutes, count }] of Object.entries(spans)) {
    const step = minutes * 60;
    const cut = midnight / 1000;
    const complete = Array.from({ length: count + 2 }, (_, i) => ({
      time: cut - (count + 2 - i) * step,
      close: 100 + i,
      closed: true,
    }));
    const stale = complete.slice(0, -1);
    const history = { A: complete, B: stale };
    const before = compareMarkets(history, span, midnight - 1);
    const after = compareMarkets(history, span, midnight);
    assert.equal(before.times.at(-1), cut - step);
    assert.equal(before.lines[1].gaps, 0);
    assert.equal(after.times.at(-1), cut);
    assert.deepEqual(before.times.slice(1), after.times.slice(0, -1));
    assert.equal(after.lines[0].prices[0], 101);
    assert.equal(after.lines[0].prices.at(-1), 101 + count);
    assert.equal(after.lines[1].gaps, 1);
    assert.equal(after.lines[1].prices.at(-1), null);
    assert.equal(after.lines[1].change, null);
  }
});

test("only properly aligned, confirmed closes or archive bars count", () => {
  const rows = candles(100, 900, 96);
  rows[1].closed = true;
  rows[2].closed = "false";
  rows[3].closed = null;
  rows[4].closed = 1;
  rows[5].time += 1;
  rows[6].time *= 1000;
  rows[7].close = "107";
  rows[8] = null;
  delete rows[9];
  rows[10].close = Infinity;
  rows.push({ ...rows[1] }, { ...rows[1], close: 12, closed: false });
  const [line, missing] = compareMarkets({ A: rows, B: [] }, "24h", end * 1000).lines;
  assert.equal(line.gaps, 9);
  assert.deepEqual(line.prices.slice(0, 11), [100, 101, ...Array(9).fill(null)]);
  assert.equal(line.change, 96);
  assert.equal(missing.gaps, 97);
  assert.ok(missing.values.every((p) => p === null));
});

test("an ambiguous opening close never rebases the comparison on a later bar", () => {
  const rows = candles(100, 900, 96);
  rows.push({ ...rows[0], close: 101 }, { ...rows[0] });
  const [a, b] = compareMarkets({ A: rows, B: rows.toReversed() }, "24h", end * 1000).lines;
  for (const line of [a, b]) {
    assert.equal(line.gaps, 1);
    assert.equal(line.prices[0], null);
    assert.equal(line.prices.at(-1), 196);
    assert.ok(line.values.every((p) => p === null));
    assert.equal(line.change, null);
    assert.equal(line.drawdown, null);
  }
});

test("overflow never reaches the plot, rankings or range statistics", () => {
  const rows = candles(1, 900, 96);
  rows[96].close = Number.MAX_VALUE;
  const [line] = compareMarkets({ A: rows }, "24h", end * 1000).lines;
  assert.equal(line.gaps, 1);
  assert.equal(line.values.at(-1), null);
  assert.equal(line.change, null);
  assert.equal(line.high, null);
  assert.equal(line.low, null);
  assert.equal(line.drawdown, null);
});

test("invalid clocks produce no timestamps or comparable values", () => {
  for (const now of [NaN, Infinity, 0, -1, Number.MAX_VALUE]) {
    const { times, lines } = compareMarkets({ A: candles(100, 900, 96) }, "24h", now);
    assert.deepEqual(times, []);
    assert.equal(lines[0].change, null);
    assert.equal(lines[0].gaps, 97);
    assert.equal(lines[0].drawdown, null);
  }
});

test("returns and drawdown retain small price differences at a large baseline", () => {
  const base = 10 ** 16;
  const rows = candles(100, 900, 96).map((row) => ({ ...row, close: base }));
  rows[1].close = base - 2;
  rows[96].close = base + 2;
  const [line] = compareMarkets({ A: rows }, "24h", end * 1000).lines;
  assert.equal(line.change, 2e-14);
  assert.equal(line.high, 2e-14);
  assert.equal(line.low, -2e-14);
  assert.equal(line.drawdown, -2e-14);
});
