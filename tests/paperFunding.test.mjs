import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFunding, flagUnverifiedCloses, knownFunding } from "../src/features/paperFunding.ts";
import { parseAccount, mark, processQuote, liquidation } from "../src/features/engine.ts";
const time = 1800000000000;
const position = {
  symbol: "BTC",
  id: "A",
  side: "Long",
  margin: 100,
  entry: 100,
  opened: time - 5000,
  leverage: 5,
  feePct: 0.02,
  entryFee: 0.1,
  exitFeePct: 0.05,
  fundingEnabled: true,
  fundingPaid: 0,
};
const wallet = { balance: 10000, history: [], positions: [position], pending: [] };
const feed = (history) =>
  new Map([["BTC", { symbol: "BTC", asOf: time, rate: -0.03, nextFundingTime: time + 60000, history }]]);
const row = { time: time - 1000, rate: 0.001, markPrice: 105 };
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + " vs " + y);
test("positive funding uses published mark, charges longs and credits shorts once per position", () => {
  const account = {
    ...wallet,
    positions: [
      position,
      { ...position, id: "B", side: "Short" },
      { ...position, id: "C", opened: row.time },
      { ...position, id: "D", symbol: "ETH" },
    ],
  };
  const tape = feed([row]);
  const next = applyFunding(account, tape, time);
  close(next.positions[0].fundingPaid, 0.525);
  close(next.positions[1].fundingPaid, -0.525);
  assert.equal(next.positions[2], account.positions[2]);
  assert.equal(next.positions[3], account.positions[3]);
  assert.equal(next.balance, account.balance);
  assert.equal(applyFunding(next, tape, time), next);
  const loaded = parseAccount(JSON.stringify(next));
  assert.ok(loaded);
  assert.equal(applyFunding(loaded, tape, time), loaded);
  close(mark(loaded.positions[0], { symbol: "BTC", price: 100, asOf: time }, time).profit, -0.875);
});
test("historical catch-up ignores pre-entry rows and applies credits using each event's mark", () => {
  const data = feed([
    { ...row, time: time - 6000 },
    row,
    { ...row, rate: -0.002, markPrice: 100, time },
  ]);
  const next = applyFunding(wallet, data, time);
  close(next.positions[0].fundingPaid, -0.475);
  assert.equal(next.positions[0].fundingThrough, time);
});
test("untrusted or stale funding cannot debit a trade and missing coverage is flagged at exit", () => {
  const data = feed([row]);
  assert.equal(knownFunding(data, "BTC", time + 60000), null);
  assert.equal(applyFunding(wallet, data, time + 60000), wallet);
  for (const rows of [
    [row, row],
    [{ ...row, rate: NaN }],
    [{ ...row, time: time + 1 }],
    [{ ...row, markPrice: 0 }],
  ]) {
    assert.equal(applyFunding(wallet, feed(rows), time), wallet);
  }
  const legacy = { ...wallet, positions: [{ ...position, fundingEnabled: undefined }] };
  assert.equal(applyFunding(legacy, data, time), legacy);
  const next = { ...wallet, positions: [], history: [{ ...position, closed: time }] };
  assert.equal(flagUnverifiedCloses(wallet, next, new Map()).history[0].fundingIncomplete, true);
  assert.equal(flagUnverifiedCloses(wallet, next, feed([{ ...row, time: time - 10000 }])), next);
});
test("funding cannot exhaust more than isolated equity or charge again after liquidation", () => {
  const fee = feed([
    { ...row, markPrice: 90, rate: 0.2 },
    { ...row, time, rate: -0.5 },
  ]);
  const next = applyFunding(wallet, fee, time);
  assert.equal(next.positions.length, 0);
  assert.equal(next.history[0].reason, "Liquidation");
  assert.equal(next.history[0].closed, row.time);
  assert.equal(flagUnverifiedCloses(wallet, next, fee), next);
  close(next.history[0].fundingPaid, 100 - 50 - 0.1 - 0.225);
  close(next.balance, 9900);
  assert.equal(applyFunding(next, fee, time), next);
  assert.equal(processQuote(next, { symbol: "BTC", price: 105, asOf: time }, time), next);
  assert.ok(parseAccount(JSON.stringify(next)));
});

test("a settlement beyond liquidation cannot charge a depleted position or revive it with a credit", () => {
  for (const side of ["Long", "Short"]) {
    const p = { ...position, side };
    const account = { ...wallet, positions: [p] };
    for (const rate of [-0.01, 0.01]) {
      const data = feed([{ ...row, markPrice: side === "Long" ? 60 : 140, rate }]);
      const next = applyFunding(account, data, time);
      assert.equal(next.positions.length, 0);
      const trade = next.history[0];
      assert.equal(trade.fundingPaid, 0);
      assert.equal(trade.profit, -p.margin);
      close(trade.exit, liquidation(p, p.entry));
      close(trade.exitFee, 5 * trade.exit * 0.0005);
      assert.ok(parseAccount(JSON.stringify(next)));
    }
  }
});
