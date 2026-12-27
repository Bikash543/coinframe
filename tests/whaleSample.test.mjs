import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeWhales, whaleFlow, whaleSample } from "../src/features/sentiment.ts";

const now = 1_800_000_000_000;
const core = new Set(["BTC", "ETH", "SOL"]);
const fill = (symbol, id, time = now) => ({ symbol, id, time, price: 5000, qty: 2, side: "buy" });
const sample = (rows) => whaleSample(rows, 10_000, now, core);

test("overlapping batches keep the newest qualifying fill per pair and preserve ties", () => {
  const btc = fill("BTC", "42", now - 1);
  const eth = fill("ETH", "42", now - 1);
  const sol = fill("SOL", "42");
  const rows = Object.freeze([
    fill("BTC", 42, now - 3),
    fill("ETH", "42", now + 5001),
    { ...sol, qty: 1 },
    btc,
    eth,
    fill("ETH", " 42 ", now - 2),
    sol,
    { ...btc, side: "sell" },
  ]);
  assert.deepEqual(sample(rows), [sol, btc, eth]);
  assert.deepEqual(sample([sol, btc, eth]), [sol, btc, eth]);
});

test("a busy market contributes its latest 100 distinct fills without crowding out other pairs", () => {
  const busy = Array.from({ length: 103 }, (_, i) => fill("BTC", String(i), now - i));
  const quiet = [fill("ETH", "0", now - 120), fill("SOL", "0", now - 130)];
  const rows = [fill("XRP", "0"), ...busy, ...busy, ...quiet];
  const expected = [...busy.slice(0, 100), ...quiet];
  assert.deepEqual(sample(rows), expected);
  assert.deepEqual(sample(rows.toReversed()), expected);
  const flow = summarizeWhales(sample(rows), now);
  assert.equal(flow.count, 102);
  assert.equal(flow.markets, 3);
  assert.equal(flow.buys, 1_020_000);
  assert.equal(flow.bias, "Bullish");
});

test("only valid millisecond timestamps within the sample window count", () => {
  const bounds = [fill("BTC", "new", now + 5000), fill("SOL", "old", now - 900_000)];
  const badTimes = [now + 5001, now - 900_001, now - 0.5, 0, NaN, Infinity, String(now)];
  assert.deepEqual(
    sample([...bounds, ...badTimes.map((time, i) => fill("ETH", String(i), time))]),
    bounds,
  );
  for (const time of [now + 0.5, 8_640_000_000_000_001, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(whaleSample([fill("BTC", "1", time)], 0, time), []);
  }
  assert.deepEqual(whaleSample([fill("", "1"), fill(" ", "2"), fill(null, "3")], 0, now), []);
});

test("an old single-market sample keeps its volume but loses the directional label", () => {
  const rows = Array.from({ length: 5 }, (_, i) => fill("BTC", String(i), now - 90_000 - i));
  assert.equal(whaleFlow(rows, 10_000, now).bias, "Bullish");
  const older = whaleFlow(rows, 10_000, now + 1);
  assert.equal(older.count, 5);
  assert.equal(older.buys, 50_000);
  assert.equal(older.bias, "Insufficient data");
});
