import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./marketTiles" ? "./marketTiles.ts" : specifier, context);
  },
});
const { startMarketStrip, spotRange } = await import("../src/features/marketStrip.ts");
hooks.deregister();

const now = Date.UTC(2026, 8, 15);
const quote = (symbol, asOf = now) => ({
  symbol,
  asOf,
  price: 10,
  low: 8,
  high: 12,
  change: -1,
  volume: 10,
});
const line = Array.from({ length: 24 }, (_, index) => index + 1);

const chart = { prices: [0.5, ...line], endTime: now };
const charts = { BTC: chart, ETH: chart, SOL: chart, XRP: chart };

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  const view = {
    tickers: [quote("BTC")],
    sparks: { BTC: line, ETH: line, SOL: line, XRP: line },
    opens: { BTC: 0.5, ETH: 0.5, SOL: 0.5, XRP: 0.5 },
    endTime: now,
    requests: [],
    respond: (path) =>
      path.endsWith("/sparks")
        ? Response.json({ sparks: view.sparks, opens: view.opens, endTime: view.endTime })
        : Response.json({ tickers: view.tickers }),
    async tick(ms = 0) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    visibility(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
  t.mock.method(globalThis, "fetch", async (path, options) => {
    view.requests.push({ path, signal: options.signal });
    return view.respond(path, options.signal);
  });
  const feed = startMarketStrip((data) => {
    view.data = data;
  });
  t.after(() => {
    feed.stop();
    delete globalThis.document;
    delete globalThis.window;
    delete navigator.onLine;
  });
  return Object.assign(view, feed);
}

test("keeps each market's newest valid price, then expires it independently of the poll", async (t) => {
  const view = setup(t);
  const btc = quote("BTC", now - 89_000);
  view.tickers = [
    btc,
    quote("BTC", now - 89_100),
    quote("SOL", now - 90_001),
    quote("ETH"),
    quote("XRP", now + 5_001),
    quote("DOGE"),
    null,
    { ...quote("SOL"), price: 0 },
  ];
  await view.tick();
  assert.deepEqual(view.data.quotes, [btc, quote("ETH")]);
  await view.tick(1000);
  assert.equal(view.data.quotes.length, 2);
  await view.tick(1);
  assert.deepEqual(view.data.quotes, [quote("ETH")]);
  assert.equal(view.requests.length, 2);
  view.tickers = [quote("ETH", now - 20_000)];
  await view.tick(18_999);
  assert.deepEqual(view.data.quotes, [quote("ETH")]);
  view.tickers = null;
  await view.tick(20_000);
  assert.deepEqual(view.data.quotes, []);
});

test("omits incomplete or malformed hourly plots and retries partial charts on the next short poll", async (t) => {
  const view = setup(t);
  view.sparks = { BTC: line.slice(1), ETH: line, SOL: [...line.slice(1), null], XRP: "invalid" };
  await view.tick();
  assert.deepEqual(view.data.lines, { ETH: chart });
  view.sparks = { BTC: line, ETH: line, SOL: line, XRP: line };
  await view.tick(20_000);
  assert.deepEqual(view.data.lines, charts);
  await view.tick(20_000);
  assert.equal(view.requests.filter((r) => r.path.endsWith("/sparks")).length, 2);
});

test("a retry supersedes late responses and a failed fetch clears the previous snapshot", async (t) => {
  const view = setup(t);
  const delayed = Promise.withResolvers();
  const normal = view.respond;
  view.respond = () => delayed.promise;
  await view.tick();
  view.respond = normal;
  view.refresh();
  await view.tick();
  assert.ok(view.requests.slice(0, 2).every(({ signal }) => signal.aborted));
  delayed.resolve(Response.json({ tickers: [quote("ETH")] }));
  await view.tick();
  assert.deepEqual(view.data.quotes, [quote("BTC")]);
  assert.deepEqual(view.data.lines, charts);
  view.respond = () => new Response(null, { status: 503 });
  view.refresh();
  await view.tick();
  assert.deepEqual(view.data, { quotes: [], lines: {}, updating: false, offline: false });
});

test("suspends hidden and offline feeds, resumes immediately, and releases listeners on stop", async (t) => {
  const view = setup(t);
  await view.tick();
  view.visibility(true);
  await view.tick(180_000);
  assert.equal(view.requests.length, 2);
  view.tickers = [quote("SOL", Date.now())];
  view.visibility(false);
  assert.deepEqual(view.data.quotes, []);
  await view.tick();
  assert.deepEqual(view.data.quotes, view.tickers);
  navigator.onLine = false;
  window.dispatchEvent(new Event("offline"));
  assert.deepEqual(view.data, { quotes: [], lines: {}, updating: false, offline: true });
  navigator.onLine = true;
  window.dispatchEvent(new Event("online"));
  await view.tick();
  assert.equal(view.data.offline, false);
  assert.deepEqual(view.data.quotes, view.tickers);
  view.stop();
  view.visibility(false);
  window.dispatchEvent(new Event("online"));
  await view.tick(180_000);
  assert.equal(view.requests.length, 4);
  assert.equal(view.requests.filter(r=>r.path.endsWith("/sparks")).length, 1);
});

test("a slow chart does not delay prices and its request times out", async (t) => {
  const view = setup(t);
  const normal = view.respond;
  view.respond = (path, signal) =>
    path.endsWith("/sparks")
      ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
      : normal(path);
  await view.tick();
  assert.deepEqual(view.data.quotes, view.tickers);
  assert.equal(view.data.lines, null);
  await view.tick(12_000);
  assert.deepEqual(view.data.lines, {});
  assert.deepEqual(view.data.quotes, view.tickers);
});

test("the range marker requires finite bounds containing the spot price", () => {
  const btc = quote("BTC");
  assert.equal(spotRange(btc), btc);
  for (const high of ["12", null, Infinity, 9]) assert.equal(spotRange({ ...btc, high }), null);
  for (const low of ["8", 0, -1, 11]) assert.equal(spotRange({ ...btc, low }), null);
});

test("a daily plot needs the current end hour and a real opening price for each market", async (t) => {
  const view = setup(t);
  for (const endTime of [undefined, now - 3_600_000, now + 3_600_000, now - 1, String(now)]) {
    view.endTime = endTime;
    await view.tick(view.requests.length ? 20_000 : 0);
    assert.deepEqual(view.data.lines, {});
  }
  view.opens = { BTC: null, ETH: "1", XRP: 0, SOL: 0.5 };
  view.endTime = now;
  await view.tick(20_000);
  assert.deepEqual(view.data.lines, { SOL: chart });
});

test("a complete chart waits for the next hour, clears on rollover and rejects a stale cache", async (t) => {
  const view = setup(t);
  await view.tick();
  const requests = () => view.requests.filter((r) => r.path.endsWith("/sparks")).length;
  await view.tick(3_599_999);
  assert.equal(requests(), 1);
  assert.deepEqual(view.data.lines, charts);
  const old = Promise.withResolvers();
  const normal = view.respond;
  view.respond = (path) => (path.endsWith("/sparks") ? old.promise : normal(path));
  await view.tick(1);
  assert.equal(requests(), 2);
  assert.equal(view.data.lines, null);
  old.resolve(normal("/sparks"));
  await view.tick();
  assert.deepEqual(view.data.lines, {});
  view.endTime = now + 3_600_000;
  view.respond = normal;
  await view.tick(20_000);
  assert.equal(requests(), 3);
  assert.deepEqual(view.data.lines.BTC, { prices: chart.prices, endTime: view.endTime });
});
