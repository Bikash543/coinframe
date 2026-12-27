import assert from "node:assert/strict";
import { test } from "node:test";
import { pressureRows } from "../src/features/pressure.ts";

const now = 1_800_000_000_000;
const core = new Set(["BTC", "ETH"]);
const scan = (rows) => pressureRows(rows, "", core, 70, now);
const market = (symbol) =>
  Array.from({ length: 100 }, (_, i) => ({
    symbol,
    id: String(i),
    price: 1,
    qty: 1,
    time: now - i,
    side: i < 20 ? "buy" : "sell",
  }));

test("a full market skips older fills and leaves room for a quieter market with the same IDs", () => {
  const btc = market("BTC");
  const eth = market("ETH").map((t) => ({ ...t, time: t.time - 90_000 }));
  let reads = 0;
  const burst = Array.from({ length: 4000 }, (_, i) => ({
    ...btc[0],
    time: now - 100 - i,
    get id() {
      reads++;
      return String(i + 100);
    },
  }));
  const rows = scan([...btc, ...burst, ...eth]);
  assert.deepEqual(
    rows.map((r) => r.symbol),
    ["BTC", "ETH"],
  );
  assert.equal(reads, 0);
  assert.deepEqual(scan([...btc, ...eth.slice(1), { ...eth[0], time: now - 90_001 }]), scan(btc));
});

test("overlapping batches keep the newest valid copy after the sample fills and preserve time ties", () => {
  const btc = market("BTC");
  const old = { ...btc[0], time: now - 500, side: "sell" };
  const tied = { ...btc[0], time: now - 19, side: "sell" };
  const latest = { ...btc[0], time: now - 19, qty: 3 };
  const expected = scan([...btc.slice(1, 20), latest, ...btc.slice(20)]);
  const rows = Object.freeze([
    old,
    ...btc.slice(1).reverse(),
    latest,
    tied,
    { ...latest, price: 0, time: now },
  ]);
  assert.deepEqual(scan(rows), expected);
  assert.equal(expected[0].buyCount, 20);
  assert.equal(expected[0].total, 22);
});

test("malformed and duplicate fills cannot complete a sample or create a false flag", () => {
  const btc = market("BTC");
  const partial = btc.slice(1);
  for (const bad of [
    { id: " " },
    { id: " 1 " },
    { id: 1 },
    { id: {} },
    { price: "1" },
    { qty: true },
    { price: 1e-250, qty: 1e-250 },
    { time: now - 0.5 },
    { time: now + 5001 },
    { time: now - 900_001 },
  ]) {
    assert.deepEqual(scan([null, ...partial, { ...btc[0], ...bad }]), []);
  }
  const overflow = btc.map((t, i) => (i >= 20 ? { ...t, price: Number.MAX_VALUE } : t));
  assert.deepEqual(scan(overflow), []);
});

test("backfills arriving oldest first still supply just the latest 100 distinct trades", () => {
  const btc = market("BTC");
  const older = btc.map((t) => ({ ...t, time: t.time - 100, id: "old-" + t.id, qty: 75 }));
  assert.deepEqual(scan([...older, ...btc.toReversed()]), scan(btc));
});
