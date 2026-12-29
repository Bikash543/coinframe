import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./bybitPublic") return next(specifier + ".ts", context);
    if (specifier === "@/lib/bybitPublic") return next(new URL("../src/lib/bybitPublic.ts", import.meta.url).href, context);
    if (specifier === "@/lib/market" || specifier === "./market") return next(market, context);
    if (specifier === "@/lib/binancePublic")
      return next(new URL("../src/lib/binancePublic.ts", import.meta.url).href, context);
    if (specifier === "@/lib/signalWindow")
      return next(new URL("../src/lib/signalWindow.ts", import.meta.url).href, context);
    if (specifier === "@/lib/signalSources")
      return next(new URL("../src/lib/signalSources.ts", import.meta.url).href, context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});

const { bybitInterest } = await import("../src/lib/bybitPublic.ts");
const { preferredInterest } = await import("../src/lib/signalSources.ts");
const { GET } = await import("../src/app/api/signals/route.ts");
const { signalFeed } = await import("../src/features/signalFeed.ts");
hooks.deregister();

const minute = 60000;
const boundary = Date.UTC(2026, 11, 26, 6, 0, 0);
const end = boundary + 3000;
const response = (body, asOf = end) =>
  Response.json(body, { headers: { Date: new Date(asOf).toUTCString() } });
const binance = (pair = "BTCUSDT", times = [0, 5, 15, 60]) =>
  times.map((m) => ({
    symbol: pair,
    timestamp: boundary - m * minute,
    sumOpenInterest: m ? "100" : "120",
    sumOpenInterestValue: "30284",
  }));
const bybit = (pair = "BTCUSDT", times = [0, 5, 15, 60]) => ({
  retCode: 0,
  time: end,
  result: {
    category: "linear",
    symbol: pair,
    list: times.map((m) => ({
      timestamp: String(boundary - m * minute),
      openInterest: m ? "200" : "220",
      singleOpenInterest: m ? "100" : "110",
    })),
  },
});
const run = (symbol, part = "oi") =>
  GET(new Request("http://localhost/api/signals?symbol=" + symbol + "&part=" + part));

test("a fresh exact-boundary Binance contract wins without fetching fallback or dominance", async (t) => {
  t.mock.method(Date, "now", () => end);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    calls.push(input);
    return response(binance());
  });
  const [one, two] = await Promise.all([run("BTC"), run("BTC")]);
  const data = await one.json();
  assert.deepEqual(data, await two.json());
  assert.equal(data.oi.source, "Binance");
  assert.equal(data.oi.unit, "BTC");
  assert.equal(data.dominance, null);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("openInterestHist"));
  assert.ok(Math.abs(data.oi.change[5] - 20) < 1e-8);
  assert.equal((await run("NOCOIN")).status, 400);
  assert.equal((await run("BTC", "nonexistent")).status, 400);
});

test("Bybit takes over incomplete Binance data using one exchange for all three periods", async (t) => {
  t.mock.method(Date, "now", () => end);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    if (url.includes("fapi.binance.com")) return response(binance("ETHUSDT", [0, 5, 15]));
    return response(bybit("ETHUSDT"));
  });
  const row = await preferredInterest("ETH");
  assert.equal(row.source, "Bybit");
  assert.equal(row.unit, "ETH");
  assert.equal(row.value, 110);
  assert.ok(Object.values(row.change).every((n) => Math.abs(n - 10) < 1e-8));
  assert.equal(calls.length, 2);
});

test("a one-window scan can use exact Bybit 1h endpoints while the combined reading remains incomplete", async (t) => {
  t.mock.method(Date, "now", () => end);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("fapi.binance.com")) return response(binance("SOLUSDT", [0, 5, 15]));
    if (url.includes("bytick")) return response(bybit("SOLUSDT", [0, 60]));
    return response([]);
  });
  const all = await preferredInterest("SOL");
  const hour = await preferredInterest("SOL", 60);
  assert.equal(all.source, "Binance");
  assert.equal(all.change[60], null);
  assert.equal(hour.source, "Bybit");
  assert.equal(hour.change[5], null);
  assert.ok(hour.change[60] > 0);
});

test("contradictory Bybit counts, wrong symbols and the wrong minute cannot confirm interest", async (t) => {
  t.mock.method(Date, "now", () => end);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("fapi.binance.com")) return response(binance("BTCUSDT"));
    if (!url.includes("bytick")) return response([]);
    const out = bybit("XRPUSDT");
    out.result.list[0].openInterest = "100";
    out.result.list.push({ ...out.result.list[2], timestamp: String(boundary - 10) });
    return response(out);
  });
  const row = await preferredInterest("XRP");
  assert.equal(row?.change?.[5] ?? null, null);
  assert.equal(row?.change?.[15] ?? null, null);
  assert.equal(row?.change?.[60] ?? null, null);
});

test("no pre-close response or conflicting duplicate can silently confirm a new 5m window", async (t) => {
  t.mock.method(Date, "now", () => end);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("fapi.binance.com")) return response(binance("ADAUSDT"), boundary - 1);
    if (!url.includes("bytick")) return response([]);
    const out = bybit("ADAUSDT");
    out.result.list.push({ ...out.result.list[0], openInterest: "222", singleOpenInterest: "111" });
    return response(out);
  });
  const data = await preferredInterest("ADA");
  assert.ok(data && data.asOf < boundary);
  assert.equal(data.closedAt[5], null);
});

function candlesticks(n, now, symbol = "BTC") {
  const step = n * minute;
  const end = now - (now % step);
  return {
    symbol,
    source: "Binance",
    interval: n,
    candles: Array.from({ length: 120 }, (_, i) => ({
      time: (end - (119 - i) * step) / 1000,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 84,
      closed: i < 119,
    })),
  };
}

function bybitKlines(data, at) {
  const list = data.candles.map(b => [String(b.time * 1000), b.open, b.high, b.low, b.close, "150", "1650"]).reverse();
  return response({ retCode: 0, time: at, result: { category: "spot", symbol: data.symbol + "USDT", list } }, at);
}

test("an unresolved dominance request cannot delay completed price and OI analysis", async (t) => {
  t.mock.method(Date, "now", () => end);
  const late = Promise.withResolvers(),
    oi = Promise.withResolvers(),
    published = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("dominance")) return late.promise;
    if (url.includes("part=oi")) return oi.promise;
    const n = Number(new URL(url, "http://localhost").searchParams.get("interval"));
    return response(candlesticks(n, end));
  });
  const pending = signalFeed()("BTC", "Binance", new AbortController().signal, (r) => published.push(r));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(published.at(-1).loadingOI, true);
  assert.deepEqual(published.at(-1).waiting, []);
  const first = published.at(-1);
  oi.resolve(response({ symbol: "BTC", oi: { source: "Binance" } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(published.at(-1).loadingOI, false);
  assert.equal(published.at(-1).loadingDominance, true);
  assert.equal(first.context.oi, null);
  late.resolve(response({ dominance: { btc: 57, usdt: 6, asOf: end } }));
  await pending;
  assert.equal(published.at(-1).context.dominance.btc, 57);
  assert.equal(published.at(-1).loadingDominance, false);
});

test("only complete closed bars can be reused and only until their own next close", async (t) => {
  let now = end;
  t.mock.method(Date, "now", () => now);
  const periods = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("dominance")) return response({ dominance: { btc: 57, usdt: 6, asOf: now } });
    if (url.includes("part=oi") || url.includes("/open-interest?")) return response({ symbol: "BTC", oi: null });
    const n = Number(new URL(url, "http://localhost").searchParams.get("interval"));
    periods.push(n);
    const bars = candlesticks(n, now);
    if (n === 60) bars.candles[50].closed = false;
    return response(bars);
  });
  const cache = signalFeed(),
    states = [];
  const run = (force = false) =>
    cache("BTC", "Binance", new AbortController().signal, (r) => states.push(r), force);
  await run();
  now += 30000;
  await run();
  assert.deepEqual(periods, [5, 15, 60, 60]);
  assert.equal(states.at(-1).bars[0].length, 119);
  now += 5 * minute;
  await run();
  assert.deepEqual(periods.slice(4), [5, 60]);
  await run(true);
  assert.deepEqual(periods.slice(-3), [5, 15, 60]);
});

test("a symbol change, abort or UTC rollover discards late work", async (t) => {
  let now = end;
  t.mock.method(Date, "now", () => now);
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url) => {
    await pending.promise;
    return response(url.includes("candles") ? candlesticks(5, end, "ETH") : { symbol: "ETH", oi: {} });
  });
  const load = signalFeed();
  const first = new AbortController();
  const events = [];
  const one = load("BTC", "Binance", first.signal, (row) => events.push(row));
  const two = load("SOL", "Binance", new AbortController().signal, (row) => events.push(row));
  first.abort();
  now += 5 * minute;
  pending.resolve();
  await Promise.all([one, two]);
  assert.deepEqual(events, []);
  await load("BTC", "Binance", new AbortController().signal, (row) => events.push(row));
  assert.deepEqual(events.at(-1).bars, [[], [], []]);
  assert.equal(events.at(-1).context.oi, null);
});

test("a quick revisit reuses complete interest for its own coin and close only", async (t) => {
  let now = end,
    complete = true;
  const hits = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const params = new URL(url, "http://localhost").searchParams;
    const symbol = params.get("symbol");
    if (params.get("part") === "dominance")
      return response({ dominance: { btc: 57, usdt: 6, asOf: now } });
    if (params.get("part") === "oi") {
      hits.push(symbol);
      return response({
        symbol,
        oi: {
          closedAt: Object.fromEntries(
            [5, 15, 60].map((period) => [period, now - (now % (period * minute))]),
          ),
          change: { 5: 1, 15: 2, 60: complete ? 0 : null },
          source: "Binance",
          asOf: now,
        },
      });
    }
    return response(candlesticks(Number(params.get("interval")), now, symbol));
  });
  const cache = signalFeed(),
    states = [];
  const run = (symbol, force = false) =>
    cache(symbol, "Binance", new AbortController().signal, (r) => states.push(r), force);
  await run("BTC");
  await run("ETH");
  await run("BTC");
  assert.deepEqual(hits, ["BTC", "ETH"]);
  assert.equal(states.at(-1).context.oi.change[60], 0);
  now += 15000;
  await run("BTC");
  await run("BTC", true);
  assert.equal(hits.length, 4);
  now = boundary + 5 * minute - 1000;
  await run("BTC");
  now += 1100;
  complete = false;
  await run("BTC");
  await run("BTC");
  assert.equal(hits.length, 7);
});

test("Signal borrows a matching verified chart tail and excludes live prices", async (t) => {
  const { createChartCache } = await import("../src/lib/chartCache.ts");
  let now = end;
  t.mock.method(Date, "now", () => now);
  const cache = createChartCache();
  const chart = candlesticks(60, now).candles;
  chart.at(-1).close = 999;
  cache.put("Binance", "BTC", 60, chart, now);
  const incomplete = candlesticks(15, now).candles;
  incomplete[95].closed = false;
  cache.put("Binance", "BTC", 15, incomplete, now);
  cache.put("Bybit", "BTC", 5, candlesticks(5, now).candles, now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const params = new URL(url, "http://localhost").searchParams;
    const symbol = params.get("symbol");
    if (params.get("part") || url.includes("/open-interest?")) return response({ symbol, oi: null, dominance: null });
    const interval = Number(params.get("interval"));
    calls.push(interval);
    return response(candlesticks(interval, now, symbol));
  });
  const run = async (symbol = "BTC", force = false) => {
    calls.length = 0;
    let state;
    await signalFeed(cache.get)(
      symbol,
      "Binance",
      new AbortController().signal,
      (s) => {
        state = s;
      },
      force,
    );
    return state;
  };
  const ready = await run();
  assert.deepEqual(calls, [5, 15]);
  assert.equal(ready.bars[2].length, 119);
  assert.equal(ready.bars[2].at(-1).close, 11);
  assert.equal(ready.bars[2].at(-1).time * 1000, boundary - 60 * minute);
  await run("BTC", true);
  assert.deepEqual(calls, [5, 15, 60]);
  await run("ETH");
  assert.deepEqual(calls, [5, 15, 60]);
  now += 60 * minute;
  await run();
  assert.deepEqual(calls, [5, 15, 60]);
});

test("a normal Signal refresh fetches only four candles for a new interval and validates overlap before reuse", async (t) => {
  let now = end;
  let mode = "normal";
  const calls = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const params = new URL(url, "http://localhost").searchParams;
    if (params.get("part") || url.includes("/open-interest?")) return response({ symbol: "BTC", oi: null, dominance: null }, now);
    const direct = url.startsWith("https://data-api.binance.vision/");
    const n = direct ? Number.parseInt(params.get("interval"), 10) : Number(params.get("interval"));
    const limit = Number(params.get("limit"));
    const provider = direct ? "public" : url.includes("api.bytick.com") ? "Bybit" : params.get("source");
    calls.push(provider ? [n, limit, provider] : [n, limit]);
    const item = candlesticks(n, now);
    item.candles = item.candles.slice(-limit);
    if (n === 5 && mode === "change") item.candles.at(-3).volume = 245;
    if (n === 5 && mode === "offline") return new Response(null, { status: 503 });
    if (n === 5 && mode === "late") item.candles.at(-2).closed = false;
    return response(item, now);
  });
  const load = signalFeed();
  async function run(offset, force = false) {
    calls.length = 0;
    now = end + offset * 5 * minute;
    let state;
    await load(
      "BTC",
      "Binance",
      new AbortController().signal,
      (x) => {
        state = x;
      },
      force,
    );
    return state;
  }
  const initial = await run(0);
  assert.deepEqual(calls, [
    [5, 120],
    [15, 120],
    [60, 120],
  ]);
  assert.equal(initial.bars[0].length, 119);
  const refresh = await run(1);
  assert.deepEqual(calls, [[5, 4]]);
  assert.deepEqual(refresh.bars[0], candlesticks(5, now).candles.slice(0, -1));
  mode = "change";
  const repair = await run(2);
  assert.deepEqual(calls, [
    [5, 4],
    [5, 120],
  ]);
  assert.equal(repair.bars[0].at(-2).volume, 245);
  mode = "normal";
  await run(3, true);
  assert.deepEqual(calls, [
    [5, 120],
    [15, 120],
    [60, 120],
  ]);
  mode = "offline";
  const outage = await run(4);
  assert.deepEqual(calls, [[5, 4], [5, 4, "public"], [5, 120, "Bybit"], [5, 120, "Gate"]]);
  assert.deepEqual(outage.bars[0], []);
  mode = "normal";
  await run(4);
  assert.deepEqual(calls, [[5, 120]]);
  mode = "late";
  const incomplete = await run(5);
  assert.deepEqual(calls, [
    [5, 4],
    [5, 120],
    [5, 120, "Bybit"],
    [5, 120, "Gate"],
  ]);
  assert.deepEqual(incomplete.bars[0], []);
  mode = "normal";
  await run(5);
  assert.deepEqual(calls, [[5, 120]]);
  await run(8);
  assert.deepEqual(calls, [
    [5, 120],
    [15, 4],
  ]);
});

test("Signal recovers a dropped five-minute response with one coherent venue and returns to Binance", async (t) => {
  t.mock.method(Date, "now", () => end);
  const calls = [];
  let restored = false;
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "https://test.invalid/");
    const p = url.searchParams;
    if (p.get("part") || url.pathname.endsWith("/open-interest")) return response({ symbol: "BTC" });
    const source = url.hostname === "api.bytick.com" ? "Bybit" : p.get("source") || "Binance";
    const n = Number(p.get("interval"));
    calls.push([source, n]);
    if (!restored && source === "Binance" && n === 5)
      return new Response(null, { status: 503, headers: { "Retry-After": "60" } });
    const bars = candlesticks(n, end);
    if (source === "Bybit") return bybitKlines(bars, end);
    bars.source = source;
    for (const b of bars.candles) b.volume = 100;
    return response(bars);
  });
  const load = signalFeed();
  const states = [];
  const run = () => load("BTC", "Binance", new AbortController().signal, (state) => states.push(state));
  await run();
  assert.deepEqual(calls, [
    ["Binance", 5], ["Binance", 15], ["Binance", 60],
    ["Bybit", 5], ["Bybit", 15], ["Bybit", 60],
  ]);
  assert.equal(states.at(-1).spotSource, "Bybit");
  assert.deepEqual(states.at(-1).waiting, []);
  assert.ok(states.at(-1).bars.every((rows) => rows.length === 119));
  for (const state of states)
    assert.ok(state.bars.flat().every((bar) => bar.closed && bar.volume === (state.spotSource === "Bybit" ? 150 : 100)));
  restored = true;
  calls.length = 0;
  await run();
  assert.deepEqual(calls, [["Binance", 5]]);
  assert.equal(states.at(-1).spotSource, "Binance");
  assert.ok(states.at(-1).bars.every((rows) => rows.length === 119));
});

test("a partial backup or a mismatched source cannot fill a missing Signal window", async (t) => {
  t.mock.method(Date, "now", () => end);
  t.mock.method(globalThis, "fetch", async (path) => {
    const p = new URL(path, "https://test.invalid/").searchParams;
    if (p.get("part") || path.includes("/open-interest")) return response({ symbol: "BTC" });
    const source = path.includes("api.bytick.com") ? "Bybit" : p.get("source") || "Binance";
    const n = Number(p.get("interval"));
    const item = candlesticks(n, end);
    if (source === "Binance" && n === 15) return new Response(null, { status: 429 });
    if (source === "Bybit") {
      if (n === 5) item.candles.splice(50, 1);
      return bybitKlines(item, end);
    }
    // The Gate request gets a mismatched, untrusted response.
    return response(item);
  });
  let result;
  await signalFeed()("BTC", "Binance", new AbortController().signal, (state) => { result = state; });
  assert.equal(result.spotSource, "Binance");
  assert.deepEqual(result.bars.map((list) => list.length), [119, 0, 119]);
});

test("a just-closed interest sample can refresh on the next retry instead of staying empty for 45s", async t => {
  let now = end;
  let primary = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("fapi.binance.com")) {
      primary++;
      return response(binance("LINKUSDT", primary > 1 ? [0, 5, 15, 60] : [5, 15, 60]), now);
    }
    return response([], now);
  });
  assert.equal((await preferredInterest("LINK")).closedAt[5], null);
  now += 3000;
  assert.equal((await preferredInterest("LINK")).closedAt[5], null);
  assert.equal(primary, 1);
  now += 3000;
  const fresh = await preferredInterest("LINK");
  assert.equal(fresh.closedAt[5], boundary);
  assert.equal(fresh.source, "Binance");
  assert.equal(primary, 2);
});

test("Signal handles Bybit lot rounding at exact closes but rejects contradictory or unscaled contracts", async (t) => {
  t.mock.method(Date, "now", () => end);
  const calls = [];
  let inconsistent = false;
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "https://example.test");
    const p = url.searchParams;
    if (p.get("part")) return response({ symbol: "BTC", oi: null, dominance: null });
    if (url.pathname === "/v5/market/open-interest") {
      calls.push(url.host);
      const data = bybit(p.get("symbol"));
      const row = data.result.list[0];
      row.openInterest = "65940.07100000";
      row.singleOpenInterest = inconsistent ? "32970.037" : "32970.036";
      return response(data);
    }
    return response(candlesticks(Number(p.get("interval")), end));
  });
  const gather = async () => {
    let state;
    await signalFeed()("BTC", "Binance", new AbortController().signal, (s) => {
      state = s;
    });
    return state.context.oi;
  };
  const first = await gather();
  assert.equal(first.source, "Bybit");
  assert.equal(first.contract, "BTCUSDT");
  assert.equal(first.value, 65940.071 / 2);
  assert.deepEqual(Object.values(first.closedAt), [boundary, boundary, boundary]);
  inconsistent = true;
  const second = await gather();
  assert.ok(!second || Object.values(second.closedAt).every((c) => c === null));
  assert.equal(await bybitInterest("SHIB", new AbortController().signal), null);
  assert.deepEqual(calls, ["api.bytick.com", "api.bytick.com"]);
});

test("a slow regional open interest response cannot hold up a complete browser feed or replace it later", async (t) => {
  t.mock.method(Date, "now", () => end);
  const late = Promise.withResolvers();
  let request;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const url = new URL(path, "https://test.invalid");
    if (url.searchParams.get("part") === "oi") {
      request = init.signal;
      return late.promise;
    }
    if (url.pathname === "/v5/market/open-interest") return response(bybit());
    if (url.searchParams.get("part") === "dominance") return response({ dominance: null });
    return response(candlesticks(Number(url.searchParams.get("interval")), end));
  });
  const events = [];
  try {
    await signalFeed()("BTC", "Binance", new AbortController().signal, (s) => events.push(s));
    assert.equal(events.at(-1).context.oi?.source, "Bybit");
    assert.equal(events.at(-1).loadingOI, false);
    assert.equal(request.aborted, true);
  } finally {
    late.resolve(response({ symbol: "BTC", oi: { source: "Gate" } }));
  }
  await new Promise((r) => setImmediate(r));
  assert.equal(events.at(-1).context.oi?.source, "Bybit");
});

test("Bybit can truncate the two-sided total by one unit in the eighth decimal at a lot boundary", async (t) => {
  t.mock.method(Date, "now", () => end);
  const samples = [
    ["BTC", "66043.94899999", "33021.975", "66043.94899998"],
    ["YFI", "337.75529999", "168.8777", "337.75529998"],
  ];
  let total;
  let single;
  t.mock.method(globalThis, "fetch", async (path) => {
    const data = bybit(new URL(path).searchParams.get("symbol"));
    data.result.list[0].openInterest = total;
    data.result.list[0].singleOpenInterest = single;
    return response(data);
  });
  for (const [symbol, raw, side, conflicting] of samples) {
    total = raw;
    single = side;
    const oi = await bybitInterest(symbol, new AbortController().signal);
    assert.deepEqual(Object.values(oi.closedAt), [boundary, boundary, boundary], symbol);
    assert.equal(oi.value, Number(raw) / 2);
    total = conflicting;
    const invalid = await bybitInterest(symbol, new AbortController().signal);
    assert.ok(!invalid || Object.values(invalid.closedAt).every((c) => c === null), symbol);
  }
});

test("ASTR uses reviewed Bybit perpetual interest without opening a nonexistent Bybit spot market", async (t) => {
  t.mock.method(Date, "now", () => end);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "https://example.test");
    const params = url.searchParams;
    if (params.get("part") === "dominance") return response({ dominance: null });
    if (params.get("part") === "oi")
      return response({
        symbol: "ASTR",
        oi: {
          source: "Gate",
          contract: "ASTR_USDT",
          closedAt: { 5: null, 15: null, 60: boundary },
          change: { 5: null, 15: null, 60: 0.1 },
        },
      });
    if (url.hostname === "api.bytick.com") {
      calls.push([url.pathname, params.get("category"), params.get("symbol")]);
      return response(bybit("ASTRUSDT"));
    }
    return response(candlesticks(Number(params.get("interval")), end, "ASTR"));
  });
  const states = [];
  await signalFeed()("ASTR", "Binance", new AbortController().signal, (row) => states.push(row));
  const data = states.at(-1);
  assert.equal(data.spotSource, "Binance");
  assert.equal(data.context.oi.source, "Bybit");
  assert.equal(data.context.oi.contract, "ASTRUSDT");
  assert.deepEqual(
    data.bars.map((rows) => rows.length),
    [119, 119, 119],
  );
  assert.deepEqual(Object.values(data.context.oi.closedAt), [boundary, boundary, boundary]);
  assert.deepEqual(calls, [["/v5/market/open-interest", "linear", "ASTRUSDT"]]);
});

test("Bybit eligibility requires reviewed unscaled contracts and their exact identity", async (t) => {
  t.mock.method(Date, "now", () => end);
  const { bybitContract } = await import("../src/lib/interest.ts");
  const { SYMBOLS, listed } = await import(market);
  const valid = SYMBOLS.filter(bybitContract);
  assert.equal(valid.length, 199);
  assert.deepEqual(
    valid.filter((s) => !listed(s, "Bybit")),
    ["ASTR"],
  );
  const ids = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const name = new URL(path).searchParams.get("symbol");
    ids.push(name);
    return response(bybit(name === "ASTRUSDT" ? "ASTERUSDT" : name));
  });
  const signal = new AbortController().signal;
  for (const symbol of ["SHIB", "PEPE", "LIT", "INVALID", "ASTRUSDT", "ASTR&limit=200", "ASTR"])
    assert.equal(await bybitInterest(symbol, signal), null);
  for (const symbol of ["WLD", "BNB", "ASTER"])
    assert.equal((await bybitInterest(symbol, signal)).contract, symbol + "USDT");
  assert.deepEqual(ids, ["ASTRUSDT", "WLDUSDT", "BNBUSDT", "ASTERUSDT"]);
});
