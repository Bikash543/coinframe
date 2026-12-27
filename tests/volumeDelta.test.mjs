import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareVolumeDelta, tradeAge, volumeDelta } from "../src/features/volumeDelta.ts";

const now = 1_800_000_000_000;
const trade = (id, side, qty, price = 1, symbol = "BTC") => ({
  id: symbol + "-" + id,
  symbol,
  side,
  qty,
  price,
  time: now - 400 + id,
});
const series = (rows, n = 100) => volumeDelta(rows, "BTC", n, now);

test("chronological CVD weights buys and sells by USDT and excludes other coins", () => {
  const data = [
    trade(3, "sell", 5, 9),
    trade(1, "buy", 3, 10),
    trade(2, "buy", 8, 50, "ETH"),
    trade(2, "sell", 1, 12),
  ];
  const copy = structuredClone(data);
  const result = series(data);
  assert.deepEqual(
    result.points.map((p) => p.value),
    [30, -12, -45],
  );
  assert.deepEqual(
    result.points.map((p) => p.delta),
    [30, 18, -27],
  );
  assert.equal(result.delta, -27);
  assert.equal(result.buys, 30);
  assert.equal(result.sells, 57);
  assert.equal(result.start, data[1].time);
  assert.equal(result.end, data[0].time);
  assert.deepEqual(data, copy);
});

test("switching sample sizes resets the starting delta on the most recent unique trades", () => {
  const rows = Array.from({ length: 320 }, (_, i) => trade(i, i < 270 ? "sell" : "buy", 1));
  for (const n of [50, 100, 300]) {
    const sample = series([rows.at(-1), ...rows], n);
    assert.equal(sample.points.length, n);
    assert.equal(sample.start, rows.at(-n).time);
    assert.equal(sample.buys, 50);
    assert.equal(sample.sells, n - 50);
    assert.equal(sample.delta, 100 - n);
    assert.equal(sample.points[0].delta, n === 50 ? 1 : -1);
  }
});

test("simultaneous fills follow the venue's numeric order even beyond safe integer precision", () => {
  const data = ["90071992547409932", "90071992547409930", "90071992547409931"].map((id, i) => ({
    ...trade(i, "buy", i + 1),
    id: "BTC-" + id,
    time: now,
  }));
  assert.deepEqual(
    series(data).points.map((p) => p.delta),
    [2, 5, 6],
  );
});

test("stale samples retain the actual timestamps and partial count until a fresh trade arrives", () => {
  const stale = { ...trade(1, "sell", 2), time: now - 90001 };
  const result = series([stale]);
  assert.equal(result.stale, true);
  assert.equal(result.start, result.end);
  assert.equal(result.end, stale.time);
  assert.equal(result.points.length, 1);
  assert.equal(series([{ ...stale, time: now - 90000 }]).stale, false);
  assert.equal(series([stale, trade(2, "buy", 1)]).stale, false);
});

test("a clock tick updates age without rebuilding the chart or treating a replay as a new trade", () => {
  const item = { ...trade(1, "buy", 5), time: now };
  const sample = prepareVolumeDelta([item], "BTC", 100);
  const initial = sample(now);
  assert.equal(sample(now + 90_000).stale, false);
  const older = sample(now + 90_001);
  assert.equal(older.stale, true);
  assert.strictEqual(older.points, initial.points);
  assert.equal(initial.stale, false);
  assert.equal(prepareVolumeDelta([item, item], "BTC", 100)(now + 90_001).stale, true);
  assert.equal(sample(0), null);
});

test("a future duplicate cannot displace a valid trade until it enters the clock tolerance", () => {
  const item = trade(1, "sell", 3);
  const future = { ...item, qty: 5, time: now + 5_001 };
  const sample = prepareVolumeDelta([future, item], "BTC", 50);
  assert.equal(sample(now).delta, -3);
  assert.equal(sample(now + 1).delta, -5);
  assert.equal(sample(now + 1).points.length, 1);
  assert.equal(sample(now).end, item.time);
  assert.equal(prepareVolumeDelta([future], "BTC", 50)(now), null);
});

test("trade age uses the observed timestamp, tolerates clock skew and avoids negative durations", () => {
  const age = (ms) => tradeAge(now - ms, now);
  assert.equal(age(-5000), "just now");
  assert.equal(age(999), "just now");
  assert.equal(age(1000), "1s ago");
  assert.equal(age(59_999), "59s ago");
  assert.equal(age(90_999), "1m 30s ago");
  assert.equal(age(3_660_000), "1h 1m ago");
  assert.equal(age(86_400_000), "1d ago");
});

test("empty, malformed and far-future trades cannot produce a chart", () => {
  const item = trade(1, "buy", 1);
  assert.equal(series([]), null);
  assert.equal(volumeDelta([item], "BTC", 100, 0), null);
  assert.equal(volumeDelta([item], "SOL", 100, now), null);
  const invalid = [
    { price: 0 },
    { qty: -1 },
    { qty: NaN },
    { qty: true },
    { price: "5" },
    { side: "unknown" },
    { price: Infinity },
    { time: 0 },
    { time: now + 5001 },
    { id: "" },
    { id: " " },
    { id: 7 },
  ];
  assert.equal(series(invalid.map((x) => ({ ...item, ...x }))), null);
  assert.equal(series([item, ...invalid.map((x) => ({ ...item, ...x }))]).points.length, 1);
});

test("offsetting decimal trades return to zero without phantom buying pressure", () => {
  const result = series([trade(1, "buy", 0.1), trade(2, "buy", 0.2), trade(3, "sell", 0.3)]);
  assert.equal(result.delta, 0);
  assert.equal(result.points[2].delta, 0);
});
