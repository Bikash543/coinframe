import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/"))
      return next(new URL("../src/" + specifier.slice(2) + ".ts", import.meta.url).href, context);
    if (specifier === "./market") return next("./market.ts", context);
    if (specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    return next(specifier, context);
  },
});
const { GET } = await import("../src/app/api/derivatives/route.ts");
const { TRACKED } = await import("../src/lib/market.ts");
hooks.deregister();

const minute = 60_000;
const hour = minute * 60;
const start = Date.UTC(2026, 11, 18);
const request = (query) => GET(new Request("http://localhost/api/derivatives?" + query));
const read = async (query) => (await request(query)).json();
const tick = () => new Promise((done) => setImmediate(done));

function snapshot(body, time = Date.now(), extra = {}) {
  return Response.json(body, { headers: { Date: new Date(time).toUTCString(), ...extra } });
}

function stats(end, length = 1) {
  return Array.from({ length }, (_, i) => ({
    time: end / 1000 - (i + 1) * 60,
    long_liq_usd: 10,
    short_liq_usd: 20,
    long_taker_size: 12,
    short_taker_size: 11,
    lsr_account: 1,
    top_lsr_account: 1,
    mark_price: 100,
    open_interest_usd: 250,
  }));
}

function feed(t, now, symbols = ["BTC"]) {
  const state = { now, calls: [], next: now + hour };
  t.mock.method(Date, "now", () => state.now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    const endpoint = pathname.split("/").at(-1);
    const contract = searchParams.get("contract") ?? endpoint;
    const name = (s) => ({ name: s + "_USDT", status: "trading", type: "direct", mark_price: 100 });
    if (endpoint === "contracts") return snapshot(symbols.map(name));
    if (endpoint === "price") return snapshot(symbols.map((s) => ({ symbol: s + "USDT", price: 100 })));
    state.calls.push(endpoint);
    if (endpoint === "contract_stats") return state.stats(contract);
    if (endpoint === "funding_rate") return state.history(contract);
    return state.quote(contract);
  });
  state.stats = () => snapshot(stats(state.now - (state.now % minute)));
  state.history = () => snapshot([{ t: (state.next - hour) / 1000, r: "-0.0001" }]);
  state.quote = (name) =>
    snapshot({
      name,
      status: "trading",
      type: "direct",
      funding_rate: "0.00025",
      funding_interval: 3600,
      funding_next_apply: state.next / 1000,
    });
  return state;
}

test("crossing a close cannot promote a provisional row or delay the next minute", async (t) => {
  const end = start + hour;
  const state = feed(t, end - 500);
  state.stats = () => {
    state.now = end + 1000;
    return snapshot(stats(end, 2));
  };
  const before = await read("symbol=btc");
  assert.deepEqual(
    before.points.map((p) => p.time),
    [end - minute],
  );
  const [first, second] = await Promise.all([read("symbol=BTC"), read("symbol=btc")]);
  assert.deepEqual(first, second);
  assert.equal(first.points.at(-1).time, end);
  assert.equal(state.calls.filter((c) => c === "contract_stats").length, 2);
});

test("the earliest exchange timestamp and matching contract bound every minute", async (t) => {
  const end = start + 2 * hour;
  const state = feed(t, end + 1000);
  state.stats = () =>
    snapshot(
      [...stats(end, 2), { ...stats(end - minute)[0], contract: "ETH_USDT", open_interest_usd: 99 }],
      state.now,
      { "X-Out-Time": String((end - 100) * 1000) },
    );
  state.history = () => snapshot([{ t: end / 1000, r: 0.2, contract: "ETH_USDT" }]);
  const data = await read("symbol=BTC");
  assert.deepEqual(
    data.points.map((p) => [p.time, p.oi]),
    [[end - minute, 250]],
  );
  assert.deepEqual(data.fundingHistory, []);
  assert.ok(data.funding);
  state.now += 16_000;
  state.stats = () => Response.json(stats(end));
  assert.deepEqual((await read("symbol=BTC")).points, []);
});

test("funding-only reads share the quote and refresh both caches at settlement", async (t) => {
  const end = start + 3 * hour;
  const state = feed(t, end - 5000);
  state.next = end;
  const quote = await read("symbol=BTC&view=funding");
  assert.deepEqual(state.calls, ["BTC_USDT"]);
  assert.equal(quote.funding.next, end);
  assert.deepEqual(quote.points, []);
  const before = await read("symbol=BTC");
  assert.equal(before.fundingHistory[0].time, end - hour);
  state.now = end + 1000;
  state.next += hour;
  const after = await read("symbol=BTC");
  assert.equal(after.funding.next, end + hour);
  assert.equal(after.fundingHistory[0].time, end);
  assert.equal(state.calls.filter((c) => c === "BTC_USDT").length, 2);
});

test("a full overview shares requests with detail and waits for the next completed minute", async (t) => {
  const end = start + 4 * hour;
  const state = feed(t, end + 1000, TRACKED);
  state.stats = () => snapshot(stats(state.now - (state.now % minute), 241));
  const [overview, duplicate, detail] = await Promise.all([
    read("view=overall"),
    read("view=overall"),
    read("symbol=BTC"),
  ]);
  assert.deepEqual(duplicate, overview);
  assert.equal(detail.points.length, 241);
  assert.ok(overview.windows.every((w) => w.stats.count === TRACKED.length && w.through === end));
  const count = () => state.calls.filter((c) => c === "contract_stats").length;
  assert.equal(count(), TRACKED.length);
  state.now += 31_000;
  assert.deepEqual(await read("view=overall"), overview);
  assert.equal(count(), TRACKED.length);
  state.now = end + minute;
  const fresh = await read("view=overall");
  assert.ok(fresh.windows.every((w) => w.through === state.now));
  assert.equal(count(), 2 * TRACKED.length);
});

test("the overview deadline preserves finished contracts and stops dispatching work", async (t) => {
  const end = start + 5 * hour;
  const state = feed(t, end + 1000, TRACKED);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => (ms === 12_500 ? deadline.signal : timeout(ms)));
  const pending = Promise.withResolvers();
  state.stats = async (contract) => {
    if (contract !== "BTC_USDT") await pending.promise;
    return snapshot(stats(end, 16));
  };
  const load = read("view=overall");
  await tick();
  assert.equal(state.calls.length, 7);
  deadline.abort();
  const sample = await load;
  assert.equal(sample.windows[0].stats.count, 1);
  assert.equal(sample.windows[0].stats.bias, "Insufficient data");
  pending.resolve();
  await tick();
  assert.equal(state.calls.length, 7);
});

test("a throttle stops other requests while a failed history leaves usable data intact", async (t) => {
  const end = start + 6 * hour;
  const state = feed(t, end, ["BTC", "ETH"]);
  state.history = () =>
    new Response(null, {
      status: 429,
      headers: { "Retry-After": new Date(end + 45_000).toUTCString() },
    });
  const btc = await read("symbol=BTC");
  assert.equal(btc.points.length, 1);
  assert.ok(btc.funding);
  assert.deepEqual(btc.fundingHistory, []);
  state.now += 25_000;
  assert.equal((await read("symbol=ETH&view=funding")).funding, null);
  assert.equal(state.calls.length, 3);
  state.now = end + 45_000;
  assert.ok((await read("symbol=ETH&view=funding")).funding);
  assert.equal(state.calls.length, 4);
});

test("a late history cannot replace the new settlement, even when replies arrive out of order", async (t) => {
  const end = start + 7 * hour;
  const state = feed(t, end - 1000);
  state.next = end;
  const pending = Promise.withResolvers();
  const normal = state.history;
  state.history = () => pending.promise;
  const early = read("symbol=BTC");
  await tick();
  state.now = end + 1000;
  state.next = end + hour;
  state.history = normal;
  const current = await read("symbol=BTC");
  assert.equal(current.fundingHistory.at(-1).time, end);
  pending.resolve(snapshot([{ t: (end - hour) / 1000, r: "0.0001" }]));
  assert.equal((await early).funding, null);
  assert.deepEqual(await read("symbol=BTC"), current);
});

test("an unusable sample returns an uncached failure and can recover on retry", async (t) => {
  const end = start + 8 * hour;
  const state = feed(t, end + 1000);
  const empty = await request("view=overall");
  assert.equal(empty.status, 503);
  assert.equal(empty.headers.get("Cache-Control"), "no-store");
  state.now += 16_000;
  state.stats = () => snapshot(stats(end, 16));
  const recovered = await read("view=overall");
  assert.equal(recovered.windows[0].stats.count, 1);
});

test("a late funding quote cannot keep pre-settlement history in the next cycle", async (t) => {
  const end = start + 9 * hour + 2 * minute;
  const state = feed(t, end - 1000);
  state.next = end;
  const normal = state.quote;
  const oldQuote = normal("BTC_USDT");
  const pending = Promise.withResolvers();
  state.quote = () => pending.promise;
  const early = read("symbol=BTC");
  await tick();

  state.now = end + 1000;
  state.next = end + hour;
  state.quote = normal;
  pending.resolve(oldQuote);
  const before = await early;
  assert.equal(before.funding, null);
  assert.equal(before.fundingHistory.at(-1).time, end - hour);

  const [first, duplicate] = await Promise.all([read("symbol=BTC"), read("symbol=BTC")]);
  assert.equal(first.funding.next, end + hour);
  assert.equal(first.fundingHistory.at(-1).time, end);
  assert.deepEqual(duplicate, first);
  assert.equal(state.calls.filter((c) => c === "funding_rate").length, 2);
});

test("a new settlement does not wait for an earlier quote and history still in flight", async (t) => {
  const end = start + 10 * hour + 3 * minute;
  const state = feed(t, end - 1000);
  state.next = end;
  const { quote, history } = state;
  const pending = Promise.withResolvers();
  const oldQuote = quote("BTC_USDT");
  const oldHistory = history();
  state.quote = () => pending.promise.then(() => oldQuote);
  state.history = () => pending.promise.then(() => oldHistory);
  const early = read("symbol=BTC");
  await tick();

  state.now = end + 1000;
  state.next = end + hour;
  state.quote = quote;
  state.history = history;
  const fresh = read("symbol=BTC");
  await tick();
  assert.equal(state.calls.filter((c) => c === "funding_rate").length, 2);
  assert.equal(state.calls.filter((c) => c === "BTC_USDT").length, 2);
  pending.resolve();
  const current = await fresh;
  assert.equal(current.funding.next, end + hour);
  assert.equal(current.fundingHistory.at(-1).time, end);
  assert.equal((await early).funding, null);
  assert.deepEqual(await read("symbol=BTC"), current);
});
