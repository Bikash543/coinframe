import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./market") return next(market, context);
    if (context.parentURL === market && specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    return next(specifier, context);
  },
});
const { dominance, openInterest } = await import("../src/lib/signalSources.ts");
hooks.deregister();

const end = Date.UTC(2026, 11, 20, 2);
const minute = 60_000;
const symbols = ["BTC", "ETH", "SOL", "ADA", "XRP", "DOGE", "LINK", "LTC"];
function point(minutesAgo, value) {
  return { time: String((end - (minutesAgo + 1) * minute) / 1000), open_interest: value };
}
function snapshot(rows, asOf = end + 1000) {
  return Response.json(rows, { headers: { Date: new Date(asOf).toUTCString() } });
}

function fixtures(t, stats) {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/contracts")) {
      return Response.json(symbols.map((s) => ({
        name: s + "_USDT", status: "trading", type: "direct", mark_price: "100",
      })));
    }
    if (url.endsWith("/ticker/price"))
      return Response.json(symbols.map((s) => ({ symbol: s + "USDT", price: "100" })));
    return stats();
  });
}

test("a pre-close request arriving after the close cannot confirm OI or mask a fresh request", async (t) => {
  let now = end - 500;
  t.mock.method(Date, "now", () => now);
  let count = 0;
  fixtures(t, () => {
    now = end + 2000;
    return snapshot([point(5, 100), point(0, ++count === 1 ? 150 : 75)]);
  });
  const early = await openInterest("BTC");
  assert.equal(early.asOf, end - 5 * minute);
  assert.equal(early.change[5], null);
  assert.equal(early.closedAt[5], null);
  const [fresh, shared] = await Promise.all([openInterest("BTC"), openInterest("BTC")]);
  assert.equal(count, 2);
  assert.equal(fresh.change[5], -25);
  assert.equal(shared.closedAt[5], end);
});

test("an exchange snapshot older than the close cannot validate a provisional minute", async (t) => {
  t.mock.method(Date, "now", () => end + 2000);
  fixtures(t, () => snapshot([point(5, 100), point(0, 120)], end - 1000));
  const data = await openInterest("ETH");
  assert.equal(data.change[5], null);
  assert.equal(data.asOf, end - 5 * minute);
});

test("the earliest valid timestamp bounds OI even if another header is malformed or newer", async (t) => {
  let now = end + 2000;
  t.mock.method(Date, "now", () => now);
  const early = new Date(end - 1000).toUTCString();
  const late = new Date(end + 1000).toUTCString();
  let headers;
  fixtures(t, () => Response.json([point(5, 100), point(0, 125)], { headers }));
  for (headers of [
    { Date: early, "Last-Modified": "unknown" },
    { Date: early, "Last-Modified": late },
    { Date: late, "Last-Modified": early },
    { Date: late, "X-Out-Time": String((end - 1) * 1000) },
  ]) {
    const data = await openInterest("DOGE");
    assert.equal(data.asOf, end - 5 * minute);
    assert.equal(data.change[5], null);
    assert.equal(data.closedAt[5], null);
    now += 21_000;
  }
});

test("OI requires an exchange timestamp and can recover on a verified snapshot", async (t) => {
  let now = end + 2000;
  t.mock.method(Date, "now", () => now);
  let headers;
  fixtures(t, () => Response.json([point(5, 100), point(0, 125)], { headers }));
  for (headers of [
    {},
    { Date: "missing", "Last-Modified": "invalid", "X-Out-Time": "0" },
    { Date: new Date(end + 86_400_000).toUTCString() },
  ]) {
    assert.equal(await openInterest("LINK"), null);
    now += 21_000;
  }
  const close = new Date(end).toUTCString();
  for (headers of [
    { Date: close, "Last-Modified": "invalid", "X-Out-Time": "0000000000000000" },
    { Date: "invalid", "Last-Modified": close },
    { "X-Out-Time": String(end * 1000) },
  ]) {
    const data = await openInterest("LINK");
    assert.equal(data.change[5], 25);
    assert.equal(data.closedAt[5], end);
    now += 21_000;
  }
});

test("duplicates with the same contract count require agreement on the USD value", async (t) => {
  let now = end + 2000;
  t.mock.method(Date, "now", () => now);
  let values;
  fixtures(t, () => snapshot([
    point(5, 100),
    ...values.map((usd) => ({ ...point(0, "125"), open_interest_usd: usd })),
  ]));
  for (values of [[1500, 1600, 1500], [1600, 1500], [1500, 1600], [undefined, 1500], [1500, undefined]]) {
    const data = await openInterest("LTC");
    assert.equal(data.valueUsd, null);
    assert.equal(data.value, 125);
    assert.equal(data.change[5], 25);
    now += 21_000;
  }
  values = [1500, "1500.00"];
  assert.equal((await openInterest("LTC")).valueUsd, 1500);
});

test("OI requires both exact boundaries, preserving flat values and excluding future minutes", async (t) => {
  t.mock.method(Date, "now", () => end + 2000);
  fixtures(t, () => snapshot([
    point(0, "125"), point(-1, "130"), point(14, 150), point(16, 120), point(5, 125), point(60, 100),
  ]));
  const data = await openInterest("SOL");
  assert.equal(data.asOf, end);
  assert.deepEqual(data.change, { 5: 0, 15: null, 60: 25 });
  assert.deepEqual(data.closedAt, { 5: end, 15: null, 60: end });
});

test("conflicting duplicates, invalid scalar values and wrong contracts never confirm a signal", async (t) => {
  t.mock.method(Date, "now", () => end + 2000);
  fixtures(t, () => snapshot([
    point(0, "120"), point(5, 100), point(5, 50), point(5, 100),
    point(15, true), point(15, [100]), point(15, "0x10"),
    { ...point(60, 100), contract: "BTC_USDT" },
  ]));
  const data = await openInterest("ADA");
  assert.deepEqual(data.change, { 5: null, 15: null, 60: null });
  assert.deepEqual(data.closedAt, { 5: null, 15: null, 60: null });
});

test("stale contract history is unavailable even if it contains an older pair of endpoints", async (t) => {
  t.mock.method(Date, "now", () => end + 11 * minute);
  fixtures(t, () => snapshot([point(5, 100), point(0, 120)]));
  assert.equal(await openInterest("XRP"), null);
});

test("a fresh BTC reading cannot conceal a future USDT observation", async (t) => {
  let now = end;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => url.endsWith("global/")
    ? snapshot({ data: { total_mcap: 1000, btc_d: 50 } }, end)
    : snapshot({
        meta: { synced_at: new Date(end + 3 * minute).toISOString() },
        data: [{ symbol: "USDT", id: 518, market_cap_usd: 50 }],
      }));
  assert.equal(await dominance(), null);
  now += 3 * minute;
  assert.equal((await dominance()).usdt, 5);
});

test("an empty contract catalog can recover on the next scan retry", async (t) => {
  let now = end + 20 * minute;
  let attempts = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/contracts")) {
      const contract = { name: "BTC_USDT", status: "trading", type: "direct", mark_price: "100" };
      return Response.json(++attempts === 1 ? [] : [contract]);
    }
    if (url.endsWith("/ticker/price"))
      return Response.json([{ symbol: "BTCUSDT", price: "100" }]);
    return snapshot([point(-20, "110"), point(-15, "100")], now);
  });
  assert.equal(await openInterest("BTC"), null);
  now += 35_000;
  const data = await openInterest("BTC");
  assert.equal(attempts, 2);
  assert.equal(data.closedAt[5], end + 20 * minute);
});
