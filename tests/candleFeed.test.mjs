import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Resolve the Next.js alias and its JSON import in Node's built-in test runner.
const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});
const { candles } = await import("../src/app/api/markets/feed.ts");
hooks.deregister();

const end = Date.UTC(2026, 11, 20, 0);
const span = 5 * 60_000;
function binance(t) {
  return [t, "10", "14", "8", "12", "7", t + span - 1];
}
function gate(t, flag) {
  return [String(t / 1000), "77", "12", "14", "8", "10", "7", flag];
}
function snapshot(rows, asOf) {
  return Response.json(rows, { headers: { Date: new Date(asOf).toUTCString() } });
}

test("Gate requires a completed window and retains provisional prices for charts", async (t) => {
  t.mock.method(Date, "now", () => end + 2000);
  t.mock.method(globalThis, "fetch", async () =>
    snapshot(
      [
        gate(end - 4 * span, "true"),
        gate(end - 3 * span, true),
        gate(end - 2 * span, undefined).slice(0, 7),
        gate(end - span, "false"),
        gate(end, true),
      ],
      end + 1000,
    ),
  );
  const rows = await candles("EVAA", 5, 120);
  assert.deepEqual(rows.map((b) => b.closed), [true, true, false, false, false]);
  assert.equal(rows.at(-2).close, 12);
  assert.equal(rows.at(-2).volume, 7);
});

test("Binance scheduled ends and stale response times cannot confirm a candle", async (t) => {
  t.mock.method(Date, "now", () => end + 8000);
  t.mock.method(globalThis, "fetch", async () => {
    const badEnd = binance(end - 2 * span);
    badEnd[6] -= 2000;
    return snapshot(
      [binance(end - 3 * span), badEnd, binance(end - span), binance(end)],
      end - 1000,
    );
  });
  const rows = await candles("ETH", 5, 120);
  assert.deepEqual(rows.map((b) => b.closed), [true, false, false, false]);
});

test("an in-flight request spanning the close stays provisional across cache hits", async (t) => {
  let now = end - 500;
  t.mock.method(Date, "now", () => now);
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    now = Math.max(now, end + 1000);
    return snapshot([binance(end - span), binance(end)], now);
  });
  const first = await candles("BTC", 5, 120);
  assert.equal(first[0].closed, false);
  now = end + 5000;
  const cached = await candles("BTC", 5, 120);
  assert.equal(cached[0].closed, false);
  assert.equal(fetch.mock.callCount(), 1);
  now = end + 15000;
  const fresh = await candles("BTC", 5, 120);
  assert.equal(fresh[0].closed, true);
  assert.equal(fresh[1].closed, false);
  assert.equal(fetch.mock.callCount(), 2);
});
