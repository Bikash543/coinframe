import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createDepthChannel } from "../src/lib/depthChannel.ts";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./depth" ? "./depth.ts" : specifier, context);
  },
});
const { subscribeDepth } = await import("../src/lib/depthFeed.ts");
hooks.deregister();

function frame(id) {
  return { lastUpdateId: id, bids: [[100, id]], asks: [[101, 2]] };
}

function setup(t, symbol = "BTC", venue = "Binance", channel) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_800_000_000_000 });
  t.mock.method(Math, "random", () => 0);
  const sockets = [];
  const requests = [];
  const events = [];
  const nativeWS = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN=1;
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    send(message) {
      this.subscription = JSON.parse(message);
    }
    close() {
      this.closed = true;
    }
    receive(data) {
      this.onmessage({ data: JSON.stringify(data) });
    }
  };
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  t.mock.method(globalThis, "fetch", (url, { signal }) => {
    const { promise, resolve } = Promise.withResolvers();
    requests.push({ url, signal, resolve });
    return promise;
  });
  const stop = subscribeDepth(symbol, venue, (event) => events.push(event), channel);
  t.after(() => {
    stop();
    globalThis.WebSocket = nativeWS;
    delete globalThis.document;
    delete globalThis.window;
    delete navigator.onLine;
  });
  return {
    stop,
    sockets,
    requests,
    events,
    tick: (ms) => t.mock.timers.tick(ms),
    get latest() {
      return events.at(-1);
    },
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

test("first valid book publishes immediately and a burst keeps only its newest valid frame", (t) => {
  const view = setup(t);
  const [ws] = view.sockets;
  assert.match(ws.url, /btcusdt@depth20@100ms$/);
  ws.onmessage({ data: "invalid json" });
  ws.receive({ ...frame(1), s: "ETHUSDT" });
  assert.equal(view.latest.status, "connecting");
  ws.receive(frame(2));
  assert.equal(view.latest.status, "live");
  assert.equal(view.latest.book.bids[0][1], 2);
  view.tick(10);
  ws.receive(frame(3));
  ws.receive(frame(5));
  ws.receive(frame(4));
  view.tick(89);
  assert.equal(view.events.length, 2);
  view.tick(1);
  assert.equal(view.latest.book.bids[0][1], 5);
  assert.equal(view.events.length, 3);
  view.tick(1000);
  assert.equal(view.requests.length, 0);
});

test("a dropped socket immediately marks depth delayed and requests a snapshot only once", async (t) => {
  const view = setup(t);
  const [ws] = view.sockets;
  ws.receive(frame(1));
  view.tick(10);
  ws.receive(frame(2));
  ws.onerror();
  ws.onclose();
  assert.equal(view.latest.status, "delayed");
  assert.equal(view.latest.book.bids[0][1], 2);
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].url, "/api/depth?symbol=BTC");
  view.tick(1000);
  assert.equal(view.sockets.length, 2);
  ws.receive(frame(10));
  assert.equal(view.latest.status, "delayed");
  view.sockets[1].receive(frame(3));
  assert.equal(view.latest.status, "live");
  view.tick(10);
  view.requests[0].resolve(Response.json({ symbol: "BTC", time: Date.now(), ...frame(8) }));
  await setImmediate();
  view.tick(300);
  assert.equal(view.latest.book.bids[0][1], 3);
  assert.equal(view.latest.status, "live");
});

test("fast failures start a snapshot immediately but respect the retry limit", async (t) => {
  const view = setup(t);
  view.sockets[0].onerror();
  assert.equal(view.requests.length, 1);
  view.requests[0].resolve(new Response(null, { status: 503 }));
  await setImmediate();
  view.tick(1000);
  view.sockets[1].onerror();
  view.tick(1999);
  assert.equal(view.requests.length, 1);
  view.tick(1);
  assert.equal(view.requests.length, 2);
  assert.equal(view.latest.status, "connecting");
});

test("silent Gate socket falls back, then switches immediately to its own live pair", async (t) => {
  const view = setup(t, "O", "Gate");
  const [ws] = view.sockets;
  ws.onopen();
  assert.deepEqual(ws.subscription.payload, ["O_USDT", "20", "100ms"]);
  view.tick(599);
  assert.equal(view.requests.length, 0);
  view.tick(1);
  assert.equal(view.requests.length, 1);
  view.requests[0].resolve(Response.json({ symbol: "O", time: Date.now(), ...frame(1) }));
  await setImmediate();
  assert.equal(view.latest.status, "delayed");
  const update = {
    event: "update",
    channel: "spot.order_book",
    result: { ...frame(2), t: Date.now(), s: "BTC_USDT", l: "20" },
  };
  ws.receive(update);
  assert.equal(view.latest.status, "delayed");
  update.result.s = "O_USDT";
  ws.receive(update);
  assert.equal(view.latest.status, "live");
  assert.equal(view.latest.book.symbol, "O");
  assert.equal(view.latest.book.bids[0][1], 2);
});

test("stale books downgrade and expire even with a pending fallback", (t) => {
  const view = setup(t);
  view.sockets[0].receive(frame(1));
  view.tick(3000);
  assert.equal(view.latest.status, "delayed");
  assert.equal(view.requests.length, 1);
  view.tick(5000);
  assert.equal(view.sockets[0].closed, true);
  view.tick(4000);
  assert.equal(view.latest.status, "offline");
  assert.equal(view.latest.book, null);
  assert.equal(view.requests.length, 1);
});

test("suspending cancels pending work and stale callbacks cannot revive a retired book", async (t) => {
  const view = setup(t);
  const [ws] = view.sockets;
  ws.onerror();
  assert.equal(view.requests.length, 1);
  view.hide(true);
  assert.equal(view.requests[0].signal.aborted, true);
  view.tick(5000);
  assert.equal(view.sockets.length, 1);
  view.network(false);
  view.hide(false);
  assert.equal(view.latest.status, "offline");
  assert.equal(view.sockets.length, 1);
  view.network(true);
  view.network(true);
  assert.equal(view.sockets.length, 2);
  view.requests[0].resolve(Response.json({ symbol: "BTC", time: Date.now(), ...frame(1) }));
  await setImmediate();
  ws.receive(frame(2));
  assert.equal(view.latest.status, "connecting");
  const current = view.sockets[1];
  current.receive(frame(3));
  current.receive(frame(4));
  view.stop();
  view.hide(true);
  view.hide(false);
  view.tick(30000);
  assert.equal(view.latest.book.bids[0][1], 3);
  assert.equal(current.closed, true);
  assert.equal(view.sockets.length, 2);
  assert.equal(view.requests.length, 1);
});

test("the selected book uses the combined channel and opens its own socket only if silent",t=>{
  const channel=createDepthChannel();
  const view=setup(t,"BTC","Binance",channel);
  const fast="btcusdt@depth20@100ms";
  assert.equal(channel.initialStream(),fast);
  assert.equal(view.sockets.length,0);
  const messages=[];
  channel.open({readyState:1,send:text=>messages.push(JSON.parse(text))},fast);
  assert.equal(channel.route("ethusdt@depth20@100ms",frame(1)),false);
  assert.equal(channel.route("btcusdt@depth20",frame(1)),false);
  assert.equal(channel.route(fast,frame(2)),true);
  assert.equal(view.latest.status,"live");
  view.tick(20);
  channel.route(fast,frame(3));
  view.tick(80);
  assert.equal(view.latest.book.bids[0][1],3);
  assert.equal(view.requests.length,0);
  channel.close();
  assert.equal(view.latest.status,"delayed");
  assert.equal(view.requests.length,1);
  assert.equal(channel.route(fast,frame(8)),false);
  channel.open({readyState:1,send:text=>messages.push(JSON.parse(text))});
  assert.equal(messages[0].method,"SUBSCRIBE");
  channel.route(fast,frame(4));
  assert.equal(view.latest.status,"live");
  view.tick(8000);
  assert.equal(view.sockets.length,1);
  assert.equal(channel.route(fast,frame(8)),false);
  view.sockets[0].receive(frame(6));
  assert.equal(view.latest.book.bids[0][1],6);
  assert.equal(view.latest.status,"live");
  view.stop();
  channel.close();
});

test("a slightly fast snapshot clock cannot suppress the next live Binance book", async t => {
  const view = setup(t);
  view.tick(600);
  view.requests[0].resolve(Response.json({ symbol: "BTC", time: Date.now() + 3500, ...frame(1) }));
  await setImmediate();
  assert.equal(view.latest.status, "delayed");
  view.tick(1);
  view.sockets[0].receive(frame(2));
  assert.equal(view.latest.status, "live");
  assert.equal(view.latest.book.bids[0][1], 2);
});
