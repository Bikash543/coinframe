import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createDepthChannel } from "../src/lib/depthChannel.ts";
import { LIQUIDITY_WINDOW_MS, requiredLiquidityPairs } from "../src/features/liquidity.ts";

const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (specifier === "@/lib/depthChannel") return next(new URL("../src/lib/depthChannel.ts", import.meta.url).href, context);
    if (specifier === "@/lib/depth")
      return next(new URL("../src/lib/depth.ts", import.meta.url).href, context);
    if (specifier === "./liquidity") return next("./liquidity.ts", context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});
const { subscribeOverallLiquidity } = await import("../src/features/useOverallLiquidity.ts");
const { TRACKED, venue } = await import(market);
hooks.deregister();

const pairs = TRACKED.filter((symbol) => venue(symbol) === "Binance");
const required = requiredLiquidityPairs(TRACKED.length);
const stream = (symbol) => symbol.toLowerCase() + "usdt@depth20";

function setup(t, online = true, channel) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  t.mock.method(Math, "random", () => 0);
  const sockets = [];
  const events = [];
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN=1;
    readyState=1;
    messages=[];
    send(text){this.messages.push(JSON.parse(text))}
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    close() {
      this.closed = true;
    }
    receive(symbol, version = 1, extra = {}) {
      const data = { lastUpdateId: version, bids: [[10000, version]], asks: [[10001, 1]], ...extra };
      this.onmessage({ data: JSON.stringify({ stream: stream(symbol), data }) });
    }
    sendPairs(list, version) {
      for (const symbol of list) this.receive(symbol, version);
    }
  };
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  navigator.onLine = online;
  const stop = subscribeOverallLiquidity((event) => events.push(event),channel);
  t.after(() => {
    stop();
    globalThis.WebSocket = original;
    delete globalThis.document;
    delete globalThis.window;
    delete navigator.onLine;
  });
  return {
    stop,
    sockets,
    events,
    get latest() {
      return events.at(-1);
    },
    tick: (ms) => t.mock.timers.tick(ms),
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    network(online) {
      navigator.onLine = online;
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    },
  };
}

test("one Binance stream publishes at first valid coverage and batches later quotes", (t) => {
  const view = setup(t);
  view.tick(0);
  const [ws] = view.sockets;
  assert.deepEqual(new URL(ws.url).searchParams.get("streams").split("/"), pairs.map(stream));
  view.tick(230);
  ws.sendPairs(pairs.slice(1, required));
  ws.onmessage({ data: "invalid" });
  ws.receive("UNTRACKED");
  ws.receive(pairs[0], 5, { s: pairs[1] + "USDT" });
  ws.receive(pairs[0], 5, { bids: [[10002, 1]] });
  assert.equal(view.events.length, 0);
  ws.receive(pairs[0], 2);
  assert.equal(view.latest.count, required);
  assert.equal(view.latest.connecting, false);
  assert.equal(view.latest.stats.oldestAgeMs, 0);
  assert.equal(view.latest.stats.bidValue, (required + 1) * 10000);
  ws.receive(pairs[0], 1);
  ws.sendPairs(pairs.slice(required));
  view.tick(999);
  assert.equal(view.events.length, 1);
  view.tick(1);
  assert.equal(view.latest.count, pairs.length);
  assert.equal(view.latest.stats.bidValue, (pairs.length + 1) * 10000);
  assert.equal(view.events.length, 2);
});

test("expiry follows the oldest receipt and a fresh replacement restores coverage immediately", (t) => {
  const view = setup(t);
  view.tick(0);
  const [ws] = view.sockets;
  ws.receive(pairs[0]);
  view.tick(LIQUIDITY_WINDOW_MS - 80);
  ws.sendPairs(pairs.slice(1, required));
  assert.equal(view.latest.stats.oldestAgeMs, LIQUIDITY_WINDOW_MS - 80);
  view.tick(80);
  assert.equal(view.latest.stats, null);
  assert.equal(view.latest.count, required - 1);
  ws.receive(pairs[0], 2);
  assert.equal(view.latest.stats.oldestAgeMs, 80);
});

test("suspension clears coverage, blocks retired packets and resumes only once", (t) => {
  const view = setup(t);
  view.tick(0);
  const [ws] = view.sockets;
  ws.sendPairs(pairs, 8);
  view.network(false);
  assert.ok(ws.closed);
  assert.deepEqual(view.latest, { count: 0, stats: null, connecting: false });
  view.hide(true);
  view.network(true);
  ws.sendPairs(pairs, 9);
  view.tick(30000);
  assert.equal(view.sockets.length, 1);
  assert.equal(view.events.length, 2);
  view.hide(false);
  view.network(true);
  view.hide(false);
  assert.equal(view.sockets.length, 2);
  assert.equal(view.latest.connecting, true);
  const current = view.sockets[1];
  current.sendPairs(pairs.slice(1, required));
  ws.receive(pairs[0], 9);
  assert.equal(view.latest.stats, null);
  current.receive(pairs[0]);
  assert.equal(view.latest.count, required);
  view.hide(true);
  assert.ok(current.closed);
  assert.equal(view.latest.stats, null);
  view.stop();
  view.hide(false);
  view.tick(30000);
  assert.equal(view.sockets.length, 2);
});

test("empty states settle once and retries cannot reuse books or survive suspension", (t) => {
  const view = setup(t, false);
  view.tick(0);
  assert.equal(view.sockets.length, 0);
  assert.equal(view.latest.connecting, false);
  view.network(true);
  view.tick(5000);
  assert.equal(view.events.length, 2);
  view.tick(1000);
  assert.equal(view.latest.connecting, false);
  view.tick(2000);
  assert.ok(view.sockets[0].closed);
  assert.equal(view.events.length, 3);
  view.tick(1000);
  const ws = view.sockets[1];
  ws.sendPairs(pairs, 3);
  assert.equal(view.latest.count, required);
  ws.onerror();
  ws.onclose();
  assert.equal(view.latest.count, 0);
  view.tick(1000);
  assert.equal(view.sockets.length, 3);
  view.sockets[2].receive(pairs[0]);
  view.tick(1000);
  assert.equal(view.latest.count, 1);
  view.sockets[2].onerror();
  view.hide(true);
  view.tick(30000);
  assert.equal(view.sockets.length, 3);
});

test("cleanup before development remount prevents a redundant socket", (t) => {
  const view = setup(t);
  view.stop();
  view.tick(10000);
  assert.equal(view.sockets.length, 0);
  assert.equal(view.events.length, 0);
});

test("rebuilding an expired basket does not emit a new reading for every returning pair", (t) => {
  const view = setup(t);
  view.tick(0);
  const [ws] = view.sockets;
  ws.sendPairs(pairs, 2);
  view.tick(LIQUIDITY_WINDOW_MS);
  assert.equal(view.latest.count, 0);
  const before = view.events.length;
  ws.sendPairs(pairs.slice(1, required), 3);
  ws.receive(pairs[0], 1);
  assert.equal(view.events.length, before);
  ws.receive(pairs[0], 3);
  assert.equal(view.events.length, before + 1);
  assert.equal(view.latest.count, required);
});

test("the focused 100ms book shares one connection without changing basket coverage or rebuilding on switches", t=>{
  const selection=createDepthChannel();
  const messages=[];
  let drops=0;
  const select=s=>selection.subscribe(s,data=>messages.push(data.lastUpdateId),()=>drops++);
  const release=select("BTC");
  const view=setup(t,true,selection);
  view.tick(0);
  const [ws]=view.sockets;
  const btc=stream("BTC")+"@100ms",eth=stream("ETH")+"@100ms";
  assert.deepEqual(new URL(ws.url).searchParams.get("streams").split("/"),[...pairs.map(stream),btc]);
  ws.onopen();
  const fast=(name,id)=>ws.onmessage({data:JSON.stringify({stream:name,data:{lastUpdateId:id}})});
  fast(btc,1);
  assert.deepEqual(messages,[1]);
  assert.equal(view.events.length,0);
  ws.sendPairs(pairs.slice(1,required));
  assert.equal(view.events.length,0);
  ws.receive(pairs[0],3);
  assert.equal(view.latest.count,required);
  release();
  const unsubscribe=select("ETH");
  assert.equal(view.sockets.length,1);
  assert.deepEqual(ws.messages.map(m=>[m.method,...m.params]),[["SUBSCRIBE",eth],["UNSUBSCRIBE",btc]]);
  fast(btc,2); fast(eth,3);
  assert.deepEqual(messages,[1,3]);
  unsubscribe();
  const stop=select("SOL");
  stop();
  const done=select("ADA");
  view.tick(649);
  assert.equal(ws.messages.length,2);
  view.tick(1);
  assert.equal(ws.messages.length,4);
  assert.deepEqual(ws.messages[2].params,[stream("ADA")+"@100ms"]);
  ws.onerror();
  assert.equal(drops,1);
  fast(stream("ADA")+"@100ms",7);
  assert.deepEqual(messages,[1,3]);
  view.tick(1100);
  assert.equal(view.sockets.length,2);
  assert.ok(view.sockets[1].url.endsWith(stream("ADA")+"@100ms"));
  done();
});
