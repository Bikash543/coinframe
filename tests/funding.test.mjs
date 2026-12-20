import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Resolve the Next.js aliases without running the app or opening a connection.
const market = new URL("../src/lib/market.ts", import.meta.url).href;
const cache = new URL("../src/lib/publicFeedCache.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (specifier === "@/lib/publicFeedCache") return next(cache, context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});
const { GET } = await import("../src/app/api/funding/route.ts");
hooks.deregister();

const hour = 3600000;
const last = Date.UTC(2026, 11, 20);
const now = last + hour;
const quote = (symbol, time = now, nextFundingTime = last + 8 * hour) => ({
  symbol,
  time,
  nextFundingTime,
  markPrice: "46405.56000000",
  lastFundingRate: "0.00010000",
});
const settled = (symbol, fundingTime = last, markPrice = "47058.94004498") => ({
  symbol,
  fundingTime,
  markPrice,
  fundingRate: "-0.00001234",
  rateType: "Regular",
});
const get = (symbol) => GET(new Request("https://coinframe.local/api/funding?symbol=" + symbol));

test("only one known Binance spot base can reach the upstream API", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  for (const query of ["", "unknown", "BTC&symbol=ETH", "BTC&limit=10000", "BTCUSDT", "BTC%2F.."]) {
    assert.equal((await get(query)).status, 400);
  }
  assert.equal((await get("MNT")).status, 404);
  assert.equal(calls.mock.callCount(), 0);
});

test("coalesces per market, caps history and separates projected and settled rates", async (t) => {
  let current = now;
  t.mock.method(Date, "now", () => current);
  const calls = t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://fapi.binance.com");
    const symbol = u.searchParams.get("symbol");
    if (u.pathname === "/fapi/v1/premiumIndex") return Response.json(quote(symbol, current));
    assert.equal(u.pathname, "/fapi/v1/fundingRate");
    assert.equal(u.searchParams.get("limit"), "100");
    return Response.json(
      Array.from({ length: 101 }, (_, i) => settled(symbol, last - (100 - i) * 8 * hour)),
    );
  });
  const [a, b] = await Promise.all([get("BTC"), get("btc")]);
  assert.equal(a.status, 200);
  const snapshot = await a.json();
  assert.deepEqual(await b.json(), snapshot);
  assert.equal(calls.mock.callCount(), 2);
  assert.equal(snapshot.symbol, "BTC");
  assert.equal(snapshot.rate, 0.0001);
  assert.equal(snapshot.nextFundingTime, last + 8 * hour);
  assert.equal(snapshot.asOf, now);
  assert.equal(snapshot.history.length, 100);
  assert.equal(snapshot.history[0].time, last - 99 * 8 * hour);
  assert.deepEqual(snapshot.history.at(-1), {
    time: last,
    rate: -0.00001234,
    markPrice: 47058.94004498,
  });
  current += 19_000;
  await get("BTC");
  assert.equal(calls.mock.callCount(), 2);
  current += 2000;
  const refreshed = await (await get("BTC")).json();
  assert.equal(refreshed.asOf, current);
  assert.equal(calls.mock.callCount(), 3);
});

test("normalizes the historical mark for a 1000-unit perpetual", async (t) => {
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).searchParams.get("symbol"), "1000PEPEUSDT");
    return Response.json(
      url.includes("premiumIndex") ? quote("1000PEPEUSDT") : [settled("1000PEPEUSDT", last, "0.005")],
    );
  });
  const data = await (await get("PEPE")).json();
  assert.equal(data.symbol, "PEPE");
  assert.equal(data.history[0].markPrice, 0.005 / 1000);
});

test("never substitutes a live price for missing, malformed or inconsistent settlements", async (t) => {
  t.mock.method(Date, "now", () => now);
  const invalid = {
    SOLUSDT: [settled("BTCUSDT")],
    XRPUSDT: [settled("XRPUSDT", last, "")],
    ADAUSDT: [settled("ADAUSDT", last, "0")],
    BCHUSDT: [settled("BCHUSDT", last, "-10")],
    DOGEUSDT: [settled("DOGEUSDT", now + 1)],
    AAVEUSDT: [{ ...settled("AAVEUSDT"), fundingRate: null }],
    DOTUSDT: [settled("DOTUSDT"), settled("DOTUSDT")],
    UNIUSDT: [settled("UNIUSDT", last - 8 * hour)],
    XLMUSDT: [{ ...settled("XLMUSDT"), rateType: "Special" }],
    LTCUSDT: [],
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const symbol = new URL(url).searchParams.get("symbol");
    return Response.json(url.includes("premiumIndex") ? quote(symbol) : invalid[symbol]);
  });
  for (const contract of Object.keys(invalid)) {
    assert.equal((await get(contract.slice(0, -4))).status, 503, contract);
  }
});

test("rejects old premium snapshots and unknown perpetual contracts", async (t) => {
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) =>
    url.includes("AVAXUSDT")
      ? Response.json({ code: -1121 }, { status: 400 })
      : Response.json(quote("LINKUSDT", now - 61_000)),
  );
  assert.equal((await get("AVAX")).status, 404);
  assert.equal((await get("LINK")).status, 503);
});

test("expires cached quotes and history at the funding boundary and waits for the new settlement", async (t) => {
  let current = last + 8 * hour - 1000;
  let posted = false;
  t.mock.method(Date, "now", () => current);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("premiumIndex"))
      return Response.json(
        quote("ETHUSDT", current, current < last + 8 * hour ? last + 8 * hour : last + 16 * hour),
      );
    return Response.json([settled("ETHUSDT", posted ? last + 8 * hour : last)]);
  });
  const first = await get("ETH");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  current += 2000;
  assert.equal((await get("ETH")).status, 503);
  posted = true;
  current += 6000;
  const next = await (await get("ETH")).json();
  assert.equal(next.history.at(-1).time, last + 8 * hour);
});

test("honours provider cooldown across markets", async (t) => {
  let current = now;
  t.mock.method(Date, "now", () => current);
  const calls = t.mock.method(globalThis, "fetch", async (url) =>
    url.includes("ATOMUSDT")
      ? Response.json({}, { status: 429, headers: { "Retry-After": "60" } })
      : Response.json(url.includes("premiumIndex") ? quote("TRXUSDT", current) : [settled("TRXUSDT")]),
  );
  assert.equal((await get("ATOM")).status, 503);
  current += 30_000;
  assert.equal((await get("TRX")).status, 503);
  assert.equal(calls.mock.callCount(), 1);
  current += 31_000;
  assert.equal((await get("TRX")).status, 200);
});
