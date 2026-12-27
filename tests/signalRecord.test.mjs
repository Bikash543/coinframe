import assert from "node:assert/strict";
import { test } from "node:test";
import { readOutcomes, summarizeOutcomes } from "../src/features/signalOutcomes.ts";
import { allSignals, signalRecord, signalRecordCsv } from "../src/features/signalRecordData.ts";

const closedAt = Date.UTC(2026, 2, 1, 23, 45);
const first = {
  symbol: "BTC", minutes: 15, side: "up", closedAt, observedAt: closedAt + 1000,
  version: 2, status: "completed", bps: 15,
};
const samples = readOutcomes(JSON.stringify([
  first,
  { ...first, symbol: "SOL", side: "down", bps: null, status: "pending" },
  { ...first, symbol: "XRP", bps: null, status: "expired", expiryReason: "history-window" },
  { ...first, minutes: 5, bps: 30 },
  { ...first, symbol: "ETH", side: "down", bps: 10 + 1e-10 },
  { symbol: "BTC", minutes: 15, side: "down", closedAt: closedAt + 3 * 900000, bps: -5 },
  { symbol: "LTC", minutes: 15, side: "up", closedAt, bps: null, version: 1 },
]));

test("only completed outcomes count and the default cost agrees with the live tracker", () => {
  const report = signalRecord(samples, 15, 10);
  const { count, hits, netHits, pending, expired } = summarizeOutcomes(samples, 15);
  assert.deepEqual(
    [report.completed, report.hits, report.wins, report.pending, report.expired],
    [count, hits, netHits, pending, expired],
  );
  assert.equal(report.total, 6);
  assert.equal(report.meanNet, -10 / 3);
  assert.equal(report.rows[0].status, "completed");
  assert.equal(report.rows[0].version, 1);
  assert.equal(report.rows.find((r) => r.symbol === "ETH").net, 0);
  assert.deepEqual(report.markets, ["BTC", "ETH", "LTC", "SOL", "XRP"]);
  const free = signalRecord(samples, 15, 0);
  assert.equal(free.wins, 2);
  assert.equal(free.hits, hits);
  assert.equal(signalRecord(samples, 60, 10).meanNet, null);
});

test("filters isolate market, side and record version before computing statistics", () => {
  const old = signalRecord(samples, 15, 10, { ...allSignals, version: "1" });
  assert.deepEqual(old.rows.map((r) => r.status), ["completed", "pending"]);
  assert.equal(old.meanNet, -15);
  const current = signalRecord(samples, 15, 10, { ...allSignals, version: "2" });
  assert.equal(current.completed, 2);
  assert.equal(current.wins, 1);
  assert.equal(current.meanNet, 2.5);
  const one = signalRecord(samples, 15, 20, { market: "BTC", direction: "up", version: "2" });
  assert.equal(one.rows.length, 1);
  assert.equal(one.hits, 1);
  assert.equal(one.wins, 0);
  assert.equal(one.meanNet, -5);
  const pending = signalRecord(samples, 15, 10, { ...allSignals, market: "SOL" });
  assert.equal(pending.pending, 1);
  assert.equal(pending.meanNet, null);
  assert.equal(pending.rows[0].net, null);
  assert.equal(samples[0].bps, 15);
});

test("CSV exports just the filtered observations with delayed UTC windows and numeric returns", () => {
  const report = signalRecord(samples, 15, 20, { ...allSignals, market: "BTC" });
  const lines = signalRecordCsv(report.rows, 20).split("\r\n");
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^"BTC",15,"Bearish","2026-03-02T00:30:00.000Z",,/);
  assert.equal(lines[2], [
    '"BTC"', '15', '"Bullish"', '"2026-03-01T23:45:00.000Z"', '"2026-03-01T23:45:01.000Z"',
    '"2026-03-02T00:00:00.000Z"', '"2026-03-02T00:45:00.000Z"', '"completed"', '15', '20', '-5', '2', '',
  ].join(","));
  const csv = signalRecordCsv(signalRecord(samples, 15, 20).rows, 20);
  assert.match(csv, /"pending",,20,,2,/);
  assert.match(csv, /"expired",,20,,2,"history-window"/);
});

test("hostile text cannot break CSV rows or turn a symbol into a spreadsheet formula", () => {
  const report = signalRecord(samples, 5, 10);
  const unsafe = { ...report.rows[0], symbol: '\t=HYPERLINK("a",\r\n"b")' };
  const lines = signalRecordCsv([unsafe], 10).split("\r\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith('"\' =HYPERLINK(""a"", ""b"")",5,'));
  const invalid = { ...first, closedAt: 8640000000000000 };
  assert.equal(signalRecord([invalid], 15, 10).rows.length, 0);
});
