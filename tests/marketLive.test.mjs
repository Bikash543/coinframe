import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const lib = new URL("../src/lib/", import.meta.url);
const hooks = registerHooks({
  resolve(spec, context, next) {
    if (spec.startsWith("@/lib/")) return next(new URL(spec.slice(6) + ".ts", lib).href, context);
    if (spec === "../lib/market") return next(spec + ".ts", context);
    if (
      spec.startsWith("./") &&
      /^\.\/[A-Za-z0-9]+$/.test(spec) &&
      context.parentURL?.startsWith(lib.href)
    ) {
      return next(spec + ".ts", context);
    }
    if (spec === "./assets.json") return { ...next(spec, context), importAttributes: { type: "json" } };
    return next(spec, context);
  },
});
const { subscribeToMarkets } = await import("../src/lib/useMarket.ts");
const { createCurrentPrice } = await import("../src/lib/currentPrice.ts");
const { observePaperSymbols, watchPaperPrices } = await import("../src/lib/paperPrices.ts");
const { featuredStream } = await import("../src/features/landingFeed.ts");
const { applyChartPrint } = await import("../src/lib/chartPrint.ts");
const { readLiveCandle, mergeLiveCandle, reconcileLiveChart } = await import("../src/lib/liveCandle.ts");
const { binanceStream, spotConnection, warmSpotConnection, rememberFeatured, recentFeatured } =
  await import("../src/lib/marketSocket.ts");
const { marketPreloads } = await import("../src/lib/marketWarmup.ts");
const { createBreadthFeed } = await import("../src/features/breadthFeed.ts");
hooks.deregister();

const base = Date.UTC(2026, 11, 25, 13, 1, 5);
const settle = () => new Promise((resolve) => setImmediate(resolve));
const quote = (source, symbol = "BTC", price = 100, at = Date.now()) => ({
  source,
  symbol,
  price,
  asOf: at,
  low: 90,
  high: 110,
  change: 1,
  volume: 40000,
});
const delay = () => Promise.withResolvers();
function setup(t, respond) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: base });
  const sockets = [],
    received = [],
    urls = [];
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  const navigator = { onLine: true };
  class Socket extends EventTarget {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    sent = [];
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    send(raw) {
      assert.equal(this.readyState, 1);
      this.sent.push(JSON.parse(raw));
    }
    receive(payload) {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
      this.onclose?.();
    }
  }
  const globals = {
    window,
    document,
    navigator,
    WebSocket: Socket,
    requestAnimationFrame: (f) => setTimeout(f, 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "https://test.invalid");
    const params = url.searchParams;
    urls.push(url);
    if (url.pathname === "/api/v3/time") return Response.json({ serverTime: Date.now() });
    if (respond) return respond(url);
    if (params.get("kind") === "tickers")
      return Response.json({ tickers: [quote(params.get("source"))] });
    return Response.json({ trades: [] });
  });
  const price = createCurrentPrice();
  const disposers = [];
  let seq = 0;
  function start(symbol = "BTC") {
    const connection = subscribeToMarkets((value) => received.push(value), symbol, price);
    disposers.push(connection.stop);
    return connection;
  }
  const spot = () => sockets.filter((s) => s.url === binanceStream);
  const tick = (ms) => t.mock.timers.tick(ms);
  const trade = (symbol, p, at = Date.now()) => ({
    e: "aggTrade",
    s: symbol + "USDT",
    p,
    q: "1",
    a: ++seq,
    T: at,
    E: at,
    m: false,
  });
  // Release all subscriptions before restoring DOM mocks.
  function stop() {
    for (const dispose of disposers.splice(0)) dispose();
  }
  return {
    spot,
    start,
    price,
    sockets,
    urls,
    received,
    window,
    document,
    navigator,
    tick,
    trade,
    disposers,
    stop,
  };
}

test("workspace warm-up is single use, can be abandoned, and never runs while offline or hidden", (t) => {
  const { window, document, navigator, spot, tick } = setup(t);
  document.hidden = true;
  warmSpotConnection();
  document.hidden = false;
  navigator.onLine = false;
  warmSpotConnection();
  assert.equal(spot().length, 0);
  navigator.onLine = true;
  warmSpotConnection();
  warmSpotConnection();
  assert.equal(spot().length, 1);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(spot()[0].readyState, 3);
  warmSpotConnection();
  tick(8000);
  assert.equal(spot()[1].readyState, 3);
  warmSpotConnection();
  spot()[2].open();
  const active = spotConnection(0);
  assert.equal(active, spot()[2]);
  tick(10000);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(active.readyState, 1);
  assert.equal(active.sent.length, 0);
  active.close();
  assert.deepEqual(marketPreloads("/overview", "ETH", 15), [
    "/api/markets?kind=candles&symbol=ETH&interval=15",
  ]);
  assert.equal(marketPreloads("/signal", "ETH", 15).length, 4);
  assert.deepEqual(marketPreloads("/overview", "INVALID&x", 60), []);
  assert.deepEqual(marketPreloads("/overview", "ETH", 90), []);
  assert.deepEqual(marketPreloads("/login", "BTC", 5), []);
});

test("a warm socket subscribes once, immediately switches pairs, then coalesces rapid changes", async (t) => {
  const { start, spot, tick, disposers, stop } = setup(t);
  try {
    warmSpotConnection();
    const ws = spot()[0];
    ws.open();
    const market = start();
    await settle();
    tick(5);
    assert.equal(spot().length, 1);
    const initial = ws.sent[0].params;
    assert.ok(initial.includes("!miniTicker@arr"));
    assert.deepEqual(
      initial.filter((s) => s.endsWith("@aggTrade")),
      ["btcusdt@aggTrade"],
    );
    market.select("ETH");
    tick(1);
    assert.deepEqual(
      ws.sent.slice(1).map((m) => [m.method, ...m.params]),
      [
        ["SUBSCRIBE", "ethusdt@aggTrade"],
        ["UNSUBSCRIBE", "btcusdt@aggTrade"],
      ],
    );
    market.select("SOL");
    market.select("LTC");
    const symbols = [];
    disposers.push(observePaperSymbols((set) => symbols.push([...set])));
    disposers.push(watchPaperPrices(new Set(["AVAX"]), () => {}));
    await settle();
    assert.deepEqual(symbols.at(-1), ["AVAX"]);
    tick(550);
    assert.equal(ws.sent.length, 3);
    tick(120);
    assert.equal(ws.sent.length, 5);
    assert.deepEqual(ws.sent[3].params, ["ltcusdt@aggTrade", "avaxusdt@aggTrade"]);
    assert.deepEqual(ws.sent[4].params, ["ethusdt@aggTrade"]);
    tick(1300);
    assert.equal(ws.sent.length,5,"unrelated markets never open trade subscriptions");
    disposers.pop()();
    await settle();
    tick(650);
    assert.equal(ws.sent[5].method, "UNSUBSCRIBE");
    assert.deepEqual(ws.sent[5].params, ["avaxusdt@aggTrade"]);
  } finally {
    stop();
  }
});

test("a slower primary snapshot cannot overwrite a print and backups never settle orders", async (t) => {
  const pending = delay();
  const { start, spot, sockets, price, tick, received, disposers, stop, trade } = setup(
    t,
    async (url) => {
      if (url.hostname === "api.bytick.com") return Response.json({
        retCode: 0, time: base, result: { category: "spot", list: [{
          symbol: "BTCUSDT", lastPrice: "101", price24hPcnt: "0.01", turnover24h: "40000",
          highPrice24h: "110", lowPrice24h: "90",
        }] },
      });
      const source = url.searchParams.get("source");
      if (source === "Binance") await pending.promise;
      return Response.json({ tickers: [quote(source, "BTC", 100, base)] });
    },
  );
  try {
    const prints = [];
    disposers.push(watchPaperPrices(new Set(["BTC", "ETH"]), (q) => prints.push(q.price)));
    start();
    await settle();
    tick(20);
    const ws = spot()[0];
    ws.open();
    assert.ok(sockets.some((s) => s.url.includes("bybit")));
    assert.equal(price.get("Bybit", "BTC").price, 101);
    assert.equal(received.at(-1).displayed.source, "Bybit");
    assert.equal(prints.length, 0);
    ws.receive(trade("BTC", 102));
    ws.receive(trade("BTC", 104));
    ws.receive(trade("BTC", 103));
    ws.receive(trade("ETH", 50));
    ws.receive(trade("BTC", 83, base - 20000));
    assert.deepEqual(prints, [102, 104, 103, 50]);
    assert.equal(price.get("Binance", "BTC").price, 103);
    assert.equal(price.get("Binance", "ETH"), null);
    pending.resolve();
    await settle();
    tick(160);
    const data = received.at(-1);
    assert.equal(data.displayed.price, 103);
    assert.equal(data.status, "live");
    assert.equal(data.displayed.source, "Binance");
    assert.equal(data.ranges["BTC-5"].high, 104);
    assert.equal(data.ranges["BTC-5"].low, 102);
    assert.deepEqual(prints, [102, 104, 103, 50]);
  } finally {
    stop();
  }
});

test("a stalled handshake retries once, then resumes immediately after a network change", async (t) => {
  const { start, spot, price, tick, received, stop, navigator, window, trade } = setup(t);
  try {
    start();
    await settle();
    tick(4200);
    assert.equal(spot()[0].readyState, 3);
    tick(650);
    assert.equal(spot().length, 2);
    const old = spot()[1];
    old.open();
    old.receive(trade("BTC", 103));
    tick(170);
    assert.equal(received.at(-1).status, "live");
    navigator.onLine = false;
    window.dispatchEvent(new Event("offline"));
    assert.equal(received.at(-1).status, "offline");
    assert.equal(price.get("Binance", "BTC"), null);
    tick(6000);
    assert.equal(spot().length, 2);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    assert.equal(spot().length, 3);
    const ws = spot()[2];
    ws.open();
    ws.receive(trade("BTC", 107));
    old.receive(trade("BTC", 109));
    tick(160);
    assert.equal(price.get("Binance", "BTC").price, 107);
    assert.equal(received.at(-1).displayed.price, 107);
    stop();
    tick(16000);
    assert.equal(spot().length, 3);
  } finally {
    stop();
  }
});

test("4h references arrive independently, drop mismatched pairs and reuse fresh groups on return", async (t) => {
  const slow = delay();
  const { urls, document, window, tick } = setup(t, async (url) => {
    const primary = url.searchParams.get("source") === "Binance";
    if (!primary) await slow.promise;
    const time = Date.now() - 14400000;
    const row = (symbol, open = 123) => ({ symbol, open, time });
    return Response.json({
      references: primary
        ? [row("BTC"), row("MOVR"), row("SOL", -3), { ...row("ETH"), time: 1 }]
        : [row("MOVR"), row("BTC", 999)],
    });
  });
  const feed = createBreadthFeed(),
    snapshots = [];
  const show = (opens) => snapshots.push(opens);
  let cancel = feed(show);
  try {
    await settle();
    assert.equal(urls.length, 2);
    assert.deepEqual([...snapshots.at(-1).keys()], ["BTC"]);
    slow.resolve();
    await settle();
    assert.deepEqual([...snapshots.at(-1).keys()], ["BTC", "MOVR"]);
    assert.equal(snapshots.at(-1).get("BTC").open, 123);
    cancel();
    snapshots.length = 0;
    cancel = feed(show);
    await settle();
    assert.equal(snapshots.at(-1).size, 2);
    assert.equal(urls.length, 2);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    tick(305000);
    assert.equal(urls.length, 2);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(snapshots.at(-1).size, 0);
    window.dispatchEvent(new Event("online"));
    await settle();
    assert.equal(urls.length, 4);
    assert.equal(snapshots.at(-1).size, 2);
  } finally {
    cancel();
  }
});

test("landing transfers its public connection in either React effect order and never starts the order engine", async (t) => {
  const { spot, start, tick, stop, price, disposers, trade } = setup(
    t,
    async () => new Response(null, { status: 503 }),
  );
  const prints = [];
  try {
    for (const abortFirst of [true, false]) {
      const before = spot().length;
      const controller = new AbortController();
      disposers.push(watchPaperPrices(new Set(["BTC"]), (q) => prints.push(q.price)));
      featuredStream(["BTC", "ETH", "SOL", "XRP"], controller.signal, (row) => rememberFeatured([row]));
      const ws = spot().at(-1);
      ws.open();
      assert.equal(ws.sent[0].params.length, 4);
      ws.receive({
        e: "24hrTicker",
        s: "BTCUSDT",
        c: "102",
        o: "100",
        q: "13900",
        h: "104",
        l: "92",
        E: Date.now(),
      });
      assert.equal(recentFeatured("BTC", Date.now()).price, 102);
      warmSpotConnection();
      if (abortFirst) controller.abort();
      start();
      controller.abort();
      await settle();
      tick(20);
      assert.equal(spot().length, before + 1);
      assert.equal(ws.readyState, 1);
      assert.equal(price.get("Binance", "BTC").price, 102);
      assert.deepEqual(prints, []);
      ws.receive(trade("BTC", 103));
      assert.deepEqual(prints, [103]);
      prints.length = 0;
      assert.equal(price.get("Binance", "BTC").price, 103);
      stop();
      tick(5100);
      assert.equal(ws.readyState, 3);
      assert.equal(recentFeatured("BTC", Date.now()), undefined);
    }
  } finally {
    stop();
    rememberFeatured([]);
  }
});

test("closed candles, other intervals and archives never change on a fast print", (t) => {
  const { price, start, spot, stop, trade, tick } = setup(t);
  try {
    start();
    const ws = spot()[0];
    ws.open();
    tick(25);
    const time = Math.floor(Date.now() / 300000) * 300;
    const last = { time, open: 101, high: 102, low: 98, close: 101, volume: 500, closed: false };
    const rows = [{ ...last, time: time - 300, closed: true }, last];
    for (const p of [110, 90, 104]) ws.receive(trade("BTC", p));
    const print = price.get("Binance", "BTC");
    const live = applyChartPrint(rows, 5, print.price, print.asOf, print.bounds.get(5));
    assert.equal(live[0], rows[0]);
    assert.deepEqual(live.at(-1), { ...last, high: 110, low: 90, close: 104 });
    assert.equal(last.close, 101);
    const closed = [{ ...last, closed: true }];
    for (const offset of [-300000, 300000])
      assert.equal(applyChartPrint(rows, 5, 104, print.asOf + offset), rows);
    assert.equal(applyChartPrint(closed, 5, 104, print.asOf), closed);
    assert.equal(applyChartPrint(rows, 5, NaN, print.asOf), rows);
    assert.equal(applyChartPrint(rows, 5, 0, print.asOf), rows);
    assert.equal(applyChartPrint(rows, 5, undefined, undefined), rows);
    ws.receive(trade("BTC", 130));
    assert.equal(print.bounds.get(5).high, 110);
    assert.equal(price.get("Binance", "BTC").bounds.get(5).high, 130);
  } finally {
    stop();
  }
});

test("same-millisecond late messages cannot rewind the chart or trigger a second paper fill", async (t) => {
  const { start, spot, price, disposers, stop, trade, tick, document, window, navigator } = setup(t);
  try {
    const fills = [];
    disposers.push(watchPaperPrices(new Set(["BTC"]), (q) => fills.push(q.price)));
    start();
    await settle();
    tick(20);
    const ws = spot()[0];
    ws.open();
    fills.length = 0;
    ws.receive({ ...trade("BTC", 100), a: 99 });
    ws.receive({ ...trade("BTC", 101), a: 100 });
    ws.receive({ ...trade("BTC", 100), a: 99 });
    assert.equal(price.get("Binance", "BTC").price, 101);
    assert.deepEqual(fills, [100, 101]);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    navigator.onLine = false;
    window.dispatchEvent(new Event("offline"));
    assert.equal(ws.readyState, 3);
    assert.equal(price.get("Binance", "BTC"), null);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    assert.equal(spot().length, 2);
    const next = spot()[1];
    next.open();
    next.receive({ ...trade("BTC", 102), a: 101 });
    assert.equal(fills.at(-1), 102);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(spot().length, 2);
  } finally {
    stop();
  }
});

function liveBar(symbol = "BTC", minutes = 5, stamp = base) {
  const step = minutes * 60000;
  const start = stamp - (stamp % step);
  return {
    e: "kline",
    E: stamp,
    s: symbol + "USDT",
    k: {
      s: symbol + "USDT",
      i: minutes + "m",
      t: start,
      T: start + step - 1,
      x: false,
      o: "100",
      h: "102",
      l: "97",
      c: "101",
      v: "42",
    },
  };
}

test("live candle packets are UTC-aligned, specific to one chart and cumulative", () => {
  const msg = liveBar();
  const live = readLiveCandle(msg, "BTC", 5, base);
  assert.equal(live.bar.volume, 42);
  assert.equal(live.bar.closed, false);
  for (const changes of [
    { t: msg.k.t + 1 },
    { T: msg.k.T + 1 },
    { s: "ETHUSDT" },
    { i: "15m" },
    { v: "" },
    { v: -1 },
    { x: true },
    { x: 1 },
    { l: 104 },
    { c: "Infinity" },
  ]) {
    assert.equal(readLiveCandle({ ...msg, k: { ...msg.k, ...changes } }, "BTC", 5, base), undefined);
  }
  assert.equal(readLiveCandle(msg, "BTC", 5, base + 11000), undefined);
  assert.equal(readLiveCandle(msg, "ETH", 5, base), undefined);
  const last = { ...live.bar, volume: 12 };
  const rows = [last];
  const next = mergeLiveCandle(rows, live.bar, 5);
  assert.equal(next.at(-1).volume, 42);
  assert.equal(rows.at(-1).volume, 12);
  assert.equal(mergeLiveCandle(next, live.bar, 5), next);
  assert.equal(mergeLiveCandle(next, last, 5), next);
  const following = { ...live.bar, time: live.bar.time + 300 };
  assert.equal(mergeLiveCandle(next, following, 5), next, "requires prior close");
  const close = msg.k.T + 1;
  const closed = readLiveCandle({ ...msg, E: close, k: { ...msg.k, x: true } }, "BTC", 5, close);
  const completed = mergeLiveCandle(next, closed.bar, 5);
  assert.equal(completed.at(-1).closed, true);
  assert.equal(mergeLiveCandle(completed, live.bar, 5), completed);
  assert.equal(
    mergeLiveCandle(completed, { ...following, time: following.time + 300 }, 5),
    completed,
    "no gaps",
  );
  assert.equal(mergeLiveCandle(completed, following, 5).length, 2);
});

test("the chosen candle and trades share one socket and rapid switches drop old candle messages", async (t) => {
  const { start, spot, tick, disposers, stop, document } = setup(t);
  try {
    const market = start();
    const seen = [],
      fills = [];
    const first = market.watchChart("BTC", 5, (c) => seen.push(c.bar.volume));
    const ws = spot()[0];
    ws.open();
    await settle();
    tick(5);
    assert.equal(ws.sent.length, 1);
    assert.ok(ws.sent[0].params.includes("btcusdt@kline_5m"));
    disposers.push(watchPaperPrices(new Set(["BTC"]), (q) => fills.push(q)));
    ws.receive(liveBar());
    assert.deepEqual(seen, [42]);
    assert.deepEqual(fills, []);
    document.hidden = true;
    ws.receive(liveBar());
    document.hidden = false;
    first();
    market.select("ETH");
    market.watchChart("ETH", 5, () => assert.fail("superseded chart"));
    const detach = market.watchChart("ETH", 15, (c) => seen.push(c.bar.volume));
    tick(10);
    assert.equal(spot().length, 1);
    assert.ok(ws.sent.some((s) => s.method === "UNSUBSCRIBE" && s.params.includes("btcusdt@kline_5m")));
    assert.ok(ws.sent.some((s) => s.method === "SUBSCRIBE" && s.params.includes("ethusdt@kline_15m")));
    ws.receive(liveBar());
    ws.receive(liveBar("ETH", 5));
    ws.receive(liveBar("ETH", 15));
    assert.deepEqual(seen, [42, 42]);
    detach();
    tick(700);
    assert.ok(ws.sent.at(-1).params.includes("ethusdt@kline_15m"));
    ws.receive(liveBar("ETH", 15));
    assert.equal(seen.length, 2);
  } finally {
    stop();
  }
});

test("a slow download spanning a boundary cannot reopen a final bar or discard the next live bar", () => {
  const prior = { time: 300, open: 104, high: 108, low: 99, close: 100, volume: 70, closed: true };
  const provisional = { ...prior, time: 600, open: 100, volume: 3, closed: false };
  const closed = { ...provisional, volume: 23, close: 107, closed: true, streamAsOf: 900001 };
  const active = { ...provisional, time: 900, open: 107, volume: 4, close: 108, streamAsOf: 902001 };
  const correction = { ...prior, high: 110 };
  const snapshot = [correction, provisional];
  const expected = [correction, closed, active];
  assert.deepEqual(reconcileLiveChart(snapshot, [prior, closed, active], 5), expected);
  assert.deepEqual(
    reconcileLiveChart(
      snapshot,
      [],
      5,
      { bar: active, stamp: active.streamAsOf },
      { bar: closed, stamp: closed.streamAsOf },
    ),
    expected,
  );
  assert.deepEqual(reconcileLiveChart(snapshot, [prior, closed], 5), [correction, closed]);
  assert.deepEqual(
    reconcileLiveChart(snapshot, [prior, provisional], 5, { bar: active, stamp: active.streamAsOf }),
    snapshot,
  );
  assert.deepEqual(reconcileLiveChart([correction], expected, 5), expected);
  const repaired = { ...closed, volume: 25, closed: true, streamAsOf: undefined };
  const next = [correction, repaired, { ...active, volume: 8, streamAsOf: undefined }];
  assert.deepEqual(reconcileLiveChart(next, expected, 5), next);
  assert.equal(applyChartPrint(expected, 5, 99, 902000), expected);
  assert.equal(applyChartPrint(expected, 5, 106, 902002).at(-1).close, 106);
  assert.equal(mergeLiveCandle(expected, { ...active, volume: 8, streamAsOf: 901999 }, 5), expected);
});

test("sparse dashboard prices and a 100-print burst stay within the local update budget without losing fills", async t=>{
 const {start,spot,trade,price,tick,stop,received,disposers,document}=setup(t,url=>{
   const provider=url.searchParams.get("source");
   return Response.json({tickers:["BTC","ETH"].map(s=>quote(provider,s))});
 });
 try{
  const prints=[],visible=[];
  disposers.push(watchPaperPrices(new Set(["BTC","ETH"]),q=>prints.push(q.price)));
  disposers.push(price.subscribePrice(()=>visible.push(price.get("Binance","BTC")?.price)));
  start();
  await settle();tick(18);
  const ws=spot()[0];ws.open();prints.length=0;visible.length=0;
  const before=received.at(-1);
  ws.receive(trade("ETH",101));
  for(let i=0;i<75;i++)tick(1);
  assert.equal(received.at(-1).display.find(q=>q.symbol==="ETH").price,101);
  assert.equal(before.display.find(q=>q.symbol==="ETH").price,100);
  ws.receive(trade("BTC",103));
  await Promise.resolve();
  assert.equal(visible.at(-1),103);
  const values=Array.from({length:100},(_,i)=>i===25?90:100+i/100);
  for(const p of values)ws.receive(trade("BTC",p));
  assert.deepEqual(prints,[101,103,...values]);
  assert.equal(price.get("Binance","BTC").price,values.at(-1));
  assert.equal(visible.length,1);
  for(let i=0;i<75;i++)tick(1);
  assert.equal(visible.at(-1),values.at(-1));
  assert.equal(received.at(-1).displayed.price,values.at(-1));
  assert.equal(received.at(-1).display.find(q=>q.symbol==="BTC").price,values.at(-1));
  document.hidden=true;
  document.dispatchEvent(new Event("visibilitychange"));
  const paints=visible.length, updates=received.length;
  ws.receive(trade("BTC",98));tick(500);
  assert.equal(prints.at(-1),98);assert.equal(visible.length,paints);
  assert.equal(received.length,updates);
  document.hidden=false;document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(received.at(-1).displayed.price,98);
  ws.receive(trade("BTC",107));stop();
  const last=received.length;
  tick(600);
  assert.equal(received.length,last);
 } finally {stop()}
});

test("a quiet selected pair cannot take live Signal and Radar feeds offline", async (t) => {
  const { start, spot, tick, stop, received, navigator, window } = setup(t, async () => new Response(null, { status: 503 }));
  try {
    start("ASTR");
    const ws = spot()[0];
    ws.open();
    assert.ok(ws.sent[0].params.includes("astrusdt@ticker"));
    for (let i = 0; i < 14; i++) {
      ws.receive([{ e: "24hrMiniTicker", E: Date.now(), s: "BNBUSDT", c: "100", o: "99", h: "102", l: "97", q: "40000" }]);
      tick(1000);
      await settle();
    }
    const feed = received.at(-1);
    assert.equal(feed.status, "offline", "the selected pair still has no executable price");
    assert.equal(feed.boardStatus, "live");
    assert.equal(feed.venues.Binance, "live");
    assert.equal(feed.marketLive, true);
    assert.equal(feed.displayed, undefined);
    assert.equal(feed.primaryRows[0].symbol, "BNB");
    tick(9500);
    assert.equal(received.at(-1).boardStatus, "offline", "a stalled feed expires");
    navigator.onLine = false;
    window.dispatchEvent(new Event("offline"));
    assert.equal(received.at(-1).boardStatus, "offline");
    assert.ok(Object.values(received.at(-1).venues).every((s) => s === "offline"));
  } finally {
    stop();
  }
});

test("a fresh rolling price on a quiet Binance pair is display-only, then a real trade takes over", async (t) => {
  let checks = 0;
  const { start, tick, received, spot, price, stop, trade, disposers } = setup(t, (url) => {
    if (url.pathname === "/api/v3/ticker") {
      checks++;
      assert.equal(url.searchParams.get("symbol"), "ASTRUSDT");
      assert.equal(url.searchParams.get("symbolStatus"), "TRADING");
      return Response.json({
        symbol: "ASTRUSDT", lastPrice: "101", openPrice: "98", lowPrice: "90",
        highPrice: "110", quoteVolume: "85000", count: 78, closeTime: Date.now(),
        openTime: Math.floor(Date.now() / 60000) * 60000 - 86400000,
      });
    }
    const source = url.searchParams.get("source");
    return Response.json({ tickers: source === "Gate" ? [quote("Gate", "ASTR")] : [] });
  });
  try {
    const prints = [];
    disposers.push(watchPaperPrices(new Set(["ASTR"]), (q) => prints.push(q.price)));
    start("ASTR");
    await settle();
    const ws = spot()[0];
    ws.open();
    tick(1800);
    await settle();
    assert.equal(checks, 1);
    const feed = received.at(-1);
    assert.equal(feed.boardStatus, "delayed");
    assert.equal(feed.displayed.price, 101);
    assert.equal(feed.displayed.source, "Binance");
    assert.equal(feed.displayed.snapshotOnly, true);
    assert.equal(feed.tickers.length, 0);
    assert.equal(price.get("Binance", "ASTR"), null);
    assert.deepEqual(prints, []);
    ws.receive(trade("ASTR", 102));
    ws.receive({ e: "24hrTicker", E: Date.now(), s: "ASTRUSDT", c: "102", o: "98", h: "110", l: "90", q: "86000" });
    tick(160);
    assert.equal(received.at(-1).displayed.price, 102);
    assert.equal(received.at(-1).status, "live");
    assert.equal(received.at(-1).displayed.snapshotOnly, undefined);
    assert.deepEqual(prints, [102]);
  } finally {
    stop();
  }
});

test("a Bybit backup stream counts independently and never makes the Binance market meter live", async (t) => {
  const { start, tick, received, sockets, stop, navigator, window } = setup(t, async () => new Response(null, { status: 503 }));
  try {
    start();
    const ws = sockets.find((socket) => socket.url.includes("bybit"));
    ws.open();
    ws.receive({ type: "snapshot", topic: "tickers.BTCUSDT", ts: Date.now(), data: {
      symbol: "BTCUSDT", lastPrice: "100", turnover24h: "15000", price24hPcnt: "0.02",
      lowPrice24h: "95", highPrice24h: "105",
    }});
    tick(300);
    assert.equal(received.at(-1).boardStatus, "live");
    assert.equal(received.at(-1).venues.Bybit, "live");
    assert.equal(received.at(-1).marketLive, false);
    assert.equal(received.at(-1).displayed.source, "Bybit");
    navigator.onLine = false;
    window.dispatchEvent(new Event("offline"));
    assert.equal(received.at(-1).boardStatus, "offline");
  } finally {
    stop();
  }
});

test("a standby Gate ticker follows selection without ever supplying a Binance trade", async t => {
  const { sockets, start, tick, received, stop, price } = setup(t, () => Response.json({ tickers: [] }));
  const feed = start("BTC");
  try {
    const gate = sockets.find(s => s.url.includes("gateio"));
    gate.open();
    const single = (event, pair) => gate.sent.some(m =>
      m.channel === "spot.tickers" && m.event === event && m.payload.length === 1 && m.payload[0] === pair);
    assert.equal(single("subscribe", "BTC_USDT"), true);
    const frame = symbol => ({ event: "update", channel: "spot.tickers", time_ms: Date.now(), result: {
      currency_pair: symbol + "_USDT", last: "100", change_percentage: "1", quote_volume: "1000",
      high_24h: "101", low_24h: "98",
    }});
    gate.receive(frame("BTC"));
    await settle();
    tick(155);
    assert.equal(received.at(-1).displayed.source, "Gate");
    assert.equal(received.at(-1).tickers.length, 0);
    assert.equal(price.get("Gate", "BTC").price, 100);
    assert.ok(!price.get("Binance", "BTC"));
    feed.select("ETH");
    tick(800);
    assert.equal(single("unsubscribe", "BTC_USDT"), true);
    assert.equal(single("subscribe", "ETH_USDT"), true);
    gate.receive(frame("BTC"));
    gate.receive(frame("ETH"));
    tick(200);
    assert.equal(received.at(-1).displayed.symbol, "ETH");
    assert.equal(received.at(-1).tickers.length, 0);
    assert.ok(!gate.sent.some(m => m.channel === "spot.trades"));
  } finally {
    stop();
  }
});

test("Bybit keeps a liquid anchor and selected backup during a healthy Binance stream, then retries quickly", async (t) => {
  const { start, sockets, spot, tick, stop, trade, received, price } = setup(t);
  const peers = () => sockets.filter((s) => s.url.includes("bybit"));
  try {
    const sub = start("ETH");
    await settle();
    const binance = spot()[0];
    binance.open();
    binance.receive(trade("ETH", 100));
    const first = peers()[0];
    first.close();
    tick(499);
    assert.equal(peers().length, 1);
    tick(252);
    assert.equal(peers().length, 2);
    const second = peers()[1];
    second.open();
    const desired = new Set();
    function apply() {
      for (const m of second.sent.splice(0))
        for (const pair of m.args ?? []) {
          if (m.op === "subscribe") desired.add(pair);
          else if (m.op === "unsubscribe") desired.delete(pair);
        }
    }
    apply();
    assert.ok(desired.has("tickers.BTCUSDT") && desired.has("tickers.ETHUSDT"));
    tick(1800);
    apply();
    assert.ok(desired.has("tickers.ETHUSDT"));
    sub.select("SOL");
    tick(700);
    apply();
    assert.ok(!desired.has("tickers.ETHUSDT"));
    assert.ok(desired.has("tickers.BTCUSDT") && desired.has("tickers.SOLUSDT"));
    const packet = {
      type: "snapshot",
      topic: "tickers.SOLUSDT",
      ts: Date.now(),
      data: {
        symbol: "SOLUSDT",
        lastPrice: "99",
        highPrice24h: "100",
        lowPrice24h: "91",
        prevPrice24h: "96",
        turnover24h: "400",
      },
    };
    first.receive(packet);
    assert.equal(price.get("Bybit", "SOL"), null);
    second.receive(packet);
    tick(180);
    assert.equal(received.at(-1).venues.Bybit, "live");
    assert.equal(price.get("Bybit", "SOL").price, 99);
    second.close();
    stop();
    tick(15000);
    assert.equal(peers().length, 2);
  } finally {
    stop();
  }
});

test("real arrival lag is uncapped and a selected market change discards the previous median", async (t) => {
  const { start, spot, tick, stop, trade, received } = setup(t, (url) => {
    const source = url.searchParams.get("source");
    return Response.json({ tickers: ["BTC", "ETH"].map((symbol) => quote(source, symbol)) });
  });
  try {
    const sub = start();
    await settle();
    const ws = spot()[0];
    ws.open();
    tick(1300);
    await settle();
    for (const delay of [190, 130, 110, 90, 70]) ws.receive(trade("BTC", 100, Date.now() - delay));
    tick(170);
    assert.equal(received.at(-1).lagMs, 110);
    sub.select("ETH");
    tick(170);
    assert.equal(received.at(-1).lagMs, null);
    for (const delay of [76, 72, 68]) ws.receive(trade("ETH", 100, Date.now() - delay));
    tick(170);
    assert.equal(received.at(-1).lagMs, 72);
  } finally {
    stop();
  }
});

test("an unrelated or unchanged price does not consume the active market's next fast update", async (t) => {
  const { price, tick, stop, disposers } = setup(t);
  try {
    const visible = [],
      backup = [];
    disposers.push(price.subscribePrice(() => visible.push(price.get("Binance", "BTC")?.price), "Binance"));
    disposers.push(price.subscribePrice(() => backup.push(price.get("Bybit", "BTC")?.price), "Bybit"));
    price.put("Bybit", quote("Bybit", "BTC", 99, base));
    await Promise.resolve();
    assert.deepEqual(visible, []);
    assert.deepEqual(backup, [99]);
    price.put("Binance", quote("Binance", "BTC", 101, base));
    await Promise.resolve();
    assert.deepEqual(visible, [101]);
    tick(17);
    price.put("Binance", quote("Binance", "BTC", 101, Date.now()));
    price.put("Binance", quote("Binance", "BTC", 102, Date.now()));
    await Promise.resolve();
    assert.deepEqual(visible, [101, 102]);
    for (let i = 0; i < 50; i++) price.put("Binance", quote("Binance", "BTC", 103 + i, Date.now()));
    await Promise.resolve();
    assert.deepEqual(visible, [101, 102]);
    tick(16);
    assert.deepEqual(visible, [101, 102, 152]);
    assert.deepEqual(backup, [99]);
    price.put("Binance", quote("Binance", "BTC", 154, Date.now()));
    price.reset();
    await Promise.resolve();
    tick(18);
    assert.deepEqual(visible, [101, 102, 152, undefined]);
    assert.deepEqual(backup, [99, undefined]);
  } finally {
    stop();
  }
});

test("connection settings report only validated recent samples for this pair and venue", async (t) => {
  const { start, sockets, spot, trade, received, tick, stop } = setup(t);
  try {
    const sub = start();
    await settle();
    const binance = spot()[0],
      bybit = sockets.find((s) => s.url.includes("bybit"));
    binance.open();
    bybit.open();
    tick(1400);
    await settle();
    for (let i = 0; i < 24; i++) {
      tick(5);
      binance.receive(trade("BTC", 100, Date.now() - (i < 2 ? 120 : 72)));
      bybit.receive({
        type: "snapshot",
        topic: "tickers.BTCUSDT",
        ts: Date.now() - 128,
        data: {
          symbol: "BTCUSDT",
          lastPrice: "100",
          highPrice24h: "102",
          lowPrice24h: "98",
          price24hPcnt: "0.02",
          turnover24h: "120000",
        },
      });
    }
    tick(190);
    const data = received.at(-1);
    assert.deepEqual(data.delays.Binance, { median: 72, p95: 120, samples: 24 });
    assert.deepEqual(data.delays.Bybit, { median: 128, p95: 128, samples: 24 });
    assert.equal(data.delays.Gate, null);
    assert.equal(data.lagMs, 72);
    bybit.close();
    tick(190);
    assert.equal(received.at(-1).delays.Bybit, null);
    sub.select("ETH");
    tick(190);
    assert.deepEqual(received.at(-1).delays, { Binance: null, Bybit: null, Gate: null });
  } finally {
    stop();
  }
});

test("a live Bybit price replaces a disconnected Binance stream within a frame and leaves fills alone", async (t) => {
  const { start, spot, sockets, tick, trade, stop, received, disposers } = setup(t);
  const fills = [];
  try {
    disposers.push(watchPaperPrices(new Set(["BTC"]), (p) => fills.push(p.price)));
    start();
    await settle();
    const binance = spot()[0],
      bybit = sockets.find((s) => s.url.includes("bybit"));
    binance.open();
    bybit.open();
    tick(100);
    binance.receive(trade("BTC", 100));
    const backup = (price) =>
      bybit.receive({
        type: "snapshot",
        topic: "tickers.BTCUSDT",
        ts: Date.now(),
        data: {
          symbol: "BTCUSDT",
          lastPrice: String(price),
          highPrice24h: "125",
          lowPrice24h: "90",
          price24hPcnt: "0.04",
          turnover24h: "45000",
        },
      });
    tick(100);
    backup(101);
    tick(100);
    assert.equal(received.at(-1).displayed.source, "Binance");
    const count = fills.length;
    binance.close();
    tick(18);
    const data = received.at(-1);
    assert.equal(data.displayed.source, "Bybit");
    assert.equal(data.displayed.price, 101);
    assert.equal(data.display.find((q) => q.symbol === "BTC").source, "Bybit");
    assert.equal(data.tickers.find((q) => q.symbol === "BTC").price, 100);
    assert.equal(data.status, "delayed");
    const advance = (ms) => {
      for (let i = 0; i < ms; i++) tick(1);
    };
    backup(102);
    advance(60);
    assert.equal(received.at(-1).displayed.price, 102);
    assert.equal(fills.length, count);
    backup(120);
    advance(65);
    assert.equal(received.at(-1).displayed.source, "Binance", "outlier cannot move the price");
    backup(101);
    advance(600);
    const next = spot()[1];
    next.open();
    assert.equal(received.at(-1).displayed.source, "Bybit", "handshake is not data");
    next.receive(trade("BTC", 103));
    advance(70);
    assert.equal(received.at(-1).displayed.source, "Binance");
    assert.deepEqual(fills.slice(count), [103]);
  } finally {
    stop();
  }
});

test("a failed primary clock uses Bybit time, without mixing snapshots into price timing", async (t) => {
  const { start, spot, tick, trade, received, stop } = setup(t);
  const quoteFetch = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/time")) {
      calls.push(url);
      if (String(url).includes("binance")) return new Response(null, { status: 503 });
      const stamp = Date.now() + 12;
      return Response.json({
        time: stamp,
        retCode: 0,
        result: { timeSecond: String(Math.floor(stamp / 1000)) },
      });
    }
    return quoteFetch(url);
  });
  try {
    start();
    await settle();
    const binance = spot()[0];
    binance.open();
    tick(1400);
    await settle();
    for (const delay of [63, 60, 57]) binance.receive(trade("BTC", 100, Date.now() - delay));
    tick(170);
    assert.equal(received.at(-1).delays.Binance?.median, 72);
    assert.equal(calls.filter((url) => url.includes("bytick.com")).length, 3);
  } finally {
    stop();
  }
});
