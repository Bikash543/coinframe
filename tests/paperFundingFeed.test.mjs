import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  applyFunding,
  createFundingFeed,
  createGateReferences,
  flagUnverifiedCloses,
  knownFunding,
  knownReference,
} from "../src/features/paperFunding.ts";

const now = Date.UTC(2026, 10, 3);
const hour = 3_600_000;
const row = { time: now - 1000, rate: 0.001, markPrice: 100 };
const quote = (symbol, asOf = Date.now()) => ({
  symbol,
  asOf,
  rate: -0.05,
  nextFundingTime: asOf + hour,
  history: [row],
});
const position = {
  id: "a",
  symbol: "BTC",
  side: "Long",
  opened: now - 2000,
  entry: 100,
  margin: 100,
  leverage: 5,
  fundingEnabled: true,
};
const account = { balance: 500, positions: [position], pending: [], history: [] };

function setup(t, create = (report) => createFundingFeed(report, () => "Binance")) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  const view = {
    requests: [],
    data: new Map(),
    respond: (symbol) => Response.json(quote(symbol)),
    async tick(ms = 0) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    online(connected) {
      navigator.onLine = connected;
      window.dispatchEvent(new Event(connected ? "online" : "offline"));
    },
  };
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    const symbol = new URL(path, "https://test.local").searchParams.get("symbol");
    view.requests.push({ symbol, signal, path });
    return view.respond(symbol);
  });
  const feed = create((data) => {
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

test("keeps unchanged symbols queued or in flight once and cancels removed markets", async (t) => {
  const view = setup(t);
  const slow = Promise.withResolvers();
  view.respond = () => slow.promise;
  view.select(["BTC"]);
  view.stop();
  view.select(["SOL", "ETH", "SOL", "BTC", "XRP"]);
  await view.tick();
  const symbols = () => view.requests.map((request) => request.symbol);
  assert.deepEqual(symbols(), ["SOL", "ETH", "BTC"]);
  view.respond = (symbol) => Response.json(quote(symbol));
  view.select(["ARB", "ETH", "BTC", "XRP"]);
  await view.tick();
  assert.deepEqual(symbols(), ["SOL", "ETH", "BTC", "ARB", "XRP"]);
  assert.deepEqual(
    view.requests.slice(0, 3).map((r) => r.signal.aborted),
    [true, false, false],
  );
  slow.resolve(Response.json(quote("SOL")));
  await view.tick();
  assert.equal(view.data.has("SOL"), false);
  assert.equal(view.data.get("ETH"), "unavailable");
  assert.ok(knownFunding(view.data, "ARB", now));
  view.select(["XRP"]);
  await view.tick();
  view.select(["ARB", "ETH", "XRP"]);
  await view.tick();
  assert.equal(view.requests.length, 5);
});

test("visibility and connectivity suspend work, ignore late results and resume only due symbols", async (t) => {
  const view = setup(t);
  const slow = Promise.withResolvers();
  const respond = view.respond;
  view.respond = (symbol) => (symbol === "BTC" ? slow.promise : respond(symbol));
  view.select(["BTC", "ETH"]);
  await view.tick();
  view.hide(true);
  assert.ok(view.requests[0].signal.aborted);
  view.online(false);
  view.hide(false);
  await view.tick(20_000);
  assert.equal(view.requests.length, 2);
  view.respond = respond;
  view.online(true);
  view.hide(false);
  await view.tick();
  assert.equal(view.requests.length, 3);
  assert.equal(view.requests[2].symbol, "BTC");
  const fresh = view.data;
  slow.resolve(Response.json(quote("BTC", now)));
  await view.tick();
  assert.equal(view.data, fresh);
  await view.tick(39_999);
  assert.equal(view.requests.length, 3);
  await view.tick(1);
  assert.equal(view.requests[3].symbol, "ETH");
  view.stop();
  view.hide(false);
  view.online(true);
  await view.tick(120_000);
  assert.equal(view.requests.length, 4);
});

test("rechecks a delayed settlement after the route cooldown and charges the posted mark once", async (t) => {
  const view = setup(t);
  const deadline = now + 2300;
  view.respond = (symbol) => Response.json({ ...quote(symbol), nextFundingTime: deadline });
  view.select(["BTC"]);
  await view.tick();
  const paid = applyFunding(account, view.data, now);
  assert.equal(paid.positions[0].fundingPaid, 0.5);
  await view.tick(2300);
  assert.equal(knownFunding(view.data, "BTC", Date.now()), null);
  view.respond = () => new Response(null, { status: 503 });
  await view.tick(1000);
  assert.equal(view.data.get("BTC"), "unavailable");
  assert.equal(applyFunding(paid, view.data, Date.now()), paid);
  await view.tick(4999);
  assert.equal(view.requests.length, 2);
  view.respond = (symbol) =>
    Response.json({
      ...quote(symbol),
      history: [row, { ...row, time: deadline, markPrice: 110 }],
    });
  await view.tick(1);
  assert.equal(view.requests.length, 3);
  const caughtUp = applyFunding(paid, view.data, Date.now());
  assert.equal(caughtUp.positions[0].fundingPaid, 1.05);
  assert.equal(applyFunding(caughtUp, view.data, Date.now()), caughtUp);
});

test("a non-Binance listing needs no funding request or symbol guess", async (t) => {
  const view = setup(t, (report) =>
    createFundingFeed(report, (symbol) => (symbol === "MNT" ? "Gate" : "Binance")),
  );
  view.select(["MNT", "BTC"]);
  await view.tick();
  assert.deepEqual(
    view.requests.map((request) => request.symbol),
    ["BTC"],
  );
  assert.equal(view.data.get("MNT"), "unsupported");
  assert.ok(knownFunding(view.data, "BTC", now));
});

test("switching markets preserves unsupported and unavailable retry deadlines", async (t) => {
  const view = setup(t);
  view.respond = (symbol) => new Response(null, { status: symbol === "BTC" ? 404 : 503 });
  view.select(["BTC", "ETH"]);
  await view.tick();
  assert.equal(view.data.get("BTC"), "unsupported");
  assert.equal(view.data.get("ETH"), "unavailable");
  const before = view.data;
  view.select([]);
  await view.tick(29_999);
  view.select(["BTC", "ETH"]);
  await view.tick();
  assert.equal(view.requests.length, 2);
  await view.tick(1);
  assert.equal(view.requests.length, 3);
  assert.equal(view.requests[2].symbol, "ETH");
  assert.equal(view.data, before);
  view.select(["BTC"]);
  await view.tick();
  await view.tick(570_000);
  assert.equal(view.requests[3].symbol, "BTC");
});

test("invalid context cannot verify a close or trigger fees, including malformed pre-entry history", () => {
  const next = {
    ...account,
    positions: [],
    history: [{ ...position, closed: now, fundingThrough: row.time }],
  };
  assert.equal(knownFunding(undefined, "BTC", now), null);
  const good = quote("BTC", now);
  const bad = [
    null,
    "unavailable",
    "unsupported",
    { ...good, symbol: "SOL" },
    { ...good, asOf: now + 5001 },
    { ...good, asOf: now - 120_000 },
    { ...good, nextFundingTime: Number.MAX_SAFE_INTEGER },
    { ...good, rate: "0" },
    ...[
      null,
      "bad",
      [],
      [null],
      [row, row],
      [row, null],
      [{ ...row, time: now - 8 * hour }],
      [{ ...row, time: now - 3_000, markPrice: 0 }, row],
      [{ ...row, time: now - 9 * hour }, row],
    ].map((history) => ({ ...good, history })),
  ];
  for (const feed of bad) {
    const data = new Map([["BTC", feed]]);
    assert.equal(knownFunding(data, "BTC", now), null);
    assert.equal(applyFunding(account, data, now), account);
    assert.ok(flagUnverifiedCloses(account, next, data).history[0].fundingIncomplete);
  }
  assert.equal(flagUnverifiedCloses(account, next, new Map([["BTC", good]])), next);
});

test("the reference expires independently and never reaches paper settlement", async (t) => {
  const view = setup(t, createGateReferences);
  const funding = { asOf: now, next: now + hour, rate: 0.001 };
  view.respond = (symbol) => Response.json({ symbol, contract: "BTC_USDT", funding });
  view.select(["BTC"]);
  await view.tick();
  assert.match(view.requests[0].path, /^\/api\/derivatives\?view=funding&symbol=BTC$/);
  view.hide(false);
  await view.tick();
  assert.equal(view.requests.length, 1);
  assert.deepEqual(knownReference(view.data.get("BTC"), now), funding);
  assert.equal(applyFunding(account, view.data, now), account);
  assert.equal(knownReference(funding, now + 60_000), null);
  assert.equal(knownReference({ ...funding, asOf: undefined }, now), null);
  assert.equal(knownReference({ ...funding, next: Number.MAX_SAFE_INTEGER }, now), null);
  view.respond = () => Response.json({ symbol: "ETH", contract: "ETH_USDT", funding });
  await view.tick(30_000);
  assert.equal(view.data.get("BTC"), null);
});
