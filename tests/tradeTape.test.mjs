import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTrades, mergeWhaleTrades, whaleMinimums } from "../src/lib/tradeTape.ts";

const fill = (symbol, id, time) => ({
  symbol,
  id: symbol + "-" + id,
  time,
  price: 5000,
  qty: 2,
  side: "buy",
});

function reference(previous, fresh, count) {
  const ids = new Set();
  const perPair = new Map();
  return fresh
    .concat(previous)
    .sort((a, b) => b.time - a.time)
    .filter(({ id, symbol }) => {
      const used = perPair.get(symbol) ?? 0;
      if (used >= count || ids.has(id)) return false;
      ids.add(id);
      perPair.set(symbol, used + 1);
      return true;
    });
}

test("empty and redundant batches reuse the tape unless the cap shrinks", () => {
  const a = fill("BTC", 1, 9);
  const b = fill("BTC", 2, 8);
  const tape = Object.freeze(mergeTrades([], [a, b], 2));
  assert.equal(mergeTrades(tape, [], 2), tape);
  assert.equal(mergeTrades(tape, [a, { ...b, time: 7 }], 2), tape);
  assert.equal(mergeTrades(tape, [fill("BTC", 3, 5)], 2), tape);
  assert.deepEqual(mergeTrades(tape, [], 1), [a]);
  assert.deepEqual(mergeTrades(tape, [a], 0), []);
});

test("overlap keeps the newest ID and stable fresh-first ties without mutating inputs", () => {
  const a = fill("BTC", 1, 9);
  const b = fill("BTC", 2, 9);
  const c = fill("ETH", 1, 7);
  const edited = { ...a, qty: 5 };
  const newer = { ...c, time: 10 };
  const extra = fill("SOL", 1, 9);
  const history = Object.freeze([c, a, b, a]);
  const batch = Object.freeze([{ ...b, time: 8 }, edited, extra, newer, { ...a, qty: 10 }]);
  const expected = [newer, edited, extra, b];
  assert.deepEqual(mergeTrades(history, batch, 2), expected);
  const tape = mergeTrades([], history, 2);
  assert.deepEqual(mergeTrades(tape, batch, 2), expected);
});

test("deduplication precedes each market's quota and protects quieter pairs", () => {
  const first = fill("BTC", 1, 9);
  const second = fill("BTC", 2, 8);
  const quiet = fill("ETH", 1, 1);
  const previous = mergeTrades([], [quiet, second, fill("BTC", 3, 7)], 2);
  const incoming = [first, { ...first }, fill("BTC", 4, 6)];
  assert.deepEqual(mergeTrades(previous, incoming, 2), [first, second, quiet]);
});

test("successive stream and backfill merges match a full stable sort across changing quotas", () => {
  let seed = 7;
  const draw = (n) => (seed = (seed * 1664525 + 1013904223) >>> 0) % n;
  let tape = [];
  for (let step = 0; step < 100; step++) {
    const batch = Array.from({ length: draw(80) }, () =>
      fill(["BTC", "ETH", "SOL"][draw(3)], draw(30), draw(12)),
    );
    const cap = 1 + draw(20);
    const expected = reference(tape, batch, cap);
    tape = mergeTrades(tape, batch, cap);
    assert.deepEqual(tape, expected);
  }
});

test("an ordered burst keeps 100 rows per pair without re-sorting the published history", () => {
  let reads = 0;
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    ...fill("S" + (i % 20), i, 2000 - i),
    get time() {
      reads++;
      return 2000 - i;
    },
  }));
  const previous = mergeTrades([], rows, 100);
  const burst = Array.from({ length: 30_000 }, (_, i) => fill("S0", 30_000 + i, 40_000 - i));
  reads = 0;
  const next = mergeTrades(previous, burst, 100);
  assert.ok(
    reads <= burst.length,
    "should only compare the leading historical row against each new fill",
  );
  assert.equal(next.length, 2000);
  assert.deepEqual(next.slice(0, 100), burst.slice(0, 100));
  assert.deepEqual(
    next.slice(100),
    rows.filter((trade) => trade.symbol !== "S0"),
  );
});

test("quiet large trades survive a burst of lower-value transactions across all selectable filters", () => {
  const now = 1_900_000_000_000;
  const rows = whaleMinimums.flatMap((value, index) =>
    Array.from({ length: 116 }, (_, j) => ({
      ...fill("BTC", index * 120 + j, now - 120 * index - j),
      price: value / 2,
    })),
  );
  rows.unshift({ ...fill("ETH", 1, now - 119), price: 1e6 });
  rows.push({ ...fill("BTC", 997, now - 900_001), price: 3e6 });
  let tape = [];
  for (let start = 0; start < rows.length; start += 40) {
    tape = mergeWhaleTrades(tape, rows.slice(Math.max(0, start - 5), start + 40), now);
  }
  assert.equal(tape.length, whaleMinimums.length * 100 + 1);
  for (const minimum of whaleMinimums) {
    const eligible = (rs) =>
      rs.filter((row) => row.price * row.qty >= minimum && row.time >= now - 900_000);
    assert.deepEqual(reference([], eligible(tape), 100), reference([], eligible(rows), 100));
  }
  assert.equal(mergeWhaleTrades(tape, [], now), tape);
  assert.deepEqual(mergeWhaleTrades(tape, [], now + 900_001), []);
});
