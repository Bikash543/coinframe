import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { outcomeKey } from "../src/features/signalOutcomes.ts";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./signalOutcomes") return next("./signalOutcomes.ts", context);
    if (specifier === "@/lib/market") return next(market, context);
    if (context.parentURL === market && specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    return next(specifier, context);
  },
});
const { startOutcomeRefresh } = await import("../src/features/outcomeRefresh.ts");
hooks.deregister();

const end = Date.UTC(2026, 11, 1);
const row = (symbol, age = 4, minutes = 5) => ({
  symbol, minutes, closedAt: end - age * minutes * 60_000, side: "up", bps: null,
});

function history(url) {
  const query = new URL(url, "https://coinframe.invalid").searchParams;
  const interval = Number(query.get("interval"));
  const step = interval * 60;
  const current = Math.floor(Date.now() / 1000 / step) * step;
  const candles = Array.from({ length: 120 }, (_, i) => ({
    time: current + (i - 119) * step, open: 100, high: 102, low: 99, close: 101,
    volume: 10, closed: i < 119,
  }));
  return { symbol: query.get("symbol"), interval, candles };
}

function watch(t, rows, hidden = false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: end });
  const state = {
    rows, writes: 0, changes: 0, requests: [], statuses: [],
    respond: (url) => Response.json(history(url)),
    async advance(ms = 1) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    visibility(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    storage(key) {
      window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    },
  };
  globalThis.document = Object.assign(new EventTarget(), { hidden });
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key) => key === outcomeKey ? JSON.stringify(state.rows) : null,
      setItem(key, raw) {
        assert.equal(key, outcomeKey);
        state.rows = JSON.parse(raw);
        state.writes++;
      },
    },
  });
  window.addEventListener("coinframe:outcomes", () => state.changes++);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    state.requests.push({ url, options });
    return state.respond(url);
  });
  const controller = startOutcomeRefresh((status) => state.statuses.push(status));
  t.after(() => {
    controller.stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  return Object.assign(state, controller);
}

test("groups due legacy and current rows, never records a signal or requests unsupported markets", async (t) => {
  const samples = [
    row("BTC", 120), { ...row("BTC"), side: "down", version: 2, status: "pending", observedAt: row("BTC").closedAt },
    row("BTC", 4, 60), row("ETH", 4, 15), row("SOL", 3), row("NOSUCHMARKET"),
    { ...row("XRP"), bps: 3 }, row("DOT", 121),
  ];
  const view = watch(t, samples);
  await view.advance();
  assert.deepEqual(view.requests.map(({ url }) => url), [
    "/api/markets?kind=candles&symbol=BTC&interval=5&limit=120",
    "/api/markets?kind=candles&symbol=ETH&interval=15&limit=120",
    "/api/markets?kind=candles&symbol=BTC&interval=60&limit=120",
  ]);
  assert.ok(view.requests.every(({ options }) => (options.method ?? "GET") === "GET"));
  assert.equal(view.rows.length, samples.length);
  assert.deepEqual(view.rows.slice(0, 4).map((s) => Math.round(s.bps)), [100, -100, 100, 100]);
  assert.equal(view.rows[1].observedAt, samples[1].observedAt);
  assert.deepEqual(view.rows.slice(4, 7), samples.slice(4, 7));
  assert.deepEqual(view.rows[7], { ...samples[7], status: "expired", expiryReason: "history-window" });
  assert.equal(view.changes, view.writes);
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 0 });
  await view.advance(300_000 - 1);
  assert.equal(view.requests.length, 4);
  assert.equal(view.rows[4].status, "completed");
});

test("keeps unavailable history pending through interval 120 and expires it without another request", async (t) => {
  const view = watch(t, [row("BTC", 120)]);
  view.respond = () => new Response(null, { status: 503 });
  await view.advance(299_999);
  assert.equal(view.writes, 0);
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 1 });
  await view.advance(1);
  assert.equal(view.requests.length, 1);
  assert.equal(view.rows[0].status, "expired");
  assert.equal(view.rows[0].bps, null);
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 0 });
});

test("scores the last eligible close immediately even while another market is slow", async (t) => {
  const view = watch(t, [row("BTC", 120), row("ETH")]);
  const slow = Promise.withResolvers();
  view.respond = (url) => url.includes("ETH") ? slow.promise : Response.json(history(url));
  await view.advance(299_999);
  assert.equal(view.rows[0].status, "completed");
  assert.equal(view.rows[1].bps, null);
  await view.advance(1);
  slow.resolve(Response.json(history(view.requests[1].url)));
  await view.advance();
  assert.deepEqual(view.rows.map((s) => s.status), ["completed", "completed"]);
});

test("retries mismatched and provisional snapshots with backoff, and supports manual recovery", async (t) => {
  const view = watch(t, [row("BTC")]);
  view.respond = (url) => Response.json({ ...history(url), symbol: "ETH" });
  await view.advance();
  await view.advance(14_999);
  assert.equal(view.requests.length, 1);
  view.respond = (url) => {
    const result = history(url);
    result.candles.at(-2).closed = false;
    return Response.json(result);
  };
  await view.advance(1);
  await view.advance(29_999);
  assert.equal(view.requests.length, 2);
  assert.equal(view.changes, 0);
  view.respond = (url) => Response.json(history(url));
  view.refresh();
  await view.advance();
  assert.equal(view.rows[0].status, "completed");
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 0 });
});

test("preserves concurrent additions and never resurrects cleared storage", async (t) => {
  const view = watch(t, [row("BTC")]);
  let pending = Promise.withResolvers();
  view.respond = () => pending.promise;
  await view.advance();
  view.rows.push(row("ETH", 0));
  view.storage(outcomeKey);
  pending.resolve(Response.json(history(view.requests[0].url)));
  await view.advance();
  assert.equal(view.rows[0].status, "completed");
  assert.deepEqual(view.rows[1], row("ETH", 0));
  pending = Promise.withResolvers();
  view.rows.push(row("SOL"));
  view.storage(outcomeKey);
  await view.advance();
  view.rows = [];
  view.storage(null);
  pending.resolve(Response.json(history(view.requests[1].url)));
  await view.advance();
  assert.deepEqual(view.rows, []);
  assert.equal(view.changes, 1);
});

test("caps concurrency and work per pass, pauses hidden tabs and aborts on cleanup", async (t) => {
  const view = watch(t, ["BTC", "ETH", "SOL", "DOT", "ADA", "LINK", "XRP", "LTC"].map((s) => row(s)), true);
  await view.advance();
  assert.equal(view.requests.length, 0);
  const pending = Promise.withResolvers();
  view.respond = () => pending.promise;
  view.visibility(false);
  await view.advance();
  assert.equal(view.requests.length, 2);
  view.visibility(true);
  assert.ok(view.requests.every(({ options }) => options.signal.aborted));
  pending.resolve(Response.json(history(view.requests[0].url)));
  await view.advance();
  assert.equal(view.writes, 0);
  view.respond = (url) => Response.json(history(url));
  view.visibility(false);
  await view.advance();
  assert.equal(view.requests.length, 8);
  assert.equal(view.rows.filter((s) => s.status === "completed").length, 6);
  const last = Promise.withResolvers();
  view.respond = () => last.promise;
  await view.advance(10_000);
  assert.equal(view.requests.length, 10);
  view.stop();
  assert.ok(view.requests.slice(-2).every(({ options }) => options.signal.aborted));
  last.resolve(Response.json(history(view.requests.at(-1).url)));
  view.storage(outcomeKey);
  await view.advance(60_000);
  assert.equal(view.requests.length, 10);
  assert.equal(view.rows.filter((s) => s.status === "completed").length, 6);
});

test("storage failures are recoverable and cannot announce an unsaved result", async (t) => {
  const view = watch(t, [row("BTC")]);
  const store = window.localStorage;
  const blocked = () => { throw new Error("Storage unavailable"); };
  window.localStorage = { getItem: blocked };
  await view.advance();
  assert.equal(view.requests.length, 0);
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 1 });
  window.localStorage = { ...store, setItem: blocked };
  view.refresh();
  await view.advance();
  assert.equal(view.changes, 0);
  assert.deepEqual(view.statuses.at(-1), { busy: false, failed: 1 });
  window.localStorage = store;
  view.refresh();
  await view.advance();
  assert.equal(view.changes, 1);
  assert.equal(view.rows[0].status, "completed");
});
