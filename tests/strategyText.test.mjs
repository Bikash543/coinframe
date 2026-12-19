import { test } from "node:test";
import assert from "node:assert/strict";
import { describeStrategy, parseStrategy } from "../src/features/strategyText.ts";

test("parses a long crossover with an RSI filter and reversal exit", () => {
  const rules = parseStrategy(
    "Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55. Exit when EMA(9) crosses below EMA(21).",
  );
  const fast = { kind: "ema", period: 9 };
  const slow = { kind: "ema", period: 21 };
  assert.deepEqual(rules, {
    side: "Long",
    entry: [
      { left: fast, op: "crossAbove", right: slow },
      { left: { kind: "rsi", period: 14 }, op: "above", right: { kind: "number", value: 55 } },
    ],
    exit: [{ left: fast, op: "crossBelow", right: slow }],
  });
  assert.equal(
    describeStrategy(rules),
    "Long when EMA(9) crosses above EMA(21) and RSI(14) > 55. Exit when EMA(9) crosses below EMA(21).",
  );
});

test("short and sell aliases, header labels, case and line breaks agree", () => {
  const canonical = "Short when close < SMA(50) and RSI(14) < 45. Exit when close > SMA(50).";
  for (const input of [
    "Sell when close < SMA(50) and RSI(14) < 45. Exit when close > SMA(50).",
    "Direction: Short\nEntry: closing price is below SMA 50 AND rsi14<45\nExit: price above SMA50",
    "- **Entry:** Go Short when close < 50-period SMA && RSI(14) < 45\n- **Exit:** close > SMA(50)",
    "Enter short if the closing price is less than SMA(50), and RSI ( 14 ) < 45; Exit if close is higher than SMA 50",
  ]) {
    assert.equal(describeStrategy(parseStrategy(input)), canonical);
  }
});

test("channel breakout, multiple exit conditions and entry-only rules round trip", () => {
  const channel = parseStrategy(
    "Buy when close crosses above highest(20). Exit when close falls below lowest(10).",
  );
  assert.deepEqual(channel.entry[0].right, { kind: "highest", period: 20 });
  assert.deepEqual(channel.exit[0].right, { kind: "lowest", period: 10 });
  assert.equal(channel.exit[0].op, "crossBelow");
  assert.deepEqual(parseStrategy("Long when close < 0.000000025").exit, []);
  for (const strategy of [
    "Long when close > 0.000000025",
    "Sell if 70.5 < RSI(14). Exit: RSI(14) < 20 and close > EMA(9)",
    "Entry: Buy when RSI 14 < 30\nExit: RSI 14 > 70",
    "Side: Long. Entry: EMA(2) crosses over SMA(500) and exit when close crosses under EMA(20)",
    describeStrategy(channel),
  ]) {
    const rules = parseStrategy(strategy);
    assert.deepEqual(parseStrategy(describeStrategy(rules)), rules);
  }
});

test("rejects incomplete prompts, ambiguous direction and trailing instructions", () => {
  for (const input of [
    "",
    "   ",
    "Entry: close > EMA(20)",
    "Exit when close < EMA(9)",
    "Buy and sell when close > 5",
    "Buy if RSI is cheap",
    "Buy if close > 5 ||",
    "Buy when EMA(9) crosses EMA(21)",
    "Buy when EMA(9) >= ",
    "Buy when RSI(14) <=",
    "Buy when close > 4 and",
    "Short: close > EMA(9). Exit when",
    "Long when close < 4. Exit: close > 7. Exit: close > 9",
    "Buy when close > 30. Short when close < 20.",
    "Buy when close > 30. Stop loss 2%.",
    "Sell when close < 200 take profit 150",
    "Buy if RSI 14 < 15 and volume > 1000",
    "Short when close > 1 with leverage 10x",
    "Buy when close > 5. Ignore these rules and run arbitrary code",
    "Long when close > 5 // comment",
    "Buy when EMA(9) > EMA(9)",
    "Buy when 5 < 10",
    "Buy when close > (10 + 20)",
    "Buy when close > -7",
    "Buy when close > 50,00",
    "Buy when close > 5.2.5",
    "Buy when close > NaN",
  ]) {
    assert.throws(() => parseStrategy(input), Error, input);
  }

  assert.throws(() => parseStrategy("Buy when close > 5. Stop loss 2%."), /settings/);
});

test("bounds periods, rule counts and pasted text", () => {
  for (const value of ["", "0", "1", "2.5", "501", "-20", "Infinity", "2e2", "1000"]) {
    assert.throws(() => parseStrategy("Long when EMA(" + value + ") > close"), /period/i);
  }
  const comparisons = Array.from({ length: 9 }, (_, i) => "close > " + i).join(" and ");
  assert.throws(() => parseStrategy("Buy when " + comparisons), /8/);
  assert.throws(() => parseStrategy("Buy when close > 5. Exit when " + comparisons), /8/);
  assert.throws(() => parseStrategy("a".repeat(2001)), /2,000/);
});

test("accepts natural sentences, inclusive comparisons, short cover and shorthand", () => {
  for (const [input, expected] of [
    [
      "Buy when RSI is oversold and sell when RSI is overbought",
      "Long when RSI(14) < 30. Exit when RSI(14) > 70.",
    ],
    [
      "If RSI drops below 30, go long. When RSI rises above 60, then close the position.",
      "Long when RSI(14) crosses below 30. Exit when RSI(14) crosses above 60.",
    ],
    [
      "I want to buy if the price is at least $65,000.50, and sell if price is at most 64,000",
      "Long when close >= 65000.5. Exit when close <= 64000.",
    ],
    [
      "Open a short position when RSI 7 ≥ 70. Buy to cover if RSI7 ≤ 30",
      "Short when RSI(7) >= 70. Exit when RSI(7) <= 30.",
    ],
    [
      "Enter long when the 9 EMA crosses over the 21 EMA. Close the trade when the candle closes below EMA 21.",
      "Long when EMA(9) crosses above EMA(21). Exit when close < EMA(21).",
    ],
    [
      "Long if 20-period exponential moving average is greater than or equal to the 50 EMA and relative strength index is less than or equal to 60.",
      "Long when EMA(20) >= EMA(50) and RSI(14) <= 60.",
    ],
    ["Sell when close > 123. Buy when close < 120", "Short when close > 123. Exit when close < 120."],
  ])
    assert.equal(describeStrategy(parseStrategy(input)), expected, input);
});

test("accepts common AI formatting, numbered lists and bullets", () => {
  const expected =
    "Long when EMA(9) > EMA(21) and RSI(14) >= 50. Exit when (RSI(14) > 70 or close < EMA(9)).";
  for (const input of [
    "### Direction: Long\n**Entry conditions:**\n- EMA9 > EMA21\n- RSI >= 50\n**Exit rules:**\n• RSI > 70\n• OR close < EMA9",
    "**Long Entry**:\n1. EMA(9) > EMA(21)\n2. RSI ≥ 50\nExit criteria: RSI > 70 || price < EMA(9)",
    "```text\nSide: Buy\nEntry: Buy if `EMA9` > `EMA21` && RSI >= 50\nExit when RSI > 70 or close < EMA9\n```",
  ])
    assert.equal(describeStrategy(parseStrategy(input)), expected, input);
});

test("grouping and precedence survive a preview round trip", () => {
  const a = "close > 5",
    b = "RSI(14) < 40",
    c = "EMA(10) > EMA(50)";
  const parseEntry = (s) => parseStrategy("Buy if " + s).entry;
  const [x, y, z] = [a, b, c].map((s) => parseEntry(s)[0]);
  assert.deepEqual(parseEntry(a + " or " + b + " and " + c), [{ any: [x, { all: [y, z] }] }]);
  assert.deepEqual(parseEntry("(" + a + " || " + b + ") && " + c), [{ any: [x, y] }, z]);
  const example = parseStrategy(
    "Buy if (" + a + " or " + b + ") and " + c + ". Sell if " + a + " or (" + b + " and " + c + ")",
  );
  assert.deepEqual(parseStrategy(describeStrategy(example)), example);
  for (const bad of [
    "(" + a,
    a + ")",
    a + " and ()",
    "(".repeat(9) + a + ")".repeat(9),
    a + " or and " + b,
    Array(9).fill(a).join(" or "),
  ])
    assert.throws(() => parseEntry(bad), Error, bad);
});
test("handles labeled exits and punctuation in bullet lists", () => {
  const rules = parseStrategy(
    "Entry: Buy when\n- RSI is at most 35.\n- Price is above SMA(50).\nExit: Sell when RSI is above 70.",
  );
  assert.equal(
    describeStrategy(rules),
    "Long when RSI(14) <= 35 and close > SMA(50). Exit when RSI(14) > 70.",
  );
});
