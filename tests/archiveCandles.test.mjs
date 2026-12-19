import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { aggregateCandles, readCandles } from "../src/features/archiveCandles.ts";

const header = "time,open,high,low,close,volume";
const start = Date.UTC(2025, 11, 1) / 1000;
const line = (time) => time + ",10,14,9,12,0";
const csv = [header, line(start), line(start + 300)].join("\r\n") + "\r\n";

test("archives require exactly six fields, valid OHLCV and consecutive UTC seconds", () => {
  const bars = readCandles(csv);
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[0], { time: start, open: 10, high: 14, low: 9, close: 12, volume: 0 });
  for (const bad of [
    "",
    header + "\n",
    csv.replace("high,low", "low,high"),
    csv.replace(",14", ",14,11"),
    csv.replace(",14", ","),
    csv.replace(",14", ",11"),
    csv.replace(",9", ",0"),
    csv.replace(",9", ",11"),
    csv.replace(",12,0", ",12,-1"),
    csv.replace(",12,0", ",12,1e999"),
    csv.replace(",10", ",0xA"),
    csv.replace("\r\n", "\r\n\r\n"),
    ...[start + 1, start + 600, start, start - 300, start * 1000].map((t) => header + "\n" + line(start) + "\n" + line(t)),
    header + "\n" + line(start * 1000),
  ]) assert.throws(() => readCandles(bad));
});

test("aggregate only complete UTC buckets without mutating source data", () => {
  const bars = readCandles([
    header,
    line(start - 300),
    start + ",10,11,8,9,1",
    start + 300 + ",9,15,6,10,3",
    start + 600 + ",10,13,8,12,5",
    line(start + 900),
  ].join("\n"));
  const copy = structuredClone(bars);
  assert.deepEqual(aggregateCandles(bars, 15), [
    { time: start, open: 10, high: 15, low: 6, close: 12, volume: 9 },
  ]);
  assert.deepEqual(aggregateCandles(bars, 5), copy);
  assert.deepEqual(aggregateCandles(bars, 60), []);
  assert.deepEqual(aggregateCandles([], 5), []);
  assert.deepEqual(bars, copy);
  assert.throws(() => aggregateCandles(bars, 10), /interval/);
  for (const minutes of [5, 15, 60, 240, 1440]) {
    assert.throws(() => aggregateCandles([bars[0], bars[2]], minutes), /consecutive/);
  }
});

for (const pair of ["BTCUSDT", "ETHUSDT", "SOLUSDT"]) {
  test(pair + " private archive covers complete UTC days at every chart interval", async () => {
    const file = new URL("../history/" + pair + "-5m.csv.gz", import.meta.url);
    const bars = readCandles(gunzipSync(await readFile(file)).toString("utf8"));
    assert.equal(bars[0].time % 86400, 0);
    assert.equal((bars.at(-1).time + 300) % 86400, 0);
    for (const minutes of [5, 15, 60, 240, 1440]) {
      const result = aggregateCandles(bars, minutes);
      assert.equal(result.length, bars.length / (minutes / 5));
      assert.equal(result[0].open, bars[0].open);
      assert.equal(result.at(-1).close, bars.at(-1).close);
      assert.equal(result.at(-1).time + minutes * 60, bars.at(-1).time + 300);
    }
  });
}
