import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStrategy } from "../src/features/strategyText.ts";
import { historyLookback, strategyWarmup } from "../src/features/strategyWarmup.ts";
import { dayTime, day } from "../src/features/testWindow.ts";

const archive = dayTime("2025-12-01");
function check(text, count, prior = 0) {
  const start = archive + prior * day;
  return strategyWarmup(parseStrategy(text), 1440, start, start + count * day, archive).warning;
}

test("an entry must have time to trigger before the final fill bar", () => {
  assert.equal(check("Buy when close > 1.", 2), "");
  assert.throws(() => check("Buy when close > 1.", 1, 20), /at least two/);
  assert.match(check("Buy when close > EMA(3).", 4), /Entry.*2 more candles/);
  assert.throws(() => check("Buy when close > EMA(3).", 3), /Entry needs at least 4/);
  assert.equal(check("Buy when close > EMA(3).", 2, 2), "");
  assert.equal(check("Buy when close crosses above SMA(3).", 2, 3), "");
  assert.throws(() => check("Buy when close crosses above EMA(3).", 2, 2), /at least 5/);
  assert.equal(check("Sell when SMA(3) crosses below EMA(4).", 2, 4), "");
});

test("an impossible daily lookback cannot silently produce a flat or incomplete report", () => {
  assert.throws(() => check("Buy when close > EMA(500).", 91, 274), /501 candles.*365/);
  assert.throws(
    () => check("Buy when close > 1. Exit when close < SMA(500).", 91, 274),
    /Exit needs at least 501/,
  );
  const start = archive + day;
  const rule = parseStrategy("Buy when close > EMA(500).");
  assert.match(strategyWarmup(rule, 5, start, start + day, archive).warning, /211 more candles/);
  assert.equal(strategyWarmup(rule, 5, start + day, start + 2 * day, archive).warning, "");
});

test("RSI and prior channels need an additional bar, and crossings need another", () => {
  for (const condition of ["RSI(3) > 50", "close > highest(3)", "close < lowest(3)"]) {
    const text = "Buy when " + condition + ".";
    assert.throws(() => check(text, 4), /at least 5/);
    assert.equal(check(text, 2, 3), "");
  }
  assert.throws(() => check("Buy when RSI(3) crosses above 55.", 5), /at least 6/);
});

test("OHLCV is immediate and volumeSMA and ATR initialize on the nth candle", () => {
  assert.equal(check("Buy when high > open and low < close and volume > 0.", 2), "");
  for (const condition of ["volume > volumeSMA(4)", "ATR(4) > 1"]) {
    const text = "Buy when " + condition + ".";
    assert.throws(() => check(text, 4), /at least 5/);
    assert.equal(check(text, 2, 3), "");
  }
});

test("OR permits a shorter path and warns when an alternative cannot trigger", () => {
  assert.match(
    check("Buy when close > 1 or (RSI(14) > 55 and close > SMA(30)).", 10),
    /entry alternatives/,
  );
  assert.throws(
    () => check("Buy when (close > 1 or close > EMA(500)) and close crosses above EMA(3).", 4),
    /at least 5/,
  );
  assert.match(
    check("Buy when close > 1. Exit when close < SMA(500) or close < 1.", 5),
    /exit alternatives/,
  );
  assert.throws(() => check("Sell when close < EMA(9) or RSI(14) < 45.", 9), /at least 10/);
});

test("exit signals can first use the entry fill candle", () => {
  const text = "Buy when close > 1. Exit when close < SMA(2).";
  assert.equal(check(text, 3), "");
  assert.match(check(text, 2), /last candle/);
  assert.match(check("Buy when close > EMA(3). Exit when close < 1.", 4), /last candle/);
  assert.match(check("Buy when close > 1. Exit when close < SMA(3).", 4), /Exit.*1 more candle/);
});

test("reduce history downloads only when all strategy conditions have finite windows", () => {
  const lookback = text => historyLookback(parseStrategy(text));
  assert.equal(lookback("Buy when high > open and low < close."), 0);
  assert.equal(lookback("Buy when close > SMA(20)."), 19);
  assert.equal(lookback("Buy when close crosses above SMA(20)."), 20);
  assert.equal(lookback("Buy when close crosses above highest(20)."), 21);
  assert.equal(lookback("Buy when close > SMA(7) or volume > volumeSMA(40). Exit when close < lowest(50)."), 50);
  for(const indicator of ["EMA(8)", "ATR(14)", "RSI(14)"])
    assert.equal(lookback("Buy when close > 1. Exit when "+indicator+" < 20."), 2500);
});
