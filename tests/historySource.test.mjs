import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import bundles from "../src/lib/archives.json" with { type: "json" };
import index from "../src/lib/historyIndex.json" with { type: "json" };
import assets from "../src/lib/assets.json" with { type: "json" };
import { archiveName, parseMonth, unpackMonth } from "../src/features/binanceArchive.ts";
import { candleCache, historyMonths } from "../src/features/historyStorage.ts";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const utc = (date) => Date.parse(date + "T00:00:00Z") / 1000;

test("bundled and on-demand markets are listed in the spot catalog with complete UTC month ranges", async () => {
  const markets = new Set(assets.filter(({ venue }) => venue === "Binance").map(({ symbol }) => symbol));
  for (const [symbol, range] of [...Object.entries(index), ...Object.entries(bundles)]) {
    assert.ok(markets.has(symbol));
    assert.match(range.start, /^20\d\d-\d\d-01$/);
    assert.equal(new Date((utc(range.end) + 86400) * 1000).getUTCDate(), 1);
    assert.ok(utc(range.end) > utc(range.start));
  }
  for (const [symbol, { sha256 }] of Object.entries(bundles)) {
    const file = new URL("../history/" + symbol + "USDT-5m.csv.gz", import.meta.url);
    assert.equal(hash(await readFile(file)), sha256, symbol);
  }
  assert.ok(Object.keys(index).length > Object.keys(bundles).length);
});

test("downloaded months must match their checksum, exact filename, timestamps and OHLCV", () => {
  const name = archiveName("SOL", "2024-02");
  const filename = Buffer.from(name + ".csv");
  const count = 29 * 288;
  const csv = Array.from({ length: count }, (_, i) =>
    [(utc("2024-02-01") + i * 300) * 1000, 10, 11, 9, 10, 8, 0, 0, 0, 0, 0, 0].join(",")
  ).join("\n");
  const header = Buffer.alloc(30);
  const deflated = deflateRawSync(csv);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(deflated.length, 18);
  header.writeUInt32LE(csv.length, 22);
  header.writeUInt16LE(filename.length, 26);
  const zip = Buffer.concat([header, filename, deflated]);
  const checksum = hash(zip) + "  " + name + ".zip\n";
  const rows = unpackMonth(name, zip, checksum);
  assert.equal(rows.length, count);
  assert.equal(rows.at(-1).time + 300, utc("2024-03-01"));
  assert.throws(() => unpackMonth(name, zip, "0".repeat(64) + "  " + name + ".zip"), /Checksum/);
  assert.throws(() => unpackMonth(name, zip, checksum.replace("SOL", "BTC")), /Checksum/);
  const wrongFilename = Buffer.from(zip);
  wrongFilename[30] = 0;
  assert.throws(() => unpackMonth(name, wrongFilename, hash(wrongFilename) + "  " + name + ".zip"), /ZIP/);
  assert.throws(() => parseMonth("2024-02", csv.split("\n").slice(1).join("\n")), /Incomplete/);
  assert.throws(() => parseMonth("2024-02", csv.replace(",11,", ",4,")), /Invalid candle/);
  assert.throws(() => parseMonth("2024-02", csv.replace("170", "180")), /Invalid candle/);
  assert.throws(() => archiveName("../SOL", "2024-02"), /Invalid/);
  assert.throws(() => archiveName("SOL", "2024-13"), /Invalid/);
});

test("on-demand month selection includes warmup but stops at the exclusive end", () => {
  const range = { start: "2026-01-01", end: "2026-12-31" };
  assert.deepEqual(historyMonths(range, utc("2026-03-15"), utc("2026-04-01"), 5), ["2026-03"]);
  assert.deepEqual(historyMonths(range, utc("2026-02-15"), utc("2026-04-02"), 60),
    ["2026-01", "2026-02", "2026-03", "2026-04"]);
  assert.throws(() => historyMonths(range, utc("2025-12-31"), utc("2026-01-05"), 5));
  assert.throws(() => historyMonths(range, utc("2026-01-01"), utc("2027-01-02"), 5));
  assert.throws(() => historyMonths(range, NaN, utc("2026-03-01"), 5));
});

test("concurrent downloads share work, retry failures and evict the oldest completed entry", async () => {
  const get = candleCache(1, 1, 60000);
  let release;
  const pending = get("a", () => new Promise((resolve) => { release = resolve; }));
  const second = get("a", () => assert.fail("Duplicate request"));
  await assert.rejects(get("b", async () => []), /busy/);
  release(["a"]);
  assert.deepEqual(await Promise.all([pending, second]), [["a"], ["a"]]);
  assert.deepEqual(await get("a", () => assert.fail("Uncached")), ["a"]);
  await assert.rejects(get("b", async () => { throw Error("unavailable"); }));
  assert.deepEqual(await get("b", async () => ["b"]), ["b"]);
  assert.deepEqual(await get("a", async () => ["a again"]), ["a again"]);
});
