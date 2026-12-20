import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSettings } from "../src/features/promptSettings.ts";
import { parseStrategy } from "../src/features/strategyText.ts";

test("detects full clauses while leaving trading rules and decimal thresholds intact", () => {
  const rules = "Buy when close > 0.0125, and RSI(14) < 50. Exit when close < EMA(21).";
  const result = extractSettings(
    rules + " Stop loss: 2%, Take profit: 4%, Leverage: 3x; Risk 0.5% per trade. Fee per side: .10%.",
  );
  assert.equal(result.rules, rules);
  assert.deepEqual(parseStrategy(result.rules), parseStrategy(rules));
  assert.deepEqual(result.settings, {
    stop: "2",
    target: "4",
    leverage: "3",
    risk: "0.5",
    fee: "0.10",
  });
});

test("bullet labels, Markdown and comma-grouped balances", () => {
  const input = [
    "1. **Market:** btc/usdt",
    "- **Timeframe**: 1h",
    "• $10,000.50 starting balance",
    "* **Risk per trade:** 1%",
    "- **SL:** **1.5%**",
    "- R:R 1:2.5",
    "- 4x leverage",
    "0.1% fee per side",
    "**Entry:** Long if close > EMA(10)",
    "**Exit:** close < EMA(10)",
  ].join("\r\n");
  const { rules, settings } = extractSettings(input);
  assert.deepEqual(settings, {
    symbol: "BTC",
    minutes: "60",
    balance: "10000.50",
    risk: "1",
    stop: "1.5",
    reward: "2.5",
    leverage: "4",
    fee: "0.1",
  });
  assert.equal(rules, "**Entry:** Long if close > EMA(10)\r\n**Exit:** close < EMA(10)");
});

test("settings-only prompts, unit conversion and equivalent labels", () => {
  for (const [text, expected] of [
    ["BTC/USDT,1h,SL 2%,TP 4%", { symbol: "BTC", minutes: "60", stop: "2", target: "4" }],
    ["Pair: ETHUSDT; interval=4 hours; leverage: 5×", { symbol: "ETH", minutes: "240", leverage: "5" }],
    ["Market: SOL. 15m. Initial balance: 2500 USDT.", { symbol: "SOL", minutes: "15", balance: "2500" }],
    ["1d, Fee 0% per side, Risk 1%, 2% stop-loss", { minutes: "1440", fee: "0", risk: "1", stop: "2" }],
    ["Risk / reward: 1:3", { reward: "3" }],
    ["Take profit 2R", { reward: "2" }],
  ])
    assert.deepEqual(extractSettings(text), { rules: "", settings: expected }, text);
  assert.equal(extractSettings("Long when close > 100, SL 1%, TP 4%").rules, "Long when close > 100");
  const mixed = "Buy if close > EMA(9).\n- SL 2%.\n- TP 4%.\nExit if close < EMA(9).";
  assert.equal(extractSettings(mixed).rules, "Buy if close > EMA(9).\nExit if close < EMA(9).");
  assert.equal(extractSettings("SL 2%. Buy if close > EMA(9),").rules, "Buy if close > EMA(9),");
});

test("unknowns, prices, conditional instructions and malformed settings stay visible", () => {
  const original = [
    " Buy when close > 50,000, and RSI(14) < 70.",
    "Use leverage 3x when price recovers",
    "Stop loss: 63000",
    "TP 70000 USDT",
    "Trailing stop 1%",
    "SL 2% if volume increases",
    "Risk: 1% per week",
    "Fee: 0.25% round trip",
    "R:R 2:3",
    "Timeframe: 1h or 4h",
    "BTC/EUR",
    "500 USDT",
    "500USDT",
    "balance: 10,00",
    "Unknown: keep me!",
    "run(1); alert('x');",
  ].join("\n");
  assert.deepEqual(extractSettings(original), { rules: original, settings: {} });
  assert.deepEqual(extractSettings("Leverage: 2x\n" + original), {
    rules: original.trim(),
    settings: { leverage: "2" },
  });
});

test("duplicate and conflicting settings are explicit errors", () => {
  for (const text of ["SL 2%, Stop loss 3%", "TP 1%. TP 1%.", "1h; 4h", "BTC/USDT\nSymbol: ETH"]) {
    assert.throws(() => extractSettings(text), /more than once/);
  }
  for (const text of ["TP 4%. RR 1:2", "R:R 1:2, Take Profit 4%"]) {
    assert.throws(
      () => extractSettings(text),
      /either a take-profit percentage or a risk\/reward ratio/,
    );
  }
});
test("recognizes plain language stops and targets without losing AND in comparisons", () => {
  const input =
    "Buy when RSI is below 30 and price > SMA(20) with a stop loss of 1.5% and a take profit of 3%.";
  const { rules, settings } = extractSettings(input);
  assert.deepEqual(settings, { stop: "1.5", target: "3" });
  assert.equal(parseStrategy(rules).entry.length, 2);
  const conditional = "Buy if RSI < 30 with a stop loss of 1% only if price falls.";
  assert.deepEqual(extractSettings(conditional), { rules: conditional, settings: {} });
});

test("explicit slippage in basis points survives prompt extraction", () => {
  for (const [text, expected] of [
    ["Slippage: 5 bps", "5"],
    ["Slippage per side 1 bp", "1"],
    ["Slippage 0bps per side", "0"],
    ["- **Slippage:** 100 basis points", "100"],
    ["5 bps slippage", "5"],
  ]) {
    const rules = "Long if volume > SMA(volume, 20) and high > highest(50).";
    const result = extractSettings(rules + "\n" + text + ", Fee 0.2% per side");
    assert.deepEqual(result.settings, { slippageBps: expected, fee: "0.2" });
    assert.equal(result.rules, rules);
    assert.equal(parseStrategy(result.rules).entry.length, 2);
  }
  const result = extractSettings("Buy if ATR(14) > 50 with slippage of 3 bps and fee of 0.1%.");
  assert.deepEqual(result.settings, { slippageBps: "3", fee: "0.1" });
  assert.equal(parseStrategy(result.rules).entry.length, 1);
});

test("ambiguous slippage cannot be silently applied", () => {
  for (const value of [
    "-1 bps",
    "1.5 bps",
    "10",
    "0.05%",
    "5 bps if volume rises",
    "5 bps round trip",
  ]) {
    const text = "Long if high > 50.\nSlippage: " + value;
    assert.deepEqual(extractSettings(text), { rules: text, settings: {} });
    assert.throws(() => parseStrategy(text), /slippage/);
  }
  assert.throws(() => extractSettings("Slippage 101 bps"), /100 bps/);
  assert.throws(() => extractSettings("Slippage 3 bps, Slippage 5 bps"), /more than once/);
});
