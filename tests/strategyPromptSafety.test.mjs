import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSettings } from "../src/features/promptSettings.ts";
import { describeStrategy, parseStrategy } from "../src/features/strategyText.ts";

function parse(text) {
  const { rules, settings } = extractSettings(text);
  return { strategy: parseStrategy(rules), settings };
}

function read(text) {
  const { strategy, settings } = parse(text);
  const preview = describeStrategy(strategy);
  assert.deepEqual(parseStrategy(preview), strategy);
  return { preview, settings };
}

test("a close can be a candle value or the action that ends a position", () => {
  const expected = "Long when close > open and close < EMA(21). Exit when RSI(14) > 70.";
  for (const input of [
    "Buy when close > open and close < EMA21 and close my position if RSI is overbought",
    "Buy when close > open and close < EMA21, then close the long trade whenever RSI > 70.",
    "Long entry:\n- Close > open.\n- Close < EMA(21).\nClose once RSI > 70.",
    "Buy when close > open and close < EMA21 and then sell when RSI > 70.",
  ])
    assert.equal(read(input).preview, expected, input);
});

test("explicit sell short and directional crossings keep entry and exit distinct", () => {
  const expected = "Short when EMA(9) crosses below EMA(21). Exit when EMA(9) crosses above EMA(21).";
  for (const input of [
    "Sell short if EMA9 crosses down through EMA21, then buy to cover if EMA9 crosses up through EMA21.",
    "When EMA9 crosses below EMA21, sell short. Close short when EMA9 crosses above EMA21.",
  ])
    assert.equal(read(input).preview, expected, input);
});

test("an ambiguous number or arithmetic expression never becomes a different price", () => {
  for (const amount of ["0,005", "$0,000,015", "1.000,001", "2**0**", "2__0__", "2\x600\x60"]) {
    assert.throws(() => parse("Buy when price > " + amount), Error, amount);
  }
  assert.throws(() => parse("Buy if close > 1. Balance 0,005 USDT."), /decimal point/);
  assert.throws(() => parse("Buy if close > 1. Leverage 2**0**x."), /settings/);
  assert.throws(() => parse("Buy if close > 2**3**"), /Arithmetic/);
  assert.equal(read("**Buy** if **close** > **$50,000.25**.").preview, "Long when close > 50000.25.");
  assert.equal(read("Buy when close > 0.005").preview, "Long when close > 0.005.");
});

test("incomplete clauses, mismatched directions and unsupported instructions block a test", () => {
  for (const text of [
    "Buy if RSI < 30, then",
    "Buy if RSI < 30 and then sell",
    "Sell short if close > EMA9, then close long when close < EMA9",
    "Buy when close > EMA9, then sell short when close < EMA9",
    "Sell when close < EMA9, then buy long when close > EMA9",
    "Sell short when RSI > 70, then cover to cover if RSI < 30",
    "Buy when RSI < $30",
    "Sell when $70 < RSI",
    "Buy when close > 5 with risk 1% per trade if RSI is overbought",
    "Buy when close > 5 with fee 0.2% round trip",
    "Buy when close > 5 with a stop loss of 2% or a take profit of 3%",
    "Buy when close > 5 unless volume is low",
    "Buy when close > 5, then exit after three candles",
  ])
    assert.throws(() => parse(text), Error, text);
});

test("inline settings keep their units and cannot override the leverage limit", () => {
  const input =
    "Buy if RSI < 30 and price > SMA20 with risk 1% per trade and a fee of 0.1% per side and leverage 50x.";
  assert.deepEqual(read(input), {
    preview: "Long when RSI(14) < 30 and close > SMA(20).",
    settings: { risk: "1", fee: "0.1", leverage: "50" },
  });
  assert.deepEqual(read("Buy when close > 5 with stop loss 1%, take profit 2%, and leverage 20x."), {
    preview: "Long when close > 5.",
    settings: { stop: "1", target: "2", leverage: "20" },
  });
  for (const leverage of ["0x", "2.5x", "50.00000000000000001x", "51x", "100x"]) {
    assert.throws(() => parse("Buy when close > 5 with leverage " + leverage), /leverage.*50/i);
  }
});
