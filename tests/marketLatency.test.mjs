import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (["./binancePublic", "./bybitPublic"].includes(specifier)) return next(specifier + ".ts", context);
    if (specifier === "@/lib/market" || specifier === "./market") return next(market, context);
    if (specifier === "@/lib/signalSources")
      return next(new URL("../src/lib/signalSources.ts", import.meta.url).href, context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});

const { preferredSpot, sourceTicker, listed, venue, validSpot, SYMBOLS } = await import(market);
const { spotBook, spotSnapshots, bybitStream } = await import("../src/lib/spotFeed.ts");
const { tickers, candles } = await import("../src/app/api/markets/feed.ts");
const { createCurrentPrice } = await import("../src/lib/currentPrice.ts");
const { createChartCache } = await import("../src/lib/chartCache.ts");
const { priorityFeed } = await import("../src/lib/priorityFeed.mjs");
const { bybitInterest, bybitTickers, bybitCandles } = await import("../src/lib/bybitPublic.ts");
const { publicCandles, requestCandles } = await import("../src/lib/binancePublic.ts");
hooks.deregister();

const end = Date.UTC(2026, 11, 24, 12, 0, 1);
const quote = (source, price = 100, ms = 0) => ({
  source,
  symbol: "BTC",
  price,
  change: 1,
  volume: 50000,
  high: 112,
  low: 91,
  asOf: end - ms,
});
const snapshot = (rows, at = end) =>
  Response.json(rows, { headers: { Date: new Date(at).toUTCString() } });
const binance = (symbol = "BTC", at = end) => ({
  symbol: symbol + "USDT",
  lastPrice: "100",
  openPrice: "80",
  quoteVolume: "20450",
  highPrice: "108",
  lowPrice: "79",
  closeTime: at,
});
const bybit = (symbol = "BTC") => ({
  symbol: symbol + "USDT",
  lastPrice: "100",
  price24hPcnt: "0.25",
  turnover24h: "20450",
  highPrice24h: "108",
  lowPrice24h: "79",
});
const gate = (symbol = "BTC") => ({
  currency_pair: symbol + "_USDT",
  last: "100",
  change_percentage: "25",
  quote_volume: "20450",
  high_24h: "108",
  low_24h: "79",
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("active venue mapping keeps ambiguous and archived-only ticker aliases separate", () => {
  assert.equal(SYMBOLS.length, 500);
  assert.equal(venue("BTC"), "Binance");
  assert.equal(venue("MOVR"), "Gate");
  assert.equal(listed("MOVR", "Binance"), false);
  assert.equal(listed("BTC", "Bybit"), true);
  assert.equal(listed("INIT", "Bybit") && listed("INIT", "Gate"), false);
  assert.equal(listed("USD", "Bybit"), false);
});

test("all three 24h feeds yield percentages and quote volume in the same units", () => {
  for (const [source, raw] of [
    ["Binance", binance()],
    ["Bybit", bybit()],
    ["Gate", gate()],
  ]) {
    const row = sourceTicker(source, raw, end);
    assert.deepEqual(row, { ...quote(source), change: 25, volume: 20450, high: 108, low: 79 });
    assert.ok(validSpot(row, source, end));
    assert.equal(validSpot({ ...row, statsAsOf: end + 1 }, source, end), false);
    assert.equal(validSpot({ ...row, asOf: end - 90001 }, source, end), false);
    assert.equal(validSpot({ ...row, asOf: end + 5001 }, source, end), false);
    assert.equal(validSpot({ ...row, price: 0 }, source, end), false);
  }
  assert.equal(sourceTicker("Binance", { ...binance(), openPrice: "0" }, end), null);
  assert.equal(sourceTicker("Bybit", { ...bybit(), price24hPcnt: "" }, end), null);
  assert.equal(sourceTicker("Bybit", { ...bybit(), symbol: "BTCUSDC" }, end), null);
  assert.equal(sourceTicker("Gate", { ...gate(), currency_pair: "BTC_USD" }, end), null);
});

test("priority is by freshness then Binance, Bybit and Gate, never fastest arrival or an outlier", () => {
  const first = quote("Binance", 100, 14000),
    second = quote("Bybit", 101, 1200),
    third = quote("Gate", 102);
  assert.equal(preferredSpot(end, first, second, third), first);
  assert.equal(preferredSpot(end + 2000, first, second, third), second);
  assert.equal(preferredSpot(end + 2000, first, quote("Bybit", 10), third), third);
  assert.equal(preferredSpot(end + 2000, undefined, second, quote("Gate", 10)), second);
  assert.equal(preferredSpot(end + 30000, first, second, third), third);
  assert.equal(preferredSpot(end + 91000, first, second, third), undefined);
  const book = spotBook();
  assert.equal(book.put("Bybit", second, end, true), true);
  assert.equal(book.put("Bybit", quote("Bybit", 95, 2500), end), false);
  assert.equal(book.put("Gate", second, end), false);
  assert.equal(book.choose("BTC", first, end), first);
  assert.equal(book.choose("BTC", first, end + 2000), second);
  assert.equal(book.streaming(second, end), true);
  assert.equal(book.streaming(second, end + 10000), false);
  assert.equal(book.choose("ETH", undefined, end), undefined);
});

test("market requests share a single filtered MINI response and stay within the catalog", async (t) => {
  t.mock.method(Date, "now", () => end);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    calls++;
    const url = new URL(input);
    assert.equal(url.searchParams.get("type"), "MINI");
    assert.deepEqual(
      JSON.parse(url.searchParams.get("symbols")),
      SYMBOLS.filter((s) => venue(s) === "Binance").map((s) => s + "USDT"),
    );
    return snapshot([binance(), binance("ETH", end - 99000), binance("INVALID"), binance("MOVR")]);
  });
  const results = await Promise.all([tickers("Binance"), tickers("Binance"), tickers("Binance")]);
  assert.equal(calls, 1);
  assert.equal(results[0].length, 1);
  assert.equal(results[0][0].change, 25);
  assert.deepEqual(await tickers("Binance"), results[0]);
  assert.equal(calls, 1);
});

test("home only needs four pairs and immediately accepts a complete primary response", async (t) => {
  const at = end + 7000;
  t.mock.method(Date, "now", () => at);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const symbols = JSON.parse(new URL(input).searchParams.get("symbols"));
    calls.push(symbols);
    return snapshot(
      symbols.map((pair) => binance(pair.slice(0, -4), at)),
      at,
    );
  });
  const result = await tickers(undefined, false, true);
  assert.equal(result.length, 4);
  assert.deepEqual(calls, [["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"]]);
});

test("a 429 stops the entire venue through Retry-After without trying a second host", async (t) => {
  let now = end + 20000;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return calls === 1
      ? new Response(null, { status: 429, headers: { "Retry-After": "13" } })
      : snapshot([binance("BTC", now)], now);
  });
  await assert.rejects(tickers("Binance"));
  now += 12999;
  await assert.rejects(tickers("Binance"));
  assert.equal(calls, 1);
  now++;
  assert.equal((await tickers("Binance")).length, 1);
  assert.equal(calls, 2);
});

test("a delisted pair cannot break every market, and transport fallback is bounded", async (t) => {
  let now = end + 50000;
  t.mock.method(Date, "now", () => now);
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(new URL(url));
    if (urls.length === 1) throw Error("transport");
    if (urls.length === 2) return new Response(null, { status: 400 });
    return snapshot([binance("BTC", now)], now);
  });
  assert.equal((await tickers("Binance")).length, 1);
  assert.equal(urls.length, 3);
  assert.notEqual(urls[0].host, urls[1].host);
  assert.equal(urls[2].search, "?type=MINI");
  now += 11000;
  await tickers("Binance");
  assert.equal(urls[3].search, "?type=MINI");
});

test("a cold Bybit chart reverses its list, validates source and reuses the long series for updates", async (t) => {
  const at = end + 120000;
  const step = 300000;
  const start = Math.floor(at / step) * step;
  t.mock.method(Date, "now", () => at);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    assert.equal(new URL(url).searchParams.get("symbol"), "BTCUSDT");
    const list = Array.from({ length: 120 }, (_, i) => [
      String(start - step * i),
      "10",
      "13",
      "8",
      "11",
      "2",
      "22",
    ]);
    return snapshot({ retCode: 0, time: at, result: { category: "spot", symbol: "BTCUSDT", list } }, at);
  });
  const full = await candles("BTC", 5, 120, "Bybit");
  assert.equal(full.length, 120);
  assert.equal(full[0].time, (start - step * 119) / 1000);
  assert.deepEqual(
    full.slice(-2).map((row) => row.closed),
    [true, false],
  );
  assert.deepEqual(await candles("BTC", 5, 4, "Bybit"), full.slice(-4));
  assert.equal(calls, 1);
  assert.deepEqual(await candles("UNKNOWN", 5, 120, "Bybit"), []);
  assert.equal(calls, 1);
});

test("one stalled preferred feed does not block fallback or trigger redundant third requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const invoked = [];
  const sources = [
    () => {
      invoked.push("primary");
      return new Promise(() => {});
    },
    async () => {
      invoked.push("second");
      return "ok";
    },
    async () => {
      invoked.push("last");
      return "last";
    },
  ];
  const pending = priorityFeed(sources, (items) => items.find(Boolean) ?? null, Boolean, 400, 2000);
  await settle();
  assert.deepEqual(invoked, ["primary"]);
  t.mock.timers.tick(400);
  assert.equal(await pending, "ok");
  t.mock.timers.tick(4000);
  assert.deepEqual(invoked, ["primary", "second"]);
});

test("a slowed primary response does not delay snapshot publication and stop cancels late arrivals", async (t) => {
  let now = end;
  t.mock.method(Date, "now", () => now);
  const controller = new AbortController(),
    received = [],
    calls = [];
  const hold = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "http://example.test");
    const source = url.searchParams.get("source");
    calls.push(source);
    if (url.hostname === "api.bytick.com") {
      return snapshot({ retCode: 0, time: now, result: { category: "spot", list: [bybit(), bybit("INVALID")] } });
    }
    if (source === "Binance") await hold.promise;
    if (source === "Gate") return new Response(null, { status: 429, headers: { "retry-after": "90" } });
    return snapshot({ tickers: [quote(source), quote("Binance", 42, 91000)] });
  });
  const feed = spotSnapshots(
    (source, items) => received.push([source, items.length]),
    controller.signal,
  );
  feed.start();
  feed.start();
  await settle();
  assert.deepEqual(received, [["Bybit", 1]]);
  assert.equal(calls.length, 3);
  now += 15000;
  feed.update(now, false, false, false, "BTC");
  await settle();
  assert.equal(calls.filter((s) => s === "Gate").length, 1);
  assert.equal(calls.filter((s) => s === "Binance").length, 1);
  controller.abort();
  hold.resolve();
  await settle();
  assert.equal(
    received.some(([source]) => source === "Binance"),
    false,
  );
});

test("Bybit backup subscribes only eligible groups of ten and ignores stale or unsolicited ticks", (t) => {
  t.mock.method(Date, "now", () => end);
  const previous = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = previous;
  });
  const sockets = [];
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    messages = [];
    constructor() {
      sockets.push(this);
    }
    send(payload) {
      this.messages.push(JSON.parse(payload));
    }
    close() {
      this.onclose?.();
    }
  };
  const rows = [];
  const channel = bybitStream((row) => rows.push(row));
  const desired = SYMBOLS.filter((s) => listed(s, "Bybit")).slice(0, 22);
  channel.update([...desired, "INVALID"], end);
  const [socket] = sockets;
  socket.onopen();
  assert.deepEqual(
    socket.messages.map((m) => m.args.length),
    [10, 10, 2],
  );
  channel.update(desired, end + 500);
  assert.equal(socket.messages.length, 3);
  const tick = { topic: "tickers.BTCUSDT", type: "snapshot", ts: end, data: bybit() };
  for (const item of [{ ...tick, ts: end - 12000 }, { ...tick, topic: "tickers.ETHUSDT" }, tick, tick, {...tick,ts:end-100}])
    socket.onmessage({ data: JSON.stringify(item) });
  assert.equal(rows.length, 1);
  channel.close();
  socket.onmessage({ data: JSON.stringify(tick) });
  assert.equal(rows.length, 1);
});

test("the chart header batches prints per frame without leaking across symbols or venues", (t) => {
  const scheduled = new Map();
  let seq = 0,
    notified = 0;
  Object.assign(globalThis, {
    document: { hidden: false },
    requestAnimationFrame: (cb) => {
      scheduled.set(++seq, cb);
      return seq;
    },
    cancelAnimationFrame: (id) => scheduled.delete(id),
  });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const feed = createCurrentPrice();
  const stop = feed.subscribe(() => notified++);
  feed.put("Binance", quote("Binance", 99, 2));
  feed.put("Binance", quote("Binance", 101));
  feed.put("Binance", quote("Binance", 105, 1));
  feed.put("Bybit", quote("Bybit", 100));
  assert.equal(scheduled.size, 1);
  assert.equal(feed.get("Binance", "BTC").price, 101);
  assert.equal(feed.get("Bybit", "BTC").price, 100);
  assert.equal(feed.get("Binance", "ETH"), null);
  scheduled.get(1)();
  scheduled.clear();
  assert.equal(notified, 1);
  feed.put("Binance", quote("Binance", 102));
  feed.reset();
  assert.equal(feed.get("Binance", "BTC"), null);
  assert.equal(scheduled.size, 0);
  stop();
});

test("warm charts are per-venue and expire on age, eviction or a new candle boundary", () => {
  const cache = createChartCache(2);
  const rows = Array.from({ length: 8 }, (_, i) => ({
    time: (end - 1000) / 1000 - (7 - i) * 300,
    close: 10,
  }));
  cache.put("Binance", "BTC", 5, rows, end);
  assert.equal(cache.get("Bybit", "BTC", 5, end), undefined);
  assert.equal(cache.get("Binance", "ETH", 5, end), undefined);
  assert.equal(cache.get("Binance", "BTC", 5, end + 100).length, 8);
  cache.put("Binance", "ETH", 5, rows, end);
  cache.put("Bybit", "BTC", 5, rows, end);
  assert.equal(cache.get("Binance", "BTC", 5, end), undefined);
  assert.equal(cache.get("Bybit", "BTC", 5, end + 45001), undefined);
  cache.put("Binance", "SOL", 5, rows, end + 290000);
  assert.equal(cache.get("Binance", "SOL", 5, end + 299000), undefined);
});

test("a chart survives a brief exchange switch while unrelated symbols load independently", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: end });
  const cache = createChartCache(2);
  const hold = Promise.withResolvers();
  const first = new AbortController();
  const second = new AbortController();
  const rows = Array.from({ length: 12 }, (_, i) => ({
    time: (end - 1000) / 1000 - (11 - i) * 300,
    close: 10,
  }));
  const active = [];
  function fetchChart(signal) {
    active.push(signal);
    return hold.promise;
  }
  const a = cache.load("Binance", "BTC", 5, first.signal, fetchChart);
  first.abort();
  t.mock.timers.tick(700);
  const b = cache.load("Binance", "BTC", 5, second.signal, fetchChart);
  const alternate = cache.load("Bybit", "BTC", 5, second.signal, fetchChart);
  t.mock.timers.tick(1200);
  assert.equal(active.length, 2);
  assert.equal(active[0].aborted, false);
  hold.resolve(rows);
  assert.deepEqual(await Promise.all([a, b, alternate]), [rows, rows, rows]);
  assert.equal(cache.recent("Binance", "BTC", 5, Date.now()), true);
  assert.equal(cache.recent("Bybit", "BTC", 5, Date.now()), true);
  assert.equal(cache.recent("Binance", "ETH", 5, Date.now()), false);
  t.mock.timers.tick(4000);
  assert.equal(cache.recent("Binance", "BTC", 5, Date.now()), false);
  assert.equal(cache.get("Binance", "BTC", 5, Date.now()).length, 12);
});

test("abandoned chart requests are cancelled and late results can't replace a new selection", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: end });
  const cache = createChartCache();
  const hold = Promise.withResolvers();
  const first = new AbortController();
  const second = new AbortController();
  const rows = Array.from({ length: 12 }, (_, i) => ({
    time: (end - 1000) / 1000 - (11 - i) * 300,
    close: 10,
  }));
  let request;
  const a = cache.load("Binance", "BTC", 5, first.signal, (signal) => {
    request = signal;
    return hold.promise;
  });
  first.abort();
  t.mock.timers.tick(2000);
  assert.equal(request.aborted, true);
  await cache.load("Binance", "BTC", 5, second.signal, async () => rows);
  hold.resolve(rows.map((r) => ({ ...r, close: 12 })));
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(cache.get("Binance", "BTC", 5, Date.now()).at(-1).close, 10);
});

test("sparks share a pending larger chart, but signal history never waits for one", async (t) => {
  const now = end + 1000000;
  t.mock.method(Date, "now", () => now);
  const wait = Promise.withResolvers();
  const sizes = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const size = Number(new URL(path).searchParams.get("limit"));
    sizes.push(size);
    if (size === 720) await wait.promise;
    const hour = 3600000;
    const start = Math.floor(now / hour) * hour;
    const rows = Array.from({ length: size }, (_, i) => {
      const time = start - (size - 1 - i) * hour;
      return [time, "10", "13", "8", "11", "2", time + hour - 1];
    });
    return snapshot(rows, now);
  });
  const large = candles("ETH", 60, 720);
  const spark = candles("ETH", 60, 25);
  const fast = await candles("ETH", 60, 120);
  assert.equal(fast.length, 120);
  assert.deepEqual(sizes, [720, 120]);
  wait.resolve();
  assert.deepEqual(await spark, (await large).slice(-25));
  assert.equal(sizes.length, 2);
});

test("a stream patch survives rapid chart switches without renewing the REST freshness window", () => {
  const cache = createChartCache();
  const rows = Array.from({ length: 8 }, (_, i) => ({
    time: (end - 1000) / 1000 - (7 - i) * 300,
    volume: 10,
  }));
  cache.put("Binance", "BTC", 5, rows, end);
  const cached = cache.get("Binance", "BTC", 5, end + 500);
  const latest = [...cached.slice(0, -1), { ...cached.at(-1), volume: 23 }];
  cache.revise("Binance", "BTC", 5, cached, latest);
  assert.equal(cache.get("Binance", "BTC", 5, end + 2000).at(-1).volume, 23);
  assert.equal(cache.recent("Binance", "BTC", 5, end + 3600), false);
  const newer = [...latest.slice(0, -1), { ...latest.at(-1), volume: 28 }];
  cache.put("Binance", "BTC", 5, newer, end + 3700);
  cache.revise("Binance", "BTC", 5, cached, latest);
  assert.equal(cache.get("Binance", "BTC", 5, end + 3800).at(-1).volume, 28);
  assert.equal(cache.get("Binance", "BTC", 5, end + 49000), undefined);
});

test("a failed ticker gateway can recover only fresh, known Binance symbols", async t => {
  t.mock.method(Date, "now", () => end);
  const received = [];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("/api/")) return new Response(null, { status: 503 });
    assert.equal(url, "https://data-api.binance.vision/api/v3/ticker/24hr?type=MINI");
    assert.equal(options.credentials, "omit");
    return Response.json([binance(), binance("ETH", end - 95000), binance("BADPAIR"), null]);
  });
  spotSnapshots((source, rows) => received.push([source, rows.map(r => r.symbol)]), controller.signal).start();
  await settle();
  controller.abort();
  assert.deepEqual(received, [["Binance", ["BTC"]]]);
});

test("direct chart recovery requires a contiguous current Binance window and respects access limits", async t => {
  t.mock.method(Date, "now", () => end);
  const signal = new AbortController().signal;
  let status = 503, retry = false, requests = 0;
  const span = 300000;
  const current = Math.floor(end / span) * span;
  const bars = Array.from({ length: 4 }, (_, i) => {
    const ms = current - (3 - i) * span;
    return [ms, "99", "102", "97", "100", "42", ms + span - 1];
  });
  let body = bars;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).startsWith("/api/"))
      return new Response(null, { status, headers: retry ? { "Retry-After": "10" } : {} });
    requests++;
    assert.equal(url, "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=4");
    return Response.json(body);
  });
  const read = () => requestCandles("kind=candles&symbol=BTC", "Binance", "BTC", 5, 4, signal);
  assert.deepEqual((await read()).map(r => r.closed), [true, true, true, false]);
  retry = true;
  assert.equal(await read(), undefined);
  retry = false;
  for (status of [403, 418, 429, 451]) assert.equal(await read(), undefined);
  assert.equal(requests, 1);
  for (body of [bars.slice(1), [bars[0], bars[2], bars[2], bars[3]], bars.map(r => [r[0] - span, ...r.slice(1, 6), r[6] - span]),
    bars.map(r => [...r.slice(0, 6), r[6] + 1])]) {
    assert.equal(await publicCandles("BTC", 5, 4, signal), undefined);
  }
  assert.equal(requests, 5);
});

test("a healthy Bybit stream avoids repeated failed HTTP pulls, then falls back after loss", async t => {
  let now = end;
  let hits = 0;
  const signal = new AbortController().signal;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async path => {
    const url = new URL(path, "http://local.test");
    const source = url.searchParams.get("source");
    if (url.hostname === "api.bytick.com") {
      hits++;
      return new Response(null, { status: 503, headers: { "Retry-After": "60" } });
    }
    return Response.json({ tickers: [{ ...quote(source), asOf: now }] });
  });
  const snapshots = spotSnapshots(() => {}, signal);
  snapshots.start();
  await settle();
  now += 30_000;
  snapshots.update(now, true, true, false, "BTC");
  await settle();
  assert.equal(hits, 1, "honor 60s server cooldown");
  now += 31_000;
  snapshots.update(now, true, true, true, "BTC");
  await settle();
  assert.equal(hits, 1, "healthy WebSocket needs no additional HTTP request");
  snapshots.update(now, true, true, false, "BTC");
  await settle();
  assert.equal(hits, 2, "HTTP recovers when the socket stalls");
});

test("Bybit uses public V5 snapshots without a server relay and rejects stale or mismatched data", async (t) => {
  const now = Date.UTC(2026, 11, 29, 15, 10, 5);
  const signal = new AbortController().signal;
  t.mock.method(Date, "now", () => now);
  let body = {
    time: now,
    retCode: 0,
    result: { category: "spot", list: [bybit(), bybit("NOTALISTEDPAIR"), bybit("BTC")] },
  };
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push([url, init]);
    return Response.json(body);
  });
  const quotes = await bybitTickers(signal);
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].source, "Bybit");
  assert.equal(quotes[0].asOf, now);
  assert.equal(seen[0][0], "https://api.bytick.com/v5/market/tickers?category=spot");
  assert.equal(seen[0][1].credentials, "omit");
  assert.equal(seen[0][1].redirect, "error");
  assert.equal(seen[0][1].referrerPolicy, "no-referrer");
  body.result.category = "linear";
  assert.deepEqual(await bybitTickers(signal), []);
  body.result.category = "spot";
  body.time -= 16000;
  assert.deepEqual(await bybitTickers(signal), []);
  body.time = now + 5001;
  assert.deepEqual(await bybitTickers(signal), []);
  const current = Math.floor(now / 300000) * 300000;
  const list = Array.from({ length: 4 }, (_, i) => [current - 300000 * i, 100, 101, 98, 99, "1", "99"]);
  body = { time: now, retCode: 0, result: { category: "spot", symbol: "BTCUSDT", list } };
  const bars = await requestCandles("kind=candles", "Bybit", "BTC", 5, 4, signal);
  assert.equal(
    seen.at(-1)[0],
    "https://api.bytick.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=5&limit=4",
  );
  assert.deepEqual(
    bars.map((b) => b.closed),
    [true, true, true, false],
  );
  assert.equal(bars[0].time, (current - 900000) / 1000);
  assert.equal(await bybitCandles("ETH", 5, 4, signal), undefined);
  list[1][0] -= 300000;
  assert.equal(await bybitCandles("BTC", 5, 4, signal), undefined);
  const count = seen.length;
  assert.equal(await bybitCandles("BTC&interval=1", 5, 4, signal), undefined);
  assert.equal(await bybitCandles("ETH", 90, 4, signal), undefined);
  assert.equal(await bybitCandles("BTC", 5, 1024, signal), undefined);
  assert.equal(seen.length, count);
});

test("Bybit cooldown covers quotes, candles and OI without retrying via another host", async (t) => {
  let now = Date.UTC(2026, 11, 29, 16);
  t.mock.method(Date, "now", () => now);
  const signal = new AbortController().signal;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    if (calls.length === 1) return new Response(null, { status: 403 });
    if (calls.length === 2) return new Response(null, { status: 429, headers: { "Retry-After": "105" } });
    if (calls.length === 3) return Response.json({ retCode: 10006, time: now });
    return Response.json({ retCode: 0, time: now, result: { category: "spot", list: [bybit()] } });
  });
  assert.deepEqual(await bybitTickers(signal), []);
  now += 599999;
  assert.equal(await bybitCandles("BTC", 5, 4, signal), undefined);
  assert.equal(await bybitInterest("BTC", signal), null);
  assert.equal(calls.length, 1);
  now++;
  await bybitTickers(signal);
  now += 104999;
  await bybitTickers(signal);
  assert.equal(calls.length, 2);
  now++;
  await bybitTickers(signal);
  now += 59999;
  await bybitTickers(signal);
  assert.equal(calls.length, 3);
  now++;
  assert.equal((await bybitTickers(signal))[0].source, "Bybit");
  assert.equal(calls.length, 4);
  assert.ok(calls.every((url) => new URL(url).host === "api.bytick.com"));
});

test("a blocked function region skips both Bybit origins, and one denial stops all V5 reads", async (t) => {
  let now = Date.UTC(2026, 11, 30, 11);
  t.mock.method(Date, "now", () => now);
  const env = process.env.AWS_REGION;
  t.after(() => {
    if (env === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = env;
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return new Response(null, { status: 403, headers: { "Retry-After": "60" } });
  });
  for (const region of ["us-east-2", "cn-north-1"]) {
    process.env.AWS_REGION = region;
    await assert.rejects(tickers("Bybit"));
  }
  assert.equal(calls.length, 0);
  process.env.AWS_REGION = "ap-south-1";
  await assert.rejects(tickers("Bybit"));
  assert.equal(calls.length, 1);
  now += 599999;
  await assert.rejects(tickers("Bybit"));
  await bybitInterest("BTC", new AbortController().signal);
  assert.equal(calls.length, 1);
  now++;
  await assert.rejects(tickers("Bybit"));
  assert.equal(calls.length, 2);
});
