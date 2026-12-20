import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAccount,
  openPosition,
  processQuote,
  closePosition,
  blank,
  placeOrder,
  updateExits,
} from "../src/features/engine.ts";
import {
  reviewOf,
  annotate,
  parseTags,
  noFilters,
  filteredTrades,
  performanceOf,
  tradeMetrics,
  journalCsv,
} from "../src/features/journal.ts";
const now = 1_800_000_000_000;
const quote = { symbol: "BTC", price: 100, asOf: now };
const open = openPosition(blank, quote, now, 100, 2, "Long");
const account = closePosition(open, open.positions[0].id, { ...quote, price: 104 }, now + 1000);
const trade = account.history[0];

test("journal summarizes realized profit in chronological order from zero, counting flat exits", () => {
  const rows = [
    { ...trade, closed: 4, profit: 0 },
    { ...trade, closed: 3, profit: -6 },
    { ...trade, closed: 1, profit: -2 },
    { ...trade, closed: 2, profit: 8 },
  ];
  const summary = performanceOf(rows);
  assert.deepEqual(
    summary.curve.map((p) => p.value),
    [-2, 6, 0, 0],
  );
  assert.deepEqual(
    [summary.net, summary.wins, summary.losses, summary.flat, summary.winRate, summary.drawdown],
    [0, 1, 2, 1, 0.25, 6],
  );
  assert.equal(rows[0].closed, 4);
  assert.equal(performanceOf([]).winRate, null);
  assert.equal(performanceOf([{ ...trade, profit: -5 }]).drawdown, 5);
});
test("journal aggregates simultaneous exits before computing drawdown", () => {
  const result = performanceOf([trade, { ...trade, profit: -7 }]);
  assert.equal(result.drawdown, 0);
  assert.equal(result.curve.length, 1);
  assert.equal(result.net, 1);
});
test("annotations persist with the owner's fill across orders and reloads without affecting balances", () => {
  const review = { note: "Clean break", tags: ["momentum", "plan"] };
  const saved = annotate(account, trade, review);
  assert.equal(saved.balance, account.balance);
  assert.deepEqual(reviewOf(trade), { note: "", tags: [] });
  const next = openPosition(saved, quote, now + 2000, 100, 5, "Short");
  const reload = parseAccount(JSON.stringify(processQuote(next, { ...quote, price: 130 }, now + 3000)));
  assert.deepEqual(reviewOf(reload.history[1]), review);
  assert.deepEqual(reviewOf(reload.history[0]), { note: "", tags: [] });
  assert.equal(annotate(reload, trade, review), null);
  assert.equal(annotate(blank, trade, review), null);
  assert.deepEqual(annotate(saved, saved.history[0], { note: " ", tags: [] }), account);
  assert.equal(annotate(saved, saved.history[0], { note: "x".repeat(1201), tags: [] }), null);
  assert.deepEqual(reviewOf({ ...trade, review: { note: 353, tags: ["ok", null, {}] } }), {
    note: "",
    tags: ["ok"],
  });
});
test("filters scope results and exports to matching reviews", () => {
  const saved = annotate(account, trade, { note: "", tags: parseTags("  EMA, pullback , ema, ") });
  const rows = [...saved.history, { ...trade, id: "other", side: "Short", profit: -2 }];
  assert.deepEqual(reviewOf(rows[0]).tags, ["ema", "pullback"]);
  const filtered = filteredTrades(rows, { market: "BTC", outcome: "Win", side: "Long", tag: "ema" });
  assert.deepEqual(filtered, saved.history);
  assert.equal(filteredTrades(rows, { ...noFilters, tag: "ema", outcome: "Loss" }).length, 0);
  assert.equal(filteredTrades(rows, { ...noFilters, market: "ETH" }).length, 0);
  assert.equal(filteredTrades(rows, noFilters).length, 2);
  assert(!journalCsv(filtered).includes("other"));
});
test("CSV quotes text and guards formula prefixes while preserving numeric losses", () => {
  const row = {
    ...trade,
    symbol: "+123",
    profit: -1.23,
    review: { note: '\t=SUM(1,2)\n"test"', tags: ["@input"] },
  };
  const csv = journalCsv([row]);
  assert(csv.includes(",-1.23,"));
  assert(csv.includes('"\'@input"'));
  assert(csv.includes('"\' =SUM(1,2) ""test"""'));
  assert(csv.includes('"\'+123"'));
  assert.equal(csv.trim().split(/\r?\n/).length, 2);
});
test("retiring an older trade at the 100-close limit also removes its review", () => {
  const reviewed = annotate(account, trade, { note: "Oldest note", tags: ["old"] });
  const history = Array.from({ length: 99 }, (_, i) => ({
    ...trade,
    id: "entry" + i,
    closed: now + 2000 + i,
  }));
  const full = { ...reviewed, history: [...history, ...reviewed.history] };
  const current = { ...quote, asOf: now + 5000 };
  const next = openPosition(full, current, now + 5000, 100, 2, "Long");
  const closed = closePosition(next, next.positions[0].id, current, now + 5000);
  assert.equal(closed.history.length, 100);
  assert(!journalCsv(closed.history).includes("Oldest note"));
  assert.equal(annotate(closed, trade, { note: "Changed", tags: [] }), null);
});

test("net ROI and realized R include leverage and costs once, anchored to pre-edit exits", () => {
  for (const side of ["Long", "Short"]) {
    const d = side === "Long" ? 1 : -1;
    const order = {
      side,
      margin: 200,
      leverage: 5,
      stopLoss: 100 - 5 * d,
      takeProfit: 100 + 10 * d,
      feePct: 0.02,
      exitFeePct: 0.05,
    };
    const opened = placeOrder(blank, quote, now, order);
    const p = opened.positions[0];
    const edited = updateExits(opened, p.id, quote, now, { stopLoss: 100 - d, takeProfit: 100 + 4 * d });
    const fundingPaid = d * 0.25;
    const finished = processQuote(
      { ...edited, positions: [{ ...edited.positions[0], fundingPaid }] },
      { ...quote, price: 100 + 6 * d },
      now + 1000,
    );
    const saved = annotate(finished, finished.history[0], { note: "Revised", tags: ["test"] });
    const [closed] = parseAccount(JSON.stringify(saved)).history;
    const metrics = tradeMetrics(closed);
    const risk = 50 + 0.2 + 0.5 * (1 - d * 0.05);
    const reward = 100 - 0.2 - 0.5 * (1 + d * 0.1);
    const fees = 0.2 + 0.5 * (1 + d * 0.06);
    const net = 60 - fees - fundingPaid;
    assert.ok(Math.abs(metrics.risk - risk) < 1e-10);
    assert.ok(Math.abs(metrics.reward - reward) < 1e-10);
    assert.ok(Math.abs(metrics.fees - fees) < 1e-10);
    assert.ok(Math.abs(metrics.roiPct - net / 2) < 1e-10);
    assert.ok(Math.abs(metrics.plannedRR - reward / risk) < 1e-10);
    assert.ok(Math.abs(metrics.realizedR - net / risk) < 1e-10);
    assert.equal(metrics.durationMs, 1000);
    assert.equal(reviewOf(closed).note, "Revised");
    assert.equal(closed.entryPlan.stopLoss, order.stopLoss);
    const csv = journalCsv([closed]);
    for (const header of [
      "Net ROI on margin (%)",
      "Fees paid (USDT)",
      "Planned reward / risk",
      "Realized R",
    ])
      assert(csv.includes(header));
    assert(csv.includes(String(metrics.realizedR)));
  }
});

test("legacy and stopless trades show only known costs and risks, with weighted ROI over all margins", () => {
  const legacy = { ...trade, margin: 300, profit: -4, stopLoss: 90, takeProfit: 120 };
  delete legacy.entryPlan;
  delete legacy.entryFee;
  delete legacy.exitFee;
  delete legacy.feePct;
  delete legacy.exitFeePct;
  assert.equal(tradeMetrics(legacy).fees, null);
  assert.equal(tradeMetrics(legacy).plannedRR, null);
  assert.equal(tradeMetrics(legacy).realizedR, null);
  assert.equal(tradeMetrics(trade).fees, 0);
  assert.equal(tradeMetrics(trade).realizedR, null);
  const summary = performanceOf([trade, legacy]);
  assert.equal(summary.roiPct, 1);
  assert.equal(summary.fees, 0);
  assert.equal(summary.feeCount, 1);
  assert.equal(summary.avgRealizedR, null);
  assert.equal(summary.avgPlannedRR, null);
  assert.equal(summary.funding, null);
  assert.equal(performanceOf([legacy]).fees, null);
  assert.equal(performanceOf([]).roiPct, null);
  assert(journalCsv([legacy]).trim().endsWith(',"","","",""'));
});

test("risk depends on actual improved limit fill and a valid adverse stop", () => {
  const pending = placeOrder(blank, quote, now, {
    side: "Long",
    margin: 100,
    leverage: 2,
    limit: 98,
    stopLoss: 94,
    takeProfit: 101,
  });
  const gap = processQuote(pending, { ...quote, price: 93 }, now);
  assert.equal(tradeMetrics(gap.history[0]).realizedR, null);
  const filled = processQuote(pending, { ...quote, price: 95 }, now);
  const done = processQuote(filled, { ...quote, price: 101 }, now);
  assert.ok(Math.abs(tradeMetrics(done.history[0]).plannedRR - 6) < 1e-10);
  const tiny = placeOrder(blank, quote, now, {
    side: "Long",
    margin: 100,
    leverage: 2,
    stopLoss: 95,
    takeProfit: 100.01,
    feePct: 0.05,
  });
  const row = processQuote(tiny, { ...quote, price: 100.01 }, now).history[0];
  assert.equal(tradeMetrics(row).plannedRR, null);
  assert.ok(tradeMetrics(row).realizedR < 0);
});

test("review and exit filters narrow summaries, including tags without notes and legacy exits", () => {
  const rows = [
    { ...trade, id: "a", reason: undefined, liquidated: true, review: { tags: ["gap"] }, profit: -6 },
    { ...trade, id: "b", reason: "Manual", review: { tags: [], note: "Notes" }, profit: 9 },
    { ...trade, id: "c", reason: undefined, liquidated: false, profit: 3 },
  ];
  assert.deepEqual(filteredTrades(rows, { ...noFilters, exit: "Manual", review: "Needs review" }), [
    rows[2],
  ]);
  assert.deepEqual(filteredTrades(rows, { ...noFilters, exit: "Liquidation" }), [rows[0]]);
  const reviewed = filteredTrades(rows, { ...noFilters, review: "Reviewed" });
  assert.equal(performanceOf(reviewed).profitFactor, 1.5);
  assert.equal(performanceOf(rows).profitFactor, 2);
  assert.equal(performanceOf([rows[0]]).profitFactor, 0);
  assert.equal(performanceOf([rows[1]]).profitFactor, null);
});
