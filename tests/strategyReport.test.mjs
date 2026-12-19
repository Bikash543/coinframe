import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { readCandles, aggregateCandles } from "../src/features/archiveCandles.ts";
import { simulate } from "../src/features/backtestEngine.ts";
import { parseStrategy } from "../src/features/strategyText.ts";
import { buildReport } from "../src/features/backtestReport.ts";
import { dayTime, rangeFor, validateRequest } from "../src/features/testWindow.ts";
import archives from "../src/lib/archives.json" with { type: "json" };

test("a real archive runs the same strategy for both plans and returns only in-range prices", async () => {
  const data = await readFile(new URL("../history/BTCUSDT-5m.csv.gz", import.meta.url));
  const base = readCandles(gunzipSync(data).toString("utf8"));
  const market = archives.BTC;
  assert.equal(base[0].time, dayTime(market.start));
  assert.equal(base.at(-1).time + 300, dayTime(market.end) + 86400);
  const input = {
    ...rangeFor(market, 3),
    symbol: "BTC",
    text: "Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55. Exit when EMA(9) crosses below EMA(21).",
    balance: 12345,
    minutes: 60,
    leverage: 3,
    stop: 1.5,
    reward: 2,
    risk: 0.5,
    fee: 0.1,
  };
  const p = validateRequest(input, market, false);
  const rules = parseStrategy(input.text);
  const bars = aggregateCandles(base, 60);
  const result = simulate(bars, 60, rules, p);
  const other = simulate(bars, 60, rules, validateRequest(input, market, true));
  assert.deepEqual(other, result);
  const report = buildReport(result, bars, rules.side);
  assert.equal(report.count, (p.end - p.start) / 3600);
  assert.equal(report.total, result.trades.length);
  assert.equal(
    report.low,
    result.curve.reduce((a, b) => Math.min(a, b)),
  );
  assert.equal(
    report.high,
    result.curve.reduce((a, b) => Math.max(a, b)),
  );
  assert.ok(report.candles.every((b) => b.time >= p.start && b.time < p.end));
  assert.ok(report.trades.every((t) => t.from >= p.start && t.exitBar < p.end && t.to <= p.end));
  assert.ok(
    Math.abs(report.cash - input.balance - result.trades.reduce((n, t) => n + t.profit, 0)) < 1e-6,
  );
});
test("large test reports bound the plotted data without losing totals or extremes", () => {
  const trades = Array.from({ length: 1800 }, (_, from) => ({ from, profit: from % 3 ? 1 : -1 }));
  const curve = [1, 45, ...Array.from({ length: 100000 }, () => 10), 0.5, 2];
  const result = buildReport(
    { cash: 2, count: 100002, curve, fees: 0, drawdown: 0, trades },
    Array.from({ length: 100002 }, (_, time) => ({ time })),
    "Short",
  );
  assert.equal(result.total, 1800);
  assert.equal(result.wins, 1200);
  assert.equal(result.trades.length, 1200);
  assert.equal(result.candles.length, 1200);
  assert.equal(result.trades[0].from, 1799);
  assert.equal(result.high, 45);
  assert.equal(result.low, 0.5);
  assert.equal(result.curve.at(-1), 2);
  assert.ok(result.curve.length < 750);
});
