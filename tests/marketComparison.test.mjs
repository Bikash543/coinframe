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
