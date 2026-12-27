import assert from "node:assert/strict";
import { test } from "node:test";
import { journalSummary, filteredTrades, noFilters } from "../src/features/journal.ts";

function trade(id, profit, extra = {}) {
  return {
    id: String(id),
    symbol: "BTC",
    side: "Long",
    margin: 100,
    leverage: 2,
    closed: id + 1,
    profit,
    liquidated: false,
    ...extra,
  };
}
const finding = (report, key) => report.findings.find((f) => f.key === key);

test("an empty, flat or winning journal does not invent problems", () => {
  const empty = journalSummary([]);
  assert.equal(empty.avgWin, null);
  assert.equal(empty.avgLoss, null);
  assert.equal(empty.performance.winRate, null);
  assert.deepEqual(empty.findings, []);
  const small = journalSummary([trade(1, 2), trade(2, 0)]);
  assert.equal(small.avgWin, 2);
  assert.equal(small.avgLoss, null);
  assert.deepEqual(small.findings, []);
});

test("review uses all stored closes when the table shows only winners", () => {
  const rows = [trade(1, 2), trade(2, -8), trade(3, 1), trade(4, -2), trade(5, 0)];
  const filtered = filteredTrades(rows, { ...noFilters, outcome: "Win" });
  assert.equal(filtered.length, 2);
  const report = journalSummary(Object.freeze(rows));
  assert.equal(report.performance.net, -7);
  assert.equal(report.performance.winRate, 0.4);
  assert.equal(report.avgWin, 1.5);
  assert.equal(report.avgLoss, 5);
  assert.deepEqual(finding(report, "payoff").trades, [rows[1], rows[3]]);
  assert.equal(finding(report, "group"), undefined);
});

test("missing legacy plans are unknown and stop edits do not rewrite the entry", () => {
  const rows = [
    trade(1, -5),
    trade(2, -1, { entryPlan: {}, stopLoss: 105 }),
    trade(3, -11, { entryPlan: { stopLoss: 95, risk: 10 } }),
    trade(4, -11.01, { entryPlan: { stopLoss: 95, risk: 10 } }),
    trade(5, -100, { entryPlan: { stopLoss: 95 }, liquidated: true }),
  ];
  const report = journalSummary(rows);
  assert.deepEqual(finding(report, "missing-stop").trades, [rows[1]]);
  assert.deepEqual(finding(report, "over-risk").trades, [rows[3]]);
  assert.deepEqual(finding(report, "liquidation").trades, [rows[4]]);
});

test("fees and recorded funding are already included, only known fees can explain a flip", () => {
  const fees = { entryFee: 0.1, exitFee: 0.1, fundingPaid: 0.05 };
  const rows = [
    trade(1, -0.1, fees),
    trade(2, -0.2, fees),
    trade(3, -0.1, { entryFee: 1 }),
    trade(4, 0, fees),
    trade(5, -100, { ...fees, entryFee: 101, liquidated: true }),
  ];
  const report = journalSummary(rows);
  assert.equal(report.performance.net, -100.4);
  assert.deepEqual(finding(report, "fees").trades, [rows[0], rows[3]]);
});

test("repeated losses can be traced to one tagged setup, including its wins", () => {
  const review = { tags: ["retest", "retest"] };
  const rows = [
    trade(1, -3, { review }),
    trade(2, -6, { review }),
    trade(3, 1, { review }),
    trade(4, 8, { symbol: "ETH", side: "Short" }),
    trade(5, 4),
  ];
  const report = journalSummary(rows);
  assert.equal(report.performance.net, 4);
  const group = finding(report, "group");
  assert.equal(group.title, "Review #retest");
  assert.deepEqual(group.trades, rows.slice(0, 3));
  assert.equal(finding(journalSummary(rows.slice(0, 2)), "group"), undefined);
});

test("a single unexplained loss invites review without claiming a repeated pattern", () => {
  const row = trade(1, -20);
  const report = journalSummary([row]);
  assert.deepEqual(finding(report, "unreviewed").trades, [row]);
  assert.equal(finding(report, "payoff"), undefined);
  assert.deepEqual(journalSummary([{ ...row, review: { note: "test" } }]).findings, []);
});
