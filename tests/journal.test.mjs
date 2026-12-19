import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAccount,
  openPosition,
  processQuote,
  closePosition,
  blank,
} from "../src/features/engine.ts";
import {
  reviewOf,
  annotate,
  parseTags,
  noFilters,
  filteredTrades,
  performanceOf,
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
