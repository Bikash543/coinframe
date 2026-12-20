import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { readCandles, aggregateCandles } from "../src/features/archiveCandles.ts";
import { simulate } from "../src/features/backtestEngine.ts";
import { parseStrategy } from "../src/features/strategyText.ts";
import { buildReport, testSnapshot, tradesCsv } from "../src/features/backtestReport.ts";
import { day, dayTime, rangeFor, validateRequest } from "../src/features/testWindow.ts";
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

test("profit factors and average returns include trades beyond the display limit", () => {
  const trades = [
    { profit: -12 },
    { profit: 0 },
    ...Array.from({ length: 1200 }, () => ({ profit: 1 })),
  ];
  const run = (fills) =>
    buildReport(
      { cash: 11188, curve: [10000, 11188], fees: 0, drawdown: 0, count: 2500, trades: fills },
      [],
      "Long",
    );
  const report = run(trades);
  assert.equal(report.avgLoss, -12);
  assert.equal(report.avgWin, 1);
  assert.equal(report.avgNet, 1188 / 1202);
  assert.equal(report.profitFactor, 100);
  assert.equal(run([]).avgNet, null);
  assert.equal(run([{ profit: 3 }]).profitFactor, null);
  const snapshot = testSnapshot(
    { text: "Buy when close > 1", balance: 10000, fee: 0.1, start: "2026-01-01", owner: "private" },
    report,
  );
  assert.equal(snapshot.results.net, 1188);
  assert.equal(snapshot.results.trades, 1202);
  assert.equal(snapshot.settings.start, "2026-01-01");
  assert.equal(snapshot.settings.fee, 0.1);
  assert.equal(snapshot.settings.owner, undefined);
});

test("a cost-adjusted benchmark starts after warmup and closes exactly once", () => {
  const first = dayTime("2026-01-31");
  const bars = [10, 100, 120].map((price, i) => ({
    time: first + (i - 1) * day,
    open: price,
    close: price,
  }));
  const raw = {
    cash: 1000,
    curve: [1000, 1000, 1000],
    count: 2,
    fees: 0,
    slippageCost: 0,
    drawdown: 0,
    trades: [],
  };
  const report = buildReport(raw, bars, "Short", { fee: 1, slippageBps: 50 });
  const units = 1000 / (100 * 1.005 * 1.01);
  assert.deepEqual(report.indices, [0, 1, 2]);
  assert.equal(report.hold[0], 1000);
  assert.ok(Math.abs(report.hold[1] - units * 100) < 1e-9);
  assert.ok(Math.abs(report.hold[2] - units * 120 * 0.995 * 0.99) < 1e-9);
  assert.deepEqual(report.underwater, [0, 0, 0]);
  assert.equal(report.best, null);
  assert.deepEqual(
    report.months.map((r) => r.month),
    ["2026-01", "2026-02"],
  );
  assert.equal(report.exits.length, 0);
});
test("full exit-candle results include both month boundaries and preserve loss streaks", () => {
  const start = dayTime("2026-01-31") + 21 * 3600;
  const bars = Array.from({ length: 5 }, (_, i) => ({ time: start + i * 3600, open: 100, close: 100 }));
  const trades = [-2, -3, -5, 15, -1].map((profit, i) => ({
    from: bars[i].time,
    to: bars[i].time + 3600,
    exitBar: bars[i].time,
    entry: 100,
    exit: 101,
    profit,
    fees: 0.25,
    reason: profit < 0 ? "Stop loss" : "Take profit",
  }));
  const report = buildReport(
    {
      cash: 104,
      curve: [100, 98, 95, 90, 105, 104],
      fees: 1.25,
      slippageCost: 0.25,
      count: 5,
      drawdown: 0.1,
      trades,
    },
    bars,
    "Long",
  );
  assert.equal(report.worst, -5);
  assert.equal(report.best, 15);
  assert.equal(report.maxLossStreak, 3);
  assert.equal(Math.min(...report.underwater), -10);
  assert.deepEqual(report.months, [
    { month: "2026-01", net: -10, fees: 0.75, trades: 3, wins: 0 },
    { month: "2026-02", net: 14, fees: 0.5, trades: 2, wins: 1 },
  ]);
  assert.equal(report.exits[0].net, -11);
  assert.equal(report.exits[0].reason, "Stop loss");
  const snap = testSnapshot({ balance: 100, slippageBps: 25 }, report);
  assert.equal(snap.results.slippageCost, 0.25);
  assert.equal(snap.results.net, 4);
  assert.equal(snap.settings.slippageBps, 25);
  assert.equal(snap.results.buyAndHoldFinal, 100);
  const csv = tradesCsv(
    report.trades.filter((t) => t.profit > 0),
    "Long",
  );
  assert.equal(csv.split("\r\n").length, 2);
  assert.match(
    csv,
    /2026-02-01T00:00:00.000Z,2026-02-01T01:00:00.000Z,Long,100,101,Take profit,0.25,15$/,
  );
});
test("compressed chart keeps true timestamps and extremes across series and includes unlisted trades", () => {
  const first = dayTime("2026-09-01");
  const bars = Array.from({ length: 10000 }, (_, i) => ({
    time: first + i * 300,
    open: 20,
    close: i === 170 ? 800 : 20,
  }));
  const curve = Array.from({ length: 10001 }, () => 1000);
  curve[4000] = 1100;
  curve[4001] = 550;
  curve[9999] = 1500;
  const trades = bars
    .slice(0, 1300)
    .map(({ time }, i) => ({
      from: time,
      exitBar: time,
      profit: i % 2 ? 1 : -1,
      reason: "Exit rule",
      fees: 0.5,
    }));
  const r = buildReport(
    { count: 10000, cash: 1000, fees: 650, curve, trades, drawdown: 0.5, slippageCost: 0 },
    bars,
    "Long",
  );
  assert.ok(r.indices.length <= 722);
  assert.equal(r.trades.length, 1200);
  assert.equal(r.months[0].trades, 1300);
  assert.equal(r.exits[0].fees, 650);
  assert.deepEqual(
    r.indices,
    [...new Set(r.indices)].sort((a, b) => a - b),
  );
  assert.equal(r.indices[r.hold.indexOf(Math.max(...r.hold))], 171);
  assert.equal(r.indices[r.underwater.indexOf(-50)], 4001);
  assert.equal(r.indices[r.curve.indexOf(1500)], 9999);
  assert.equal(r.indices.at(-1), 10000);
});
