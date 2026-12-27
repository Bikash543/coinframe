import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { freshQuotes } from "../src/features/marketTiles.ts";
import { overviewMovers } from "../src/features/overviewMovers.ts";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./marketTiles" ? "./marketTiles.ts" : specifier, context);
  },
});
const { startMarketStrip } = await import("../src/features/marketStrip.ts");
hooks.deregister();

const now = Date.UTC(2026, 11, 22, 10);
const quote = (symbol, change, volume = 1, asOf = now) => ({ symbol, change, volume, asOf, price: 1 });

test("movers rank each side by change, volume and then symbol, counting beyond the visible six", () => {
  const quotes = [
    quote("BTC", 5),
    quote("DOGE", 5, 10),
    quote("SOL", 5),
    quote("ETH", 5),
    quote("XRP", 6),
    quote("LINK", 2),
    quote("TRX", 1),
    quote("BCH", 0),
    quote("SUI", -5),
    quote("UNI", -5, 20),
    quote("NEAR", -6),
  ];
  const saved = structuredClone(quotes);
  const winners = overviewMovers(quotes, true);
  assert.equal(winners.gainers, 7);
  assert.equal(winners.losers, 3);
  assert.deepEqual(
    winners.rows.map((t) => t.symbol),
    ["XRP", "DOGE", "BTC", "ETH", "SOL", "LINK"],
  );
  assert.deepEqual(
    overviewMovers(quotes, false).rows.map((t) => t.symbol),
    ["NEAR", "UNI", "SUI"],
  );
  assert.deepEqual(overviewMovers([...quotes].reverse(), true), winners);
  assert.deepEqual(quotes, saved);
});

test("missing recent prices, a flat market and an empty side have separate states", () => {
  const rows = [
    quote("BTC", 30, 1, now - 90_001),
    quote("ETH", 4, 1, now + 5001),
    quote("LINK", Infinity),
  ];
  assert.match(overviewMovers(freshQuotes(rows, now), true).empty, /No recent prices/);
  const flat = [...rows, quote("SOL", 0)];
  assert.match(overviewMovers(freshQuotes(flat, now), false).empty, /unchanged/);
  const positive = freshQuotes([...flat, quote("SOL", -4, 1, now - 1), quote("ETH", 6)], now);
  assert.match(overviewMovers(positive, false).empty, /No 24h losers/);
  assert.match(overviewMovers([quote("BTC", -1)], true).empty, /No 24h gainers/);
  assert.equal(overviewMovers(positive, true).empty, "");
});

test("overview only requests charts and clears partial data at the hour despite a pending retry", async (t) => {
  const hour = 3_600_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: now + hour - 25_000 });
  globalThis.document = new EventTarget();
  globalThis.window = new EventTarget();
  const closes = Array.from({ length: 24 }, (_, index) => index + 2);
  const payload = { endTime: now, opens: { BTC: 1 }, sparks: { BTC: closes } };
  const delayed = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    requests.push(path);
    return requests.length === 2 ? delayed.promise : Response.json(payload);
  });
  let data;
  const feed = startMarketStrip((value) => (data = value), { chartsOnly: true });
  t.after(() => {
    feed.stop();
    delete globalThis.document;
    delete globalThis.window;
  });

  t.mock.timers.tick(0);
  await setImmediate();
  assert.deepEqual(data.lines, { BTC: { prices: [1, ...closes], endTime: now } });
  assert.equal(data.updating, false);
  t.mock.timers.tick(20_000);
  await setImmediate();
  assert.deepEqual(requests, ["/api/markets/sparks", "/api/markets/sparks"]);
  t.mock.timers.tick(5000);
  assert.equal(data.lines, null);
  delayed.resolve(Response.json(payload));
  await setImmediate();
  assert.deepEqual(data.lines, {});
  payload.endTime += hour;
  t.mock.timers.tick(20_000);
  await setImmediate();
  assert.equal(data.lines.BTC.endTime, now + hour);
  assert.deepEqual(requests, Array(3).fill("/api/markets/sparks"));
});
