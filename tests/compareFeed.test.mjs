import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { spans } from "../src/features/marketComparison.ts";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./marketComparison" ? "./marketComparison.ts" : specifier, context);
  },
});
const { createCompareFeed, comparisonView } = await import("../src/features/compareFeed.ts");
hooks.deregister();

const midnight = Date.UTC(2026, 9, 7);
const hour = 3_600_000;

function candles({ symbol, interval, limit }, end = Date.now()) {
  const { count } = Object.values(spans).find((row) => row.minutes === interval);
  const step = interval * 60;
  const open = Math.floor(end / (step * 1000)) * step;
  const length = Math.min(limit, count + 2);
  return {
    symbol,
    interval,
    candles: Array.from({ length }, (_, index) => {
      const time = open - (length - index - 1) * step;
      return { time, close: time / step, closed: time < open };
    }),
  };
}

function setup(t, now = midnight) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  const view = {
    requests: [],
    respond: (query) => Response.json(candles(query)),
    select(markets, span = "7D") {
      view.markets = markets;
      view.span = span;
      feed.select(markets, span);
    },
    get state() {
      return comparisonView(view.snapshot, view.markets, view.span);
    },
    async tick(ms = 0) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    visibility(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    online(online) {
      navigator.onLine = online;
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    },
  };
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    const params = new URL(path, "https://local.test").searchParams;
    const query = {
      symbol: params.get("symbol"),
      interval: Number(params.get("interval")),
      limit: Number(params.get("limit") ?? 720),
      signal,
    };
    view.requests.push(query);
    return view.respond(query);
  });
  const feed = createCompareFeed((snapshot) => {
    view.snapshot = snapshot;
  });
  t.after(() => {
    feed.stop();
    delete globalThis.document;
    delete globalThis.window;
    delete navigator.onLine;
  });
  return Object.assign(view, { feed });
}

test("a slow market never stalls the plot or restarts when a market is added", async (t) => {
  const view = setup(t);
  const slow = Promise.withResolvers();
  const respond = view.respond;
  view.respond = (q) => (q.symbol === "ETH" ? slow.promise : respond(q));
  view.select(["BTC", "ETH"]);
  view.select(["BTC", "ETH"]);
  await view.tick();
  assert.equal(view.state.busy, true);
  assert.deepEqual(
    view.state.data.lines.map((row) => row.gaps),
    [0, 169],
  );
  view.select(["ETH", "BTC", "SOL"]);
  assert.equal(view.state.data.lines[1].gaps, 0);
  await view.tick();
  assert.deepEqual(
    view.requests.map((q) => q.symbol),
    ["BTC", "ETH", "SOL"],
  );
  assert.equal(view.requests[1].signal.aborted, false);
  slow.resolve(respond(view.requests[1]));
  await view.tick();
  assert.equal(view.state.busy, false);
  assert.deepEqual(
    view.state.data.lines.map((row) => row.gaps),
    [0, 0, 0],
  );
  view.select(["SOL"]);
  await view.tick();
  view.select(["ETH", "SOL"]);
  await view.tick();
  assert.equal(view.requests.length, 3);
});

test("completed periods can be revisited with no request and never mix intervals", async (t) => {
  const view = setup(t);
  for (const span of ["24h", "7D", "30D", "90D", "7D", "24h"]) {
    view.select(["ETH"], span);
    await view.tick();
    const { minutes, count } = spans[span];
    assert.equal(view.state.data.times.length, count + 1);
    assert.equal(view.state.data.times[1] - view.state.data.times[0], minutes * 60);
    assert.equal(view.state.data.lines[0].gaps, 0);
  }
  assert.deepEqual(
    view.requests.map((q) => q.limit),
    [120, 720, 720, 120],
  );
  view.visibility(true);
  view.visibility(false);
  await view.tick();
  assert.equal(view.requests.length, 4);
});

test("a failed manual refresh keeps confirmed closes and honors Retry-After", async (t) => {
  const view = setup(t);
  view.select(["BTC", "SOL"]);
  await view.tick();
  const before = view.state.data;
  const slow = Promise.withResolvers();
  const respond = view.respond;
  view.respond = (q) => (q.symbol === "BTC" ? slow.promise : respond(q));
  view.feed.refresh();
  view.feed.refresh();
  await view.tick();
  assert.equal(view.state.busy, true);
  assert.deepEqual(view.state.data, before);
  assert.equal(view.requests.length, 4);
  slow.resolve(new Response(null, { status: 503, headers: { "Retry-After": "45" } }));
  await view.tick();
  assert.deepEqual(view.state.data, before);
  assert.deepEqual(view.state.failures, ["BTC"]);
  assert.equal(view.state.canRetry, false);
  view.feed.retry();
  view.respond = respond;
  await view.tick(44_999);
  assert.equal(view.requests.length, 4);
  await view.tick(1);
  assert.equal(view.requests.length, 5);
  assert.equal(view.requests.at(-1).symbol, "BTC");
  assert.deepEqual(view.state.failures, []);
});

test("rollovers retain only aligned confirmed closes and fetch a four-bar tail", async (t) => {
  const view = setup(t, midnight - 1);
  view.select(["ETH"]);
  await view.tick();
  const before = view.state.data;
  const slow = Promise.withResolvers();
  const respond = view.respond;
  view.respond = () => slow.promise;
  await view.tick(1);
  assert.equal(view.requests.at(-1).limit, 4);
  const during = view.state.data.lines[0];
  assert.equal(view.state.data.times.at(-1), midnight / 1000);
  assert.deepEqual(during.prices, [...before.lines[0].prices.slice(1), null]);
  assert.equal(during.change, null);
  assert.equal(during.drawdown, null);
  slow.resolve(Response.json(candles(view.requests.at(-1))));
  await view.tick();
  assert.equal(view.state.data.lines[0].gaps, 0);
  assert.equal(view.state.data.lines[0].prices.at(-1), midnight / hour - 1);
  view.respond = respond;
  await view.tick(hour);
  assert.equal(view.state.data.lines[0].gaps, 0);
  assert.equal(view.state.data.lines[0].prices.at(-1), midnight / hour);
  assert.equal(view.requests.length, 3);
  assert.equal(view.requests.at(-1).limit, 4);
});

test("a late request cannot replace a newer period or a newly selected symbol", async (t) => {
  const view = setup(t, midnight - 1);
  const slow = Promise.withResolvers();
  const respond = view.respond;
  view.respond = () => slow.promise;
  view.select(["BTC", "ETH"]);
  await view.tick();
  view.select(["ETH"]);
  await view.tick();
  assert.equal(view.requests[0].signal.aborted, true);
  assert.equal(view.requests[1].signal.aborted, false);
  view.respond = respond;
  await view.tick(1);
  assert.equal(view.requests[1].signal.aborted, true);
  assert.equal(view.requests[2].limit, 720);
  const after = view.snapshot;
  slow.resolve(Response.json(candles(view.requests[1], midnight - 1)));
  await view.tick();
  assert.equal(view.snapshot, after);
  assert.equal(view.state.data.lines[0].symbol, "ETH");
  assert.equal(view.state.data.lines[0].gaps, 0);
});

test("a provisional or ambiguous close triggers selective, backed-off retries", async (t) => {
  const view = setup(t);
  const respond = view.respond;
  view.respond = (q) => {
    const body = candles(q);
    if (q.symbol === "ETH") {
      delete body.candles[2].closed;
      body.candles[3].closed = false;
      body.candles[7].closed = "true";
      body.candles.push({ ...body.candles[16], close: 2 });
    }
    return Response.json(body);
  };
  view.select(["BTC", "ETH"]);
  await view.tick();
  assert.deepEqual(
    view.state.data.lines.map((row) => row.gaps),
    [0, 4],
  );
  await view.tick(15_000);
  assert.equal(view.requests.length, 3);
  view.respond = respond;
  await view.tick(29_999);
  assert.equal(view.requests.length, 3);
  await view.tick(1);
  assert.equal(view.requests.length, 4);
  assert.equal(view.requests.at(-1).symbol, "ETH");
  assert.equal(view.state.data.lines[1].gaps, 0);
  await view.tick(300_000);
  assert.equal(view.requests.length, 4);
});

test("hidden and offline views pause requests and reconnect with the required history", async (t) => {
  const view = setup(t);
  view.select(["BTC"]);
  await view.tick();
  view.visibility(true);
  await view.tick(hour * 4);
  assert.equal(view.requests.length, 1);
  view.online(false);
  view.visibility(false);
  assert.equal(view.state.offline, true);
  assert.equal(view.state.data.lines[0].gaps, 4);
  view.online(true);
  await view.tick();
  assert.equal(view.requests.at(-1).limit, 720);
  assert.equal(view.state.offline, false);
  assert.equal(view.state.data.lines[0].gaps, 0);
  view.feed.stop();
  view.visibility(false);
  view.online(true);
  await view.tick(hour * 4);
  assert.equal(view.requests.length, 2);
});

test("an offline tab drops old returns at each UTC boundary without polling", async (t) => {
  const view = setup(t, midnight - 1);
  view.select(["BTC"]);
  await view.tick();
  view.online(false);
  await view.tick(1);
  assert.equal(view.requests.length, 1);
  assert.equal(view.state.data.times.at(-1), midnight / 1000);
  assert.equal(view.state.data.lines[0].change, null);
  assert.equal(view.state.data.lines[0].high, null);
  assert.equal(view.state.data.lines[0].gaps, 1);
  await view.tick(hour);
  assert.equal(view.requests.length, 1);
  assert.equal(view.state.data.lines[0].gaps, 2);
  view.online(true);
  await view.tick();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests.at(-1).limit, 720);
  assert.equal(view.state.data.lines[0].gaps, 0);
});

test("a provisional final close only needs a short retry, including at rollover", async (t) => {
  const view = setup(t);
  const respond = view.respond;
  const provisional = (q) => {
    const body = candles(q);
    body.candles.at(-2).closed = false;
    return Response.json(body);
  };
  view.respond = provisional;
  view.select(["ETH"]);
  await view.tick();
  assert.equal(view.state.data.lines[0].change, null);
  view.respond = respond;
  await view.tick(15_000);
  assert.equal(view.state.data.lines[0].gaps, 0);
  view.respond = provisional;
  await view.tick(hour - 15_000);
  assert.equal(view.state.data.lines[0].gaps, 1);
  view.respond = respond;
  await view.tick(15_000);
  assert.deepEqual(
    view.requests.map((q) => q.limit),
    [720, 4, 4, 4],
  );
  assert.equal(view.state.data.lines[0].gaps, 0);
});

test("a malformed or truncated refresh cannot erase a complete window", async (t) => {
  const view = setup(t);
  view.select(["ETH"]);
  await view.tick();
  const before = view.state.data;
  for (const patch of [
    { symbol: "BTC" },
    { interval: 15 },
    { candles: null },
    { candles: [candles(view.requests[0]).candles[0]] },
  ]) {
    view.respond = (q) => Response.json({ ...candles(q), ...patch });
    view.feed.refresh();
    await view.tick();
    assert.equal(view.state.busy, false);
    assert.deepEqual(view.state.data, before);
    assert.deepEqual(view.state.failures, ["ETH"]);
  }
});
