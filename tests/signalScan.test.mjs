import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Run the real route and client pagination with synthetic responses. Only the
// view's price icons and stylesheet are unnecessary for the client tests.
const source = (file) => new URL("../src/" + file, import.meta.url).href;
const client = source("features/SignalScan.tsx");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(source(specifier.slice(2) + ".ts"), context);
    if (specifier === "./market" || specifier === "./signals" || specifier === "../../markets/feed")
      return next(specifier + ".ts", context);
    if (specifier === "./assets.json")
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    if (specifier === "./Prices" || specifier === "./scan.module.css")
      return next("data:text/javascript,export const Coin=null,Delta=null;export default {}", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== client) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: "SignalScan.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
const { GET } = await import("../src/app/api/signals/scan/route.ts");
const { verifiedTail, advanceWindow } = await import("../src/lib/signalWindow.ts");
const { spotConditions } = await import("../src/features/signals.ts");
const { SYMBOLS } = await import("../src/lib/market.ts");
const { default: SignalScan, createScan, scanCoverage, scanSession } = await import(client);
hooks.deregister();

const minute = 60_000;
const hour = minute * 60;
const base = Date.UTC(2026, 11, 21);
const pageUrl = (minutes, index = 0) =>
  "http://localhost/api/signals/scan?interval=" + minutes + "&page=" + index;
const get = (minutes) => GET(new Request(pageUrl(minutes))).then((r) => r.json());

function candles(end, minutes, volume = 100, count = 30) {
  return Array.from({ length: count }, (_, i) => {
    const time = end - (count - i) * minutes * minute;
    const close = 100 + i;
    return [
      time,
      close,
      close + 1,
      close - 1,
      close,
      i === count - 1 ? volume : 100,
      time + minutes * minute - 1,
    ];
  });
}
function snapshot(body) {
  return Response.json(body, { headers: { Date: new Date(Date.now()).toUTCString() } });
}

function feeds(t, end, minutes) {
  const state = {
    catalogs: 0,
    prices: 0,
    complete: false,
    empty: false,
    delayed: false,
    mixed: false,
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/contracts")) {
      state.catalogs++;
      const symbols = state.empty ? [] : state.complete ? ["BTC", "ETH"] : ["BTC"];
      return snapshot(
        symbols.map((s) => ({
          name: s + "_USDT",
          status: "trading",
          type: "direct",
          mark_price: 100,
        })),
      );
    }
    if (pathname.endsWith("/ticker/price"))
      return snapshot(["BTC", "ETH"].map((s) => ({ symbol: s + "USDT", price: 100 })));
    if (pathname.endsWith("/contract_stats")) {
      const prior = { time: (end - (minutes + 1) * minute) / 1000, open_interest: 100 };
      const latest = { time: (end - minute) / 1000, open_interest: 110 };
      return snapshot(state.delayed ? [prior] : [prior, latest]);
    }
    assert.ok(pathname.endsWith("/klines"));
    state.prices++;
    const symbol = searchParams.get("symbol");
    if (symbol === "BTCUSDT" || symbol === "ETHUSDT") return snapshot(candles(end, minutes, 120));
    if (state.mixed && symbol === "SOLUSDT") return snapshot(candles(end, minutes, 200));
    if (state.mixed && symbol === "XRPUSDT") return snapshot(candles(end, minutes, 100, 7));
    return snapshot(candles(end, minutes));
  });
  return state;
}

test("a valid BTC contract cannot mask a missing ETH contract on the 15m scan", async (t) => {
  let now = base + 8_000;
  t.mock.method(Date, "now", () => now);
  const state = feeds(t, base, 15);
  const [first, shared] = await Promise.all([get(15), get(15)]);
  assert.deepEqual(shared, first);
  assert.equal(state.prices, 25);
  assert.equal(first.checked, 25);
  assert.deepEqual(
    first.matches.map((r) => r.symbol),
    ["BTC"],
  );
  assert.deepEqual(first.gaps, [{ symbol: "ETH", reason: "contract" }]);
  assert.equal(first.missingContracts, 1);
  assert.equal(first.missingInterest, 1);
  assert.equal(first.delayed, 0);
  assert.equal(first.retryAt, now + 5 * minute);
  state.complete = true;
  now = first.retryAt - 1;
  assert.deepEqual(await get(15), first);
  now++;
  const fresh = await get(15);
  assert.deepEqual(fresh.matches.map((r) => r.symbol).sort(), ["BTC", "ETH"]);
  assert.equal(fresh.retryAt, null);
  assert.equal(state.catalogs, 2);
  now += 5 * minute;
  assert.deepEqual(await get(15), fresh);
  assert.equal(state.prices, 25, "a contract retry must reuse the same closed spot readings");
});

test("delayed data uses three short retries without spending or postponing the catalog retry", async (t) => {
  const end = base + hour;
  let now = end + 8_000;
  t.mock.method(Date, "now", () => now);
  const state = feeds(t, end, 60);
  state.delayed = true;
  let page = await get(60);
  const catalogDue = now + 5 * minute;
  assert.equal(page.matches.length, 0);
  assert.equal(page.delayed, 1);
  assert.equal(page.missingInterest, 2);
  assert.equal(page.missingContracts, 1);
  for (let n = 0; n < 3; n++) {
    assert.equal(page.retryAt, now + [12_000, 25_000, 45_000][n]);
    now = page.retryAt;
    page = await get(60);
  }
  assert.equal(page.retryAt, catalogDue);
  assert.equal(state.catalogs, 1);
  now = catalogDue;
  assert.equal((await get(60)).retryAt, null);
  now += 15 * minute;
  await get(60);
  assert.equal(state.catalogs, 2);
  assert.equal(state.prices, 25, "OI-only retries must not look up already confirmed price history");
});

test("price-only rows and short histories do not trigger retries into the next close", async (t) => {
  const end = base + 2 * hour;
  t.mock.method(Date, "now", () => end + 9_000);
  const state = feeds(t, end, 5);
  state.mixed = true;
  const data = await get(5);
  assert.ok(data.matches.some((r) => r.symbol === "SOL" && r.pullbackRisk && r.oiChange === null));
  assert.equal(data.missingInterest, 1);
  assert.equal(data.skipped, 1);
  assert.equal(data.delayed, 0);
  assert.equal(data.retryAt, null);
  assert.equal(scanCoverage(data, false).evaluated, 23);
  assert.equal(scanCoverage(data, true).evaluated, 24);
  const watch = new Set(["BTC", "ETH", "SOL", "XRP", SYMBOLS[26]]);
  assert.equal(scanCoverage(data, false, watch).evaluated, 2);
  assert.equal(scanCoverage(data, true, watch).evaluated, 3);
  assert.equal(scanCoverage(data, true, new Set()).evaluated, 0);
});

test("the page deadline preserves finished rows and bounds the eight workers", async (t) => {
  const end = base + 3 * hour;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Date, "now", () => end + 9_000);
  let requests = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async () => {
    if (++requests > 1) await blocked;
    return snapshot(candles(end, 5));
  });
  const pending = get(5);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 9);
  t.mock.timers.tick(24_000);
  const data = await pending;
  assert.equal(data.skipped, 24);
  assert.equal(data.delayed, 24);
  assert.equal(data.next, 1);
  assert.equal(
    data.gaps.some((gap) => gap.symbol === "BTC"),
    false,
  );
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 9, "a late response cannot dispatch another job");
  assert.deepEqual(await get(5), data);
});

test("the route refuses a page completed across a candle boundary", async (t) => {
  const end = base + 4 * hour;
  let now = end + 5 * minute - 1;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () => {
    now = end + 5 * minute;
    return snapshot(candles(end, 5));
  });
  const response = await GET(new Request(pageUrl(5)));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("empty catalogs still recover before the next five-minute close", async (t) => {
  const end = base + 5 * hour;
  let now = end + 8_000;
  t.mock.method(Date, "now", () => now);
  const state = feeds(t, end, 5);
  state.empty = true;
  const first = await get(5);
  assert.equal(first.missingContracts, 2);
  assert.equal(first.retryAt, now + 45_000);
  state.empty = false;
  state.complete = true;
  now = first.retryAt;
  const recovered = await get(5);
  assert.equal(recovered.retryAt, null);
  assert.equal(recovered.matches.length, 2);
  assert.equal(state.catalogs, 2);
});

function page(index, extra = {}) {
  return Response.json({
    end: base,
    checked: Math.min((index + 1) * 25, SYMBOLS.length),
    total: SYMBOLS.length,
    matches: [],
    gaps: [],
    retryAt: null,
    ...extra,
  });
}
const pageIndex = (url) => Number(new URL(url, "http://localhost").searchParams.get("page"));

test("client continues through timeouts, replaces old pages and rechecks only due pages", async (t) => {
  let now = base + 10_000;
  t.mock.method(Date, "now", () => now);
  const calls = [];
  const catalogAt = now + 5 * minute;
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = pageIndex(url);
    calls.push(index);
    if (index === 1) throw new DOMException("Timeout", "TimeoutError");
    if (index === 0 && now < catalogAt)
      return page(index, {
        matches: [{ symbol: "BTC" }],
        gaps: [{ symbol: "ETH", reason: "contract" }],
        retryAt: catalogAt,
      });
    return page(index);
  });
  const run = createScan(15, base);
  const signal = new AbortController().signal;
  let last;
  const publish = (progress) => {
    last = progress;
  };
  assert.equal(await run(signal, publish), now + 45_000);
  assert.equal(last.checked, SYMBOLS.length);
  assert.equal(last.matches.length, 1);
  assert.equal(scanCoverage(last, false).unreachable, 25);
  assert.equal(scanCoverage(last, false).evaluated, SYMBOLS.length - 26);
  assert.equal(calls.length, Math.ceil(SYMBOLS.length / 25));
  calls.length = 0;
  now += 45_000;
  assert.equal(await run(signal, publish), catalogAt);
  assert.deepEqual(calls, [1]);
  now = catalogAt;
  assert.equal(await run(signal, publish), null);
  assert.deepEqual(calls, [1, 0]);
  assert.equal(last.matches.length, 0);
  assert.equal(scanCoverage(last, false).evaluated, SYMBOLS.length - 25);
  await run(signal, publish, true);
  assert.deepEqual(calls, [1, 0, 1]);
});

test("wrong-close and failed rechecks remove stale matches, and a rollover stops publication", async (t) => {
  let now = base + 10_000;
  t.mock.method(Date, "now", () => now);
  let first = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = pageIndex(url);
    if (index !== 0) return page(index);
    if (first) return page(index, { matches: [{ symbol: "BTC" }], retryAt: now + 45_000 });
    return page(index, { matches: [{ symbol: "ETH" }], end: base - 5 * minute });
  });
  const run = createScan(5, base);
  const signal = new AbortController().signal;
  let last;
  const publish = (progress) => {
    last = progress;
  };
  await run(signal, publish);
  assert.equal(last.matches.length, 1);
  first = false;
  now += 45_000;
  await run(signal, publish);
  assert.equal(last.matches.length, 0);
  assert.equal(scanCoverage(last, false).unreachable, 25);
  now += 5 * minute;
  await run(signal, () => assert.fail("crossed the close"));
});

test("a hidden tab resumes at the interrupted page without replaying completed pages", async (t) => {
  t.mock.method(Date, "now", () => base + 10_000);
  const controller = new AbortController();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = pageIndex(url);
    calls.push(index);
    if (index === 1 && !controller.signal.aborted) controller.abort();
    return page(index);
  });
  const run = createScan(5, base);
  const progress = [];
  const publish = (value) => progress.push(value.checked);
  await run(controller.signal, publish);
  assert.deepEqual(progress, [25]);
  await run(new AbortController().signal, publish);
  assert.deepEqual(calls.slice(0, 4), [0, 1, 1, 2]);
  assert.equal(progress.at(-1), SYMBOLS.length);
});

test("a stale retry timestamp cannot cause a busy loop or unlimited rechecks", async (t) => {
  let now = base + 8_000;
  t.mock.method(Date, "now", () => now);
  let hits = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = pageIndex(url);
    if (index) return page(index);
    if (++hits === 1) throw Error("Network unavailable");
    return page(index, { retryAt: base + 1_000 });
  });
  const run = createScan(60, base);
  const signal = new AbortController().signal;
  for (let n = 0; n < 5; n++) {
    const due = await run(signal, () => {});
    assert.equal(due, now + 45_000);
    assert.equal(await run(signal, () => {}), due);
    now = due;
  }
  assert.equal(await run(signal, () => {}), null);
  assert.equal(hits, 6);
});

test("the initial view states the selected timeframe and separates matches from evaluation", () => {
  const view = renderToStaticMarkup(
    createElement(SignalScan, {
      minutes: 60,
      watchlist: ["BTC"],
      symbol: "BTC",
      onInterval() {},
      onChoose() {},
    }),
  );
  assert.match(view, /1h only/);
  assert.match(view, /Single timeframe/);
  assert.match(view, /0 matched/);
  assert.match(view, /0 evaluated/);
  assert.match(view, /Watchlist only \(1\)/);
  assert.match(view, /role="progressbar"/);
});

test("a slow first page cannot block later matches or imply the wrong watchlist coverage", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Date, "now", () => base + 10000);
  const first = Promise.withResolvers();
  const later = Promise.withResolvers();
  const calls = [];
  let active = 0,
    peak = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const index = pageIndex(url);
    calls.push(index);
    peak = Math.max(peak, ++active);
    if (index === 0) await first.promise;
    if (index >= 2) await later.promise;
    active--;
    return page(index, { matches: [{ symbol: SYMBOLS[index * 25] }] });
  });
  const updates = [];
  const run = createScan(5, base);
  const task = run(new AbortController().signal, (progress) => updates.push(progress));
  t.mock.timers.tick(639);
  assert.deepEqual(calls, [0]);
  t.mock.timers.tick(1);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(calls, [0, 1, 2]);
  assert.equal(updates.length, 1);
  const early = updates[0];
  assert.equal(early.checked, 25);
  assert.deepEqual(early.matches, [{ symbol: SYMBOLS[25] }]);
  assert.equal(scanCoverage(early, false, new Set([SYMBOLS[1]])).evaluated, 0);
  assert.equal(scanCoverage(early, false, new Set([SYMBOLS[27]])).evaluated, 1);
  first.resolve();
  later.resolve();
  assert.equal(await task, null);
  assert.equal(peak, 2);
  assert.equal(calls.length, Math.ceil(SYMBOLS.length / 25));
  assert.equal(updates.at(-1).checked, SYMBOLS.length);
  assert.deepEqual(updates.at(-1).matches.slice(0, 2), [
    { symbol: SYMBOLS[0] },
    { symbol: SYMBOLS[25] },
  ]);
});

test("a scan revisited before the next close reuses finished work and respects page retries", async (t) => {
  let now = base + 15000;
  t.mock.method(Date, "now", () => now);
  let hits = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    hits++;
    return page(pageIndex(url), {
      retryAt: pageIndex(url) === 2 && now < base + 70000 ? base + 70000 : null,
    });
  });
  const view = scanSession(15, base);
  const signal = new AbortController().signal;
  const capture = (progress) => {
    view.progress = progress;
  };
  assert.equal(await view.run(signal, capture), base + 70000);
  const again = scanSession(15, base);
  assert.equal(again.progress.checked, SYMBOLS.length);
  assert.equal(await again.run(signal, () => assert.fail("redundant scan")), base + 70000);
  assert.equal(hits, Math.ceil(SYMBOLS.length / 25));
  assert.equal(scanSession(5, base).progress.checked, 0);
  now = base + 70000;
  assert.equal(await again.run(signal, capture), null);
  assert.equal(hits, Math.ceil(SYMBOLS.length / 25) + 1);
  assert.equal(scanSession(15, base + 15 * minute).progress.checked, 0);
});

test("one delayed close retries just its market and never carries over to a new candle", async (t) => {
  const end = base + 7 * hour;
  let now = end + 9_000;
  t.mock.method(Date, "now", () => now);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const pair = new URL(url).searchParams.get("symbol");
    requests.push(pair);
    const close = Math.floor(now / (5 * minute)) * (5 * minute);
    const late = pair === "SOLUSDT" && now < end + 20_000;
    return snapshot(candles(late ? close - 5 * minute : close, 5));
  });
  const page = await get(5);
  assert.deepEqual(page.gaps, [{ symbol: "SOL", reason: "latePrice" }]);
  assert.equal(requests.length, 25);
  assert.equal(page.checked, 25);
  assert.equal("waiting" in page, false);
  assert.equal(page.retryAt, now + 12_000);
  now = page.retryAt;
  const [recovered, shared] = await Promise.all([get(5), get(5)]);
  assert.deepEqual(shared, recovered);
  assert.deepEqual(requests.slice(25), ["SOLUSDT"]);
  assert.equal(recovered.checked, 25);
  assert.deepEqual(recovered.gaps, []);
  assert.equal(recovered.retryAt, null);
  now = end + 5 * minute + 9_000;
  const next = await get(5);
  assert.equal(next.end, end + 5 * minute);
  assert.equal(requests.length, 51);
});

function series(end, minutes, active = true) {
  const length = minutes * minute;
  const bars = Array.from({ length: 120 }, (_, i) => {
    const time = end - (120 - i - (active ? 1 : 0)) * length;
    const n = time / length;
    const open = 1000 + Math.sin(n * 0.21) * 20;
    const close = open + Math.cos(n * 0.21) * 4;
    return {
      time: time / 1000,
      open,
      high: open + 5,
      low: open - 5,
      close,
      volume: 10 + (n % 13),
      closed: time < end,
    };
  });
  return bars;
}

test("four-bar extensions reproduce full Signal windows and calculations, with or without a live bar", () => {
  for (const minutes of [5, 15, 60]) {
    const length = minutes * minute;
    let cached = verifiedTail(series(base, minutes), base, length);
    for (let step = 1; step <= 40; step++) {
      const end = base + step * length;
      const full = series(end, minutes, step % 2 === 0);
      const next = advanceWindow(cached, full.slice(-4), end, length);
      assert.deepEqual(next, verifiedTail(full, end, length));
      const reading = spotConditions(full, minutes, end);
      assert.notEqual(reading.state, "Unavailable");
      assert.deepEqual(spotConditions(next, minutes, end), reading);
      cached = next;
    }
  }
});

test("repaired prices or volumes, missing history, duplicates and unfinished closes invalidate an extension", () => {
  const length = 5 * minute;
  const end = base + length;
  const saved = verifiedTail(series(base, 5), base, length);
  const rows = series(end, 5).slice(-4);
  assert.equal(advanceWindow(saved, rows.slice(-3), end, length), undefined);
  assert.equal(advanceWindow(saved, rows, end + length, length), undefined);
  for (const [index, field, value] of [
    [0, "volume", 35],
    [1, "close", 999],
    [0, "open", 997],
    [0, "low", 870],
    [1, "high", 1200],
    [0, "time", rows[1].time],
    [0, "closed", false],
    [2, "time", rows[1].time],
    [2, "closed", false],
    [2, "volume", -1],
    [2, "high", NaN],
    [2, "close", Infinity],
  ]) {
    const copy = structuredClone(rows);
    copy[index][field] = value;
    assert.equal(advanceWindow(saved, copy, end, length), undefined, field);
  }
});

test("a full scan reuses only consecutive closed intervals, repairs one changed market and periodically renews history", async (t) => {
  const start = base + 10 * hour;
  const length = 5 * minute;
  let now = start + 3000;
  t.mock.method(Date, "now", () => now);
  const requested = [];
  let repaired = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams: p } = new URL(url);
    if (!pathname.endsWith("/klines")) throw new Error("unrelated request");
    const limit = Number(p.get("limit")),
      pair = p.get("symbol");
    requested.push([pair, limit]);
    const close = now - (now % length);
    const bars = series(close, 5)
      .slice(-limit)
      .map((b) => [b.time * 1000, b.open, b.high, b.low, b.close, 100, b.time * 1000 + length - 1]);
    if (repaired && pair === "BTCUSDT") bars.at(-3)[5] = 105;
    return snapshot(bars);
  });
  async function run(offset) {
    requested.length = 0;
    now = start + offset * length + 3000;
    const page = await get(5);
    assert.equal(page.end, start + offset * length);
    assert.equal(page.checked, 25);
    assert.equal(page.skipped, 0);
    assert.equal("histories" in page, false);
    return requested.map(([, limit]) => limit);
  }
  assert.deepEqual(await run(0), Array(25).fill(120));
  assert.deepEqual(await run(1), Array(25).fill(4));
  repaired = true;
  const second = await run(2);
  assert.equal(second.length, 26);
  assert.deepEqual(
    requested.filter(([, n]) => n === 120),
    [["BTCUSDT", 120]],
  );
  repaired = false;
  assert.deepEqual(await run(4), Array(25).fill(120), "skipped close");
  for (let i = 5; i < 16; i++) assert.deepEqual(await run(i), Array(25).fill(4));
  assert.deepEqual(await run(16), Array(25).fill(120), "periodic reconciliation");
});

test("a 500-market rollover validates all pairs on both venues using four rows each", async (t) => {
  const start = base + 24 * hour;
  const length = 15 * minute;
  let now = start + 9000;
  const counts = new Map();
  let rows = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams: p } = new URL(url);
    const gate = pathname.endsWith("/candlesticks");
    if (!gate && !pathname.endsWith("/klines")) throw new Error("unrelated request");
    const limit = Number(p.get("limit"));
    const name = gate ? "Gate" : "Binance";
    const pair = name + "/" + (p.get("symbol") ?? p.get("currency_pair"));
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
    const close = now - (now % length);
    const bars = series(close, 15)
      .slice(-limit)
      .map((b) =>
        gate
          ? [
              String(b.time),
              "10000",
              String(b.close),
              String(b.high),
              String(b.low),
              String(b.open),
              "100",
              String(b.closed),
            ]
          : [b.time * 1000, b.open, b.high, b.low, b.close, 100, b.time * 1000 + length - 1],
      );
    rows += bars.length;
    return snapshot(bars);
  });
  async function run() {
    counts.clear();
    rows = 0;
    for (let page = 0; page < 20; page += 2) {
      const pages = await Promise.all(
        [page, page + 1].map((n) => GET(new Request(pageUrl(15, n))).then((r) => r.json())),
      );
      for (const data of pages) {
        assert.equal(data.skipped, 0);
        assert.deepEqual(data.gaps, []);
        assert.equal(data.end, now - 9000);
      }
    }
    assert.equal(counts.size, 500);
    assert.ok([...counts].some(([pair]) => pair.startsWith("Gate/")));
    assert.ok([...counts].some(([pair]) => pair.startsWith("Binance/")));
    assert.ok([...counts].every(([, count]) => count === 1));
  }
  await run();
  assert.equal(rows, 60000);
  now += length;
  await run();
  assert.equal(rows, 2000);
});

test("the scanner can recover one dropped Binance history from a fully verified Bybit market", async t => {
  const end = base + 87 * hour;
  t.mock.method(Date, "now", () => end + 12500);
  const attempts = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    const symbol = searchParams.get("symbol");
    if (pathname.endsWith("/klines")) {
      if (symbol === "BTCUSDT" || symbol === "ETHUSDT") return new Response(null, { status: 400 });
      return snapshot(candles(end, 5));
    }
    if (pathname.endsWith("/kline")) {
      attempts.push(symbol);
      const list = candles(end, 5, 200, symbol === "BTCUSDT" ? 120 : 60).reverse();
      return snapshot({ retCode: 0, time: Date.now(), result: { category: "spot", symbol, list } });
    }
    return new Response(null, { status: 400 });
  });
  const data = await get(5);
  assert.deepEqual(attempts.sort(), ["BTCUSDT", "ETHUSDT"]);
  assert.ok(data.matches.some(r => r.symbol === "BTC" && r.spotSource === "Bybit" && r.pullbackRisk));
  assert.equal(data.matches.some(r => r.symbol === "ETH"), false);
  assert.ok(data.gaps.some(g => g.symbol === "ETH" && g.reason === "latePrice"));
});
