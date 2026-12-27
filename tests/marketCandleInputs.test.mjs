import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (context.parentURL === market && specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    return next(specifier, context);
  },
});
const { parseCandle } = await import(market);
const { candles } = await import("../src/app/api/markets/feed.ts");
hooks.deregister();

const end = Date.UTC(2026, 11, 20, 2);
const span = 300_000;
const date = new Date(end).toUTCString();

test("every candle field requires a finite number or a decimal string", () => {
  const valid = [end, "1", "1", "1", "1", "0"];
  for (let index = 0; index < valid.length; index++) {
    for (const invalid of [
      null, undefined, false, true, "", " ", " 1", "1 ", [], [1], {}, "0x1", "0b1",
      "1e999", "1e-999", "-1e-999", Infinity, NaN,
    ]) {
      const row = valid.slice();
      row[index] = invalid;
      assert.equal(parseCandle(row), null, "field " + index + " accepted " + JSON.stringify(invalid));
    }
  }
  assert.equal(parseCandle(valid.slice(0, 5)), null);
  assert.equal(parseCandle([end, 1, 1, 1, 1, "-1"]), null);
});

test("zero volume, scientific notation and additional Binance fields remain valid", () => {
  for (const volume of [0, "0", "0.00000000", "0.0e-7"]) {
    const row = [String(end), "1.2e-7", 1.5e-7, "0.00000010", "1.25E-7", volume, end + span - 1];
    assert.deepEqual(parseCandle(row), {
      time: end / 1000,
      open: 1.2e-7,
      high: 1.5e-7,
      low: 1e-7,
      close: 1.25e-7,
      volume: 0,
    });
  }
});

test("Gate rejects coerced seconds and missing base volume while retaining real zero", async (t) => {
  t.mock.method(Date, "now", () => end + 1000);
  const seconds = (end - span) / 1000;
  const row = (time, volume) => [time, "77", "12", "14", "8", "10", volume, "true"];
  t.mock.method(globalThis, "fetch", async () => Response.json([
    row([seconds], "7"), row(true, "7"), row(seconds, null), row(String(seconds), "0"),
  ], { headers: { "X-Out-Time": String(end * 1000) } }));
  const bars = await candles("EVAA", 5, 120);
  assert.deepEqual(bars, [{ time: seconds, open: 10, high: 14, low: 8, close: 12, volume: 0, closed: true }]);
});

test("Binance needs a numeric scheduled close and well-formed base volume", async (t) => {
  t.mock.method(Date, "now", () => end + 1000);
  t.mock.method(globalThis, "fetch", async () => Response.json([
    [end - 3 * span, "10", "14", "8", "12", false, end - 2 * span - 1],
    [end - 2 * span, "10", "14", "8", "12", "7", [end - span - 1]],
    [end - span, "10", "14", "8", "12", "0", String(end - 1)],
  ], { headers: { Date: date } }));
  const bars = await candles("BTC", 5, 120);
  assert.deepEqual(bars.map((bar) => [bar.volume, bar.closed]), [[7, false], [0, true]]);
});

test("a scheduled candle stays chartable but provisional without timely exchange evidence", async (t) => {
  let now = end + 1000;
  t.mock.method(Date, "now", () => now);
  const stale = new Date(end - 1000).toUTCString();
  let headers;
  t.mock.method(globalThis, "fetch", async () => Response.json([
    [end - span, "10", "14", "8", "12", "7", end - 1],
  ], { headers }));
  for (headers of [
    {},
    { Date: "unknown", "Last-Modified": "invalid" },
    { Date: date, "Last-Modified": stale },
    { Date: stale, "X-Out-Time": String(end * 1000) },
  ]) {
    const [bar] = await candles("ETH", 5, 120);
    assert.equal(bar.closed, false);
    assert.equal(bar.close, 12);
    now += 15_000;
  }
});
