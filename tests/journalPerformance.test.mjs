import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dateRangeError,
  filteredTrades,
  journalCsv,
  journalSummary,
  noFilters,
  performanceOf,
  tradeMetrics,
} from "../src/features/journal.ts";

const day = Date.UTC(2024, 1, 29);
const tomorrow = Date.UTC(2024, 2, 1);

const trade = (id, closed, profit, extra = {}) => ({
  id,
  symbol: "BTC",
  side: "Long",
  entry: 100,
  exit: 102,
  opened: day - 3_600_000,
  closed,
  profit,
  margin: 100,
  leverage: 2,
  liquidated: false,
  ...extra,
});

test("UTC close dates include the full selected day, even for positions opened earlier", () => {
  const before = trade("before", day - 1, 5);
  const first = trade("first", day, -1, { review: { tags: ["test"] } });
  const last = trade("last", tomorrow - 1, 4);
  const after = trade("after", tomorrow, 9);
  const rows = Object.freeze([before, first, after, last]);
  const oneDay = { ...noFilters, from: "2024-02-29", to: "2024-02-29" };
  assert.equal(dateRangeError(oneDay.from, oneDay.to), null);
  const matches = filteredTrades(rows, oneDay);
  assert.deepEqual(matches, [last, first]);
  assert.deepEqual(filteredTrades(rows, { from: oneDay.from }), [after, last, first]);
  assert.deepEqual(filteredTrades(rows, { to: oneDay.to }), [last, first, before]);
  assert.deepEqual(filteredTrades(rows, { ...oneDay, tag: "test", outcome: "Loss" }), [first]);
  assert.deepEqual(filteredTrades(rows, noFilters), [after, last, first, before]);
  assert.equal(performanceOf(matches).net, 3);
  assert.equal(performanceOf(matches).drawdown, 1);
  assert.equal(journalSummary(rows).performance.net, 17);
  const csv = journalCsv(matches);
  assert.match(csv, /2024-02-29T23:59:59.999Z/);
  assert.doesNotMatch(csv, /"before"|"after"/);
});

test("invalid and reversed UTC ranges cannot widen an export or roll into another month", () => {
  const rows = [trade("feb", day, 1), trade("mar", tomorrow, 2)];
  for (const [from, to] of [
    ["2024-03-01", "2024-02-29"],
    ["2023-02-29", ""],
    ["", "2024-02-30"],
    ["2024-2-1", ""],
    ["0000-01-01", ""],
    ["", "2024-03-01T12:00:00Z"],
  ]) {
    assert.ok(dateRangeError(from, to));
    assert.deepEqual(filteredTrades(rows, { from, to }), []);
  }
  assert.equal(dateRangeError("", ""), null);
  assert.deepEqual(filteredTrades(rows, { from: "2024-02-29", to: "2024-03-01" }), rows.toReversed());
});

test("simultaneous offsetting fills preserve small net amounts and signed funding in either order", () => {
  const tiny = 4e-10;
  const rows = [
    trade("a", day, 4_000_000, { fundingPaid: 5_000_000 }),
    trade("b", day, tiny, { fundingPaid: -tiny }),
    trade("c", day, -4_000_000, { margin: 4_000_000, fundingPaid: -5_000_000 }),
  ];
  for (const batch of [rows, rows.toReversed(), [rows[0], rows[2], rows[1]]]) {
    const p = performanceOf(batch);
    assert.equal(p.net, tiny);
    assert.equal(p.funding, -tiny);
    assert.equal(p.roiPct, (tiny / 4_000_200) * 100);
    assert.equal(p.drawdown, 0);
    assert.deepEqual(p.curve, [{ closed: day, value: tiny }]);
  }
});

test("drawdown starts at zero, resets on recovery and preserves small losses after a large peak", () => {
  const rows = [trade("gain", day, 10_000_000), trade("loss", day + 1, -2e-10)];
  assert.equal(performanceOf(rows).drawdown, 2e-10);
  const series = [-2, 2, 2, -1.5, -2, 4, -3].map((n, i) => trade(String(i), day + i, n));
  assert.equal(performanceOf(series.toReversed()).drawdown, 3.5);
  const flat = [trade("a", day, 0.3), trade("b", day, -0.1), trade("c", day, -0.2)];
  const p = performanceOf(flat);
  assert.equal(p.net, 0);
  assert.equal(p.drawdown, 0);
  assert.equal(p.roiPct, 0);
  assert.equal(
    journalSummary([...flat, trade("d", day, 3, { symbol: "ETH" })]).findings.some(
      (finding) => finding.key === "group",
    ),
    false,
  );
});

test("fees and plan coverage are independent, net returns use margin only once", () => {
  const rows = [
    trade("full", day, 12, {
      entryFee: 0.1,
      exitFee: 0.15,
      fundingPaid: -0.05,
      entryPlan: { stopLoss: 96, takeProfit: 110, risk: 4, reward: 12 },
    }),
    trade("risk", day + 1, -4, {
      margin: 200,
      leverage: 8,
      entryFee: 0,
      exitFee: 0,
      fundingPaid: 0,
      fundingIncomplete: true,
      entryPlan: { stopLoss: 97, risk: 8 },
    }),
    trade("legacy", day + 2, 0, { margin: 500, exitFee: 2, stopLoss: 90, takeProfit: 120 }),
  ];
  const p = performanceOf(rows);
  assert.equal(p.net, 8);
  assert.equal(p.roiPct, 1);
  assert.deepEqual(
    [p.fees, p.feeCount, p.funding, p.fundingCount, p.incomplete],
    [0.25, 2, -0.05, 2, 1],
  );
  assert.deepEqual([p.avgPlannedRR, p.rrCount, p.avgRealizedR, p.rCount], [3, 1, 1.25, 2]);
  assert.equal(tradeMetrics(rows[1]).roiPct, -2);
  assert.equal(tradeMetrics(rows[2]).realizedR, null);
});

test("unavailable values do not poison recorded metrics, durations or the CSV export", () => {
  const row = trade("bad", day, 1, {
    opened: Number.MAX_SAFE_INTEGER,
    entryFee: 0,
    exitFee: NaN,
    fundingPaid: Infinity,
    entryPlan: { risk: Number.MIN_VALUE, reward: 1 },
  });
  const metrics = tradeMetrics(row);
  assert.equal(metrics.durationMs, null);
  assert.equal(metrics.plannedRR, null);
  assert.equal(metrics.realizedR, null);
  const p = performanceOf([row]);
  assert.deepEqual(
    [p.fees, p.funding, p.feeCount, p.fundingCount, p.rCount, p.rrCount],
    [null, null, 0, 0, 0, 0],
  );
  assert.doesNotMatch(journalCsv([row]), /NaN|Infinity|Recorded"/);
  assert.equal(tradeMetrics({ ...row, opened: day }).durationMs, 0);
  assert.equal(tradeMetrics({ ...row, opened: day + 1 }).durationMs, null);
});

test("the fee finding only compares uncapped trades with both fee amounts recorded", () => {
  const fees = { entryFee: 0.1, exitFee: 0.2 };
  const rows = [
    trade("fee", day, -0.2, fees),
    trade("flat-before-fees", day + 1, -0.3, fees),
    trade("liquidated", day + 2, -100, { ...fees, liquidated: true }),
    trade("unknown", day + 3, -0.1, { entryFee: 0.2 }),
  ];
  const report = journalSummary(rows);
  assert.equal(report.performance.feeCount, 3);
  const finding = report.findings.find((f) => f.key === "fees");
  assert.deepEqual(finding.trades, [rows[0]]);
  assert.match(finding.evidence, /1 of 2 /);
});
