import { test } from "node:test";
import assert from "node:assert/strict";
import { pressureRows, pressureSummary } from "../src/features/pressure.ts";

const now = 1_800_000_000_000;
const core = new Set(["BTC", "SOL", "ETH"]);
const scan = (trades, threshold = 70, pair = "") => pressureRows(trades, pair, core, threshold, now);

function group(symbol, recentBuys, priorBuys, price = 1) {
  return Array.from({ length: 100 }, (_, i) => ({
    symbol,
    id: symbol + i,
    price,
    qty: 1,
    time: now - i * 1000,
    side: (i < 20 ? i < recentBuys : i - 20 < priorBuys) ? "buy" : "sell",
  }));
}

test("current 20 and previous 80 are weighted by USDT, with distinct trade counts", () => {
  const trades = group("BTC", 1, 40);
  trades[0].qty = 76;
  const [r] = scan(trades);
  assert.equal(r.buy, 80);
  assert.equal(r.buyCount, 1);
  assert.equal(r.total, 95);
  assert.equal(r.diff, 30);
  assert.equal(r.signal, "Buying");
  assert.equal(scan(trades, 90)[0].signal, "Neutral");
  trades[20].price = 121;
  assert.equal(scan(trades)[0].prev, 80);
  assert.equal(scan(trades)[0].signal, "Neutral");
});

test("both minimum share and the 15 point change are inclusive for buys and sells", () => {
  const a = group("BTC", 14, 44);
  const b = group("ETH", 6, 36);
  assert.equal(scan(a)[0].signal, "Buying");
  assert.equal(scan(b)[0].signal, "Selling");
  assert.equal(scan(group("BTC", 14, 45))[0].signal, "Neutral");
  assert.equal(scan(group("ETH", 6, 35))[0].signal, "Neutral");
  assert.equal(scan(group("BTC", 13, 15))[0].signal, "Neutral");
  assert.equal(scan(group("BTC", 13, 15), 60)[0].signal, "Buying");
});

test("only the newest 100 qualifying trades for each selected market contribute", () => {
  const btc = group("BTC", 16, 34);
  const x = group("OTHER", 4, 58);
  const trades = [...btc, ...x, ...group("BTC", 0, 70)];
  assert.deepEqual(scan(trades), scan(btc));
  const rows = scan(trades, 70, "OTHER");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, "OTHER");
  assert.equal(pressureSummary(rows).state, "Selling");
  assert.equal(scan(btc, 70, "OTHER").length, 0);
});

test("missing, stale, future or malformed prints cannot produce a pressure flag", () => {
  const trades = group("BTC", 20, 5);
  assert.equal(pressureSummary(scan(trades.slice(1))).state, "Waiting");
  assert.equal(scan(trades.map((t) => ({ ...t, time: t.time - 90_001 }))).length, 0);
  assert.equal(scan(trades.map((t) => ({ ...t, time: t.time - 90_000 }))).length, 1);
  for (const bad of [
    { time: now - 900_001 },
    { time: now + 5001 },
    { time: NaN },
    { price: 0 },
    { qty: Infinity },
    { side: "unknown" },
  ]) {
    assert.equal(scan([...trades.slice(0, -1), { ...trades.at(-1), ...bad }]).length, 0);
  }
  assert.equal(pressureRows(trades, "", core, 70, 0).length, 0);
});

test("a split sample stays mixed and the highlighted flag favors net USDT over tiny volume", () => {
  const a = group("BTC", 15, 32, 300);
  const b = group("SOL", 0, 80, 0.01);
  const c = group("ETH", 18, 72, 1000);
  const rows = scan([...a, ...b, ...c]);
  assert.deepEqual(
    rows.map((r) => r.symbol),
    ["SOL", "BTC", "ETH"],
  );
  assert.deepEqual(pressureSummary(rows), {
    state: "Mixed",
    buying: 1,
    selling: 1,
    neutral: 1,
    strongest: rows[1],
  });
  const quiet = pressureSummary(scan(c));
  assert.equal(quiet.state, "Neutral");
  assert.equal(quiet.strongest, undefined);
  assert.equal(pressureSummary(scan([...a, ...b, ...group("ETH", 16, 36)])).state, "Buying");
});

test("overlapping snapshots cannot fake a full sample or reorder the latest 20 fills", () => {
  const rows = group("BTC", 14, 44);
  assert.deepEqual(scan([...rows].reverse()), scan(rows));
  assert.equal(scan([...rows.slice(1), ...rows.slice(1)]).length, 0);
});
