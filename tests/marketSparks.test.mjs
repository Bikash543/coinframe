import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const cache = new URL("../src/lib/publicFeedCache.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (specifier === "@/lib/publicFeedCache") return next(cache, context);
    if (specifier === "../feed" || specifier === "./feed") return next(specifier + ".ts", context);
    if (context.parentURL === market && specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    return next(specifier, context);
  },
});
const { GET: sparks } = await import("../src/app/api/markets/sparks/route.ts");
const { GET: markets } = await import("../src/app/api/markets/route.ts");
hooks.deregister();

const hour = 3_600_000;
const end = Date.UTC(2026, 11, 20, 9);

function bars(until) {
  return Array.from({ length: 25 }, (_, i) => {
    const open = until - (24 - i) * hour;
    return [open, 10 + i, 12 + i, 9 + i, 11 + i, 7, open + hour - 1];
  });
}

function response(rows, asOf) {
  return Response.json(rows, { headers: { Date: new Date(asOf).toUTCString() } });
}

test("24 verified closes retain the legacy array and pair with the opening price and UTC end", async (t) => {
  let now = end + 3000;
  t.mock.method(Date, "now", () => now);
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    const data = bars(end);
    // A venue may return only finished bars at the boundary.
    if (url.includes("ETHUSDT")) data.pop();
    if (url.includes("SOLUSDT")) {
      data.pop();
      data.unshift(bars(end - hour)[0]);
    }
    return response(data, now);
  });
  const result = await sparks();
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.endTime, end);
  assert.deepEqual(data.opens, { BTC: 10, ETH: 10, SOL: 10, XRP: 10 });
  for (const symbol of Object.keys(data.opens)) {
    assert.deepEqual(
      data.sparks[symbol],
      Array.from({ length: 24 }, (_, i) => 11 + i),
    );
  }
  assert.equal(fetch.mock.callCount(), 4);
  for (const {
    arguments: [url],
  } of fetch.mock.calls) {
    assert.equal(new URL(url).searchParams.get("limit"), "25");
    assert.equal(new URL(url).searchParams.get("interval"), "1h");
  }
  now += 60_000;
  await sparks();
  // Only the two series including a live bar can be cached by the feed.
  assert.equal(fetch.mock.callCount(), 6);
});

test("gaps, duplicates, stale snapshots and unconfirmed closes are omitted per market", async (t) => {
  const until = end + hour;
  const now = until + hour - 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const data = bars(until);
    if (url.includes("BTCUSDT")) data[3] = data[4];
    if (url.includes("ETHUSDT")) return response(data, until - 1);
    if (url.includes("SOLUSDT")) data[5][6] -= 1;
    return response(data, now);
  });
  const result = await sparks();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const data = await result.json();
  assert.deepEqual(Object.keys(data.sparks), ["XRP"]);
  assert.deepEqual(data.opens, { XRP: 10 });
});

test("no valid daily windows yields a retryable unavailable response", async (t) => {
  const until = end + 2 * hour;
  const now = until + 2000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("BTCUSDT")) return response(bars(until - 2 * hour), now);
    if (url.includes("ETHUSDT")) return response(bars(until + hour), now);
    if (url.includes("SOLUSDT")) return response(bars(until).slice(1), now);
    return new Response(null, { status: 503 });
  });
  const result = await sparks();
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("retry-after"), "15");
});

test("featured quotes require a matching market and the extra candle remains internal", async (t) => {
  const get = (query) => markets(new Request("http://localhost/api/markets?" + query));
  let now = end + 3 * hour;
  t.mock.method(Date, "now", () => now);
  const ticker = (symbol) => ({
    symbol,
    lastPrice: 10,
    priceChangePercent: 0,
    quoteVolume: 1,
    highPrice: 12,
    lowPrice: 8,
    closeTime: now,
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => response([ticker("DOGEUSDT")], now));
  assert.equal((await get("kind=candles&limit=25")).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await get("kind=featured")).status, 503);
  assert.equal((await get("kind=tickers")).status, 200);
  now += 10_000;
  fetch.mock.mockImplementation(async () => response([ticker("DOGEUSDT"), ticker("ETHUSDT")], now));
  const result = await get("kind=featured");
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.deepEqual(
    data.tickers.map((ticker) => ticker.symbol),
    ["ETH"],
  );
});
