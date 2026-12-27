import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readCandles } from "../src/features/archiveCandles.ts";
import {
  HISTORY,
  HOLD,
  MIN_TRIALS,
  MAX_AGE,
  SCALP_MODEL,
  scalpEndpoint,
  STEP,
  entryScreen,
  passesFocus,
  pricePlan,
  makeEvidence,
  netReturn,
  readScalp,
  regime,
  replayScalps,
  scanScalp,
  settle,
  studyFor,
  summarizeScalps,
  touched,
} from "../src/lib/scalp.ts";
import {
  radarMode,
  radarRatio,
  scalpDestination,
  updateScalpQuery,
} from "../src/features/scalpNavigation.ts";
import {
  selectMode,
  selectRatio,
  parseUniverse,
  RANK_TTL,
  PAGE_SIZE,
  reusableRadarPage,
  settledRadarPage,
} from "../src/lib/scalpRanks.ts";
import fixtures from "../src/lib/scalpEvidence.json" with { type: "json" };

const t = 1800000000;
const candle = (i, open = 100, high = open, low = open, close = open, volume = 42) => ({
  time: t + i * 300,
  open,
  high,
  low,
  close,
  volume,
});
const base = Array.from({ length: 60 }, (_, i) =>
  candle(i, 100 + i * 0.025, 100 + i * 0.025 + 0.06, 100 + i * 0.025 - 0.04, 100 + i * 0.025 + 0.02),
);
base.push(candle(60, 101.5, 101.7, 101.48, 101.68, 100));
const now = t + base.length * STEP;
const plan = scanScalp(base, now, 101.68)?.plan;
const long = { ...plan, side: "Long", entry: 100, stop: 99, target: 101.5, time: t };
const short = { ...long, side: "Short", stop: 101, target: 98.5 };

test("breakout input uses only trailing closed bars and a next-open reference", () => {
  assert.equal(plan.side, "Long");
  assert.equal(plan.pattern, "Breakout");
  assert.equal(plan.time, now);
  assert.ok(plan.leverage >= 1 && plan.leverage <= 5 && plan.risk * plan.leverage <= 3);
  assert.equal(plan.ratio, 2);
  assert.ok(Math.abs(plan.reward / plan.risk - 2) < 1e-9);
  const reverse = base.map((b) => ({
    ...b,
    open: 200 - b.open,
    high: 200 - b.low,
    low: 200 - b.high,
    close: 200 - b.close,
  }));
  assert.equal(scanScalp(reverse, now, 98.32)?.plan.side, "Short");
  assert.equal(readScalp(base.slice(0, HISTORY - 1), now, 101.68), null);
  assert.equal(scanScalp(base, now, 102.25)?.plan, null);
  assert.equal(scanScalp(base, now + STEP, 101.68), null);
  assert.equal(scanScalp([...base.slice(0, -1), { ...base.at(-1), closed: false }], now, 101.68), null);
  assert.equal(scanScalp([...base.slice(0, -1), { ...base.at(-1), volume: NaN }], now, 101.68), null);
  assert.equal(scanScalp(base, now, NaN), null);
  const next = [...base, candle(61, 101.68, 101.85, 101.68, 101.82, 110)];
  assert.ok(readScalp(next, now + STEP, 101.82)?.plan);
  assert.equal(scanScalp(next, now + STEP, 101.82).plan, null);
  assert.equal(regime(0.119), "Calm");
  assert.equal(regime(0.12), "Normal");
  assert.equal(regime(0.25), "Fast");
});

test("replay can't inspect a future high or low before entering, skips incomplete windows", () => {
  const later = Array.from({ length: HOLD }, (_, i) => candle(61 + i, 101.68));
  const a = replayScalps([...base, ...later]);
  assert.equal(a.length, 1);
  assert.equal(a[0][7], "Unresolved");
  assert.equal(a[0][9], 6);
  later[0].high = plan.target + 0.01;
  const b = replayScalps([...base, ...later]);
  assert.equal(b[0][7], "Target");
  assert.deepEqual(b[0].slice(0, 7), a[0].slice(0, 7));
  assert.equal(replayScalps([...base, ...later.slice(0, 4)]).length, 0);
  assert.equal(replayScalps([...base, ...later.slice(0, 3), ...later.slice(4), candle(67)]).length, 0);
  assert.equal(replayScalps([...base, ...later.slice(0, 5), { ...later[5], closed: false }]).length, 0);
});

test("adverse gaps, capped favorable gaps and stop-first ties apply to both sides", () => {
  assert.deepEqual(touched(long, candle(0, 100, 102, 97)), { outcome: "Stop", exit: 99 });
  assert.deepEqual(touched(short, candle(0, 100, 102, 97)), { outcome: "Stop", exit: 101 });
  assert.deepEqual(touched(long, candle(1, 97, 104, 96)), { outcome: "Stop", exit: 97 });
  assert.deepEqual(touched(short, candle(1, 103, 104, 89)), { outcome: "Stop", exit: 103 });
  assert.deepEqual(touched(long, candle(1, 103, 104, 91)), { outcome: "Target", exit: 101.5 });
  assert.deepEqual(touched(short, candle(1, 95, 104, 91)), { outcome: "Target", exit: 98.5 });
  assert.equal(settle(long, [candle(0), candle(2, 98)]), null);
  assert.equal(settle(short, [candle(0), candle(1, 103)])[8], 103);
  assert.equal(settle(long, [candle(0, 105)]), null);
  for (const side of ["Long", "Short"]) assert.ok(Math.abs(netReturn(side, 100, 100) + 0.12) < 1e-9);
});

test("target hits differ from profits, small cohorts and stale/other venues do not get predictions", () => {
  const timeout = settle(
    long,
    Array.from({ length: 6 }, (_, i) => candle(i, 100, 100.5, 100, 100.5)),
  );
  const winner = settle(long, [candle(0, 100, 102)]);
  const study = summarizeScalps([timeout, ...Array(MIN_TRIALS - 1).fill(winner)]);
  assert.equal(study.hits, 29);
  assert.equal(study.positive, 30);
  assert.ok(study.interval[0] < study.estimate && study.estimate < study.interval[1]);
  assert.equal(summarizeScalps(Array(MIN_TRIALS - 1).fill(winner)).estimate, null);
  assert.equal(summarizeScalps([]).mean, null);
  const archive = {
    source: "Binance",
    ratio: 2,
    end: t,
    sets: { [long.pattern + long.side + long.regime]: study },
  };
  assert.equal(studyFor(long, "Binance", archive), study);
  assert.equal(studyFor(long, "Bybit", archive), null);
  assert.equal(studyFor({ ...long, time: t - 300 }, "Binance", archive), null);
  assert.equal(studyFor({ ...long, time: t + MAX_AGE + 300 }, "Binance", archive), null);
  assert.equal(studyFor({ ...long, regime: "Fast" }, "Binance", archive), null);
});

const ranking = () => ({
  meta: { synced_at: new Date(t * 1000).toISOString() },
  data: Array.from({ length: 51 }, (_, i) => ({
    rank: i + 1,
    name: "Coin " + i,
    symbol: i === 0 ? "BTC" : i === 1 ? "USDT" : i === 2 ? "ETH" : "ASSET" + i,
    id: i === 0 ? "90" : "token-" + i,
    price_usd: "100",
    market_cap_usd: String(100000 - i),
  })),
});
test("rank 51 never replaces a stablecoin or unverified namesake in the top 50", () => {
  const check = (data) => parseUniverse(data, "CoinLore", t * 1000);
  const r = check(ranking());
  assert.equal(r.assets.length, 50);
  assert.equal(r.assets[0].excluded, null);
  assert.equal(r.assets[1].excluded, "Stablecoin");
  assert.ok(r.assets[2].excluded);
  assert.equal(r.assets.at(-1).rank, 50);
  assert.equal(check({}), null);
  assert.equal(parseUniverse(ranking(), "CoinLore", t * 1000 + RANK_TTL), null);
  for (const patch of [
    { rank: 2 },
    { rank: NaN },
    { id: "90" },
    { market_cap_usd: 0 },
    { price_usd: Infinity },
  ]) {
    const d = ranking();
    Object.assign(d.data[6], patch);
    assert.equal(check(d), null);
  }
  const d = ranking();
  d.data.splice(0, 1);
  assert.equal(check(d), null);
});
test("secondary rankings require their own verified IDs and fresh USD quotes", () => {
  const data = ranking().data.map((r, i) => ({
    ...r,
    id: i === 0 ? "btc-bitcoin" : r.id,
    last_updated: new Date(t * 1000).toISOString(),
    quotes: { USD: { price: 5, market_cap: 1000 } },
  }));
  const result = parseUniverse(data, "CoinPaprika", t * 1000);
  assert.equal(result.assets.length, 50);
  assert.equal(result.assets[0].excluded, null);
  data[0].symbol = "ETH";
  assert.ok(parseUniverse(data, "CoinPaprika", t * 1000).assets[0].excluded);
  data[3].last_updated = "bad";
  assert.equal(parseUniverse(data, "CoinPaprika", t * 1000), null);
});

test("every shipped compressed replay agrees with its manifest, summaries and model version", () => {
  assert.equal(fixtures.model, SCALP_MODEL);
  for (const report of [fixtures.report, fixtures.three])
    for (const [symbol, { sha256, source, start, end, sets, ratio }] of Object.entries(report)) {
      const bytes = readFileSync("history/scalp/" + symbol + (ratio === 3 ? "-3r" : "") + ".json.gz");
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
      const trades = JSON.parse(gunzipSync(bytes).toString());
      assert.deepEqual(
        makeEvidence([{ time: start }, { time: end - 300 }], source, trades, ratio).sets,
        sets,
      );
      const times = new Map();
      for (const trade of trades) {
        const [time, side, pattern, entry, stop, target, leverage, outcome, exit, bars, net] = trade;
        assert.ok(time >= start && time + HOLD * STEP <= end);
        assert.ok(!times.has(side + pattern) || time - times.get(side + pattern) >= HOLD * STEP);
        times.set(side + pattern, time);
        assert.ok(side === "Long" ? stop < entry && entry < target : stop > entry && entry > target);
        assert.ok(bars >= 1 && time + bars * STEP <= end && leverage > 0 && leverage <= 5);
        assert.ok([0, 1].includes(trade[12]));
        assert.ok([0, 1].includes(trade[13]));
        assert.ok(
          Math.abs(netReturn(side, entry, target) / -netReturn(side, entry, stop) - ratio) < 1e-6,
        );
        assert.ok(outcome !== "Timeout");
        if (outcome === "Unresolved") {
          assert.equal(net, null);
          assert.equal(exit, null);
        } else assert.ok(Math.abs(net - netReturn(side, entry, exit)) < 1e-6);
      }
    }
});
test("the complete bundled BTC replay reproduces from the original offline candles", () => {
  const { start, end } = fixtures.report.BTC;
  const bars = readCandles(gunzipSync(readFileSync("history/BTCUSDT-5m.csv.gz")).toString()).filter(
    (b) => b.time >= start && b.time < end,
  );
  const real = replayScalps(bars);
  assert.deepEqual(real, JSON.parse(gunzipSync(readFileSync("history/scalp/BTC.json.gz")).toString()));
});

test("the focused cohort uses only closed candles and never inherits estimates from another ratio or sample", () => {
  assert.equal(passesFocus(0.2, { range: 2, volume: 1.5 }), true);
  assert.equal(passesFocus(0.199, { range: 3, volume: 2 }), false);
  assert.equal(passesFocus(0.2, { range: 1.99, volume: 2 }), false);
  assert.equal(passesFocus(0.2, { range: 2, volume: 1.499 }), false);
  assert.equal(passesFocus(0.25, { range: NaN, volume: 20 }), false);
  const bars = base.map((b, i) =>
    i < 58 ? b : { ...b, low: b.low - (i === 60 ? 0.18 : 0.75), volume: 130 },
  );
  const read = scanScalp(bars, now, 101.68);
  assert.equal(plan.focused, false);
  assert.ok(read.plan.focused);
  const riskier = pricePlan(read.plan, 3);
  assert.ok(Math.abs(riskier.reward / riskier.risk - 3) < 1e-9);
  assert.equal(riskier.stop, read.plan.stop);
  const selected = { ...read.plan, time: t };
  const hit = settle(selected, [candle(0, selected.entry, selected.target + 1)]);
  const mixed = Array.from({ length: 50 }, (_, i) => [
    ...hit.slice(0, 12),
    i < 4 ? 1 : 0,
    i >= 45 ? 1 : 0,
  ]);
  const evidence = makeEvidence([{ time: t - STEP }], "Binance", mixed);
  assert.equal(studyFor(selected, "Binance", evidence).count, 4);
  assert.equal(studyFor(selected, "Binance", evidence).estimate, null);
  assert.equal(studyFor({ ...selected, focused: false }, "Binance", evidence).count, 50);
  assert.equal(studyFor({ ...selected, ratio: 3 }, "Binance", evidence), null);
});

test("radar and replay links keep the reward choice and isolate archive filters", () => {
  for (const value of [null, "1", "2", "3", "", "3.5", "-3", "100"]) {
    const params = new URLSearchParams("coin=BTC&side=Long&view=timeframes");
    if (value !== null) params.set("rr", value);
    const ratio = value === "3" ? 3 : 2;
    assert.equal(radarRatio(params), ratio);
    for (const path of ["/scalp-radar", "/scalp-replay"]) {
      const href = scalpDestination(path, params);
      assert.equal(href, ratio === 3 ? path + "?rr=3" : path);
      const url = new URL(href, "https://app.example");
      assert.equal(radarRatio(url.searchParams), ratio);
    }
  }
});

test("changing reward in one view preserves its own market, filters and anchor on reload", () => {
  const original = globalThis.window;
  const location = new URL("https://app.example/scalp-replay?coin=ETH&side=Long#results");
  globalThis.window = {
    location,
    history: {
      replaceState(_state, _unused, href) {
        location.href = new URL(href, location).href;
      },
    },
  };
  try {
    updateScalpQuery({ rr: "3" });
    assert.equal(location.search, "?coin=ETH&side=Long&rr=3");
    assert.equal(radarRatio(location.searchParams), 3);
    updateScalpQuery({ side: null });
    assert.equal(location.search, "?coin=ETH&rr=3");
    updateScalpQuery({ rr: "2" });
    assert.equal(location.search, "?coin=ETH&rr=2");
    assert.equal(location.hash, "#results");
    assert.equal(radarRatio(location.searchParams), 2);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});

test("only complete primary-venue no-setup pages can be reused inside a single candle", () => {
  const time = 1798272000;
  const now = time * 1000 + 60000;
  const primary = (symbol) => (symbol === "VVV" ? "Gate" : "Binance");
  const rows = Array.from({ length: PAGE_SIZE }, (_, i) => ({
    asset: { symbol: i ? "BTC" : "VVV", excluded: null },
    exchange: i ? "Binance" : "Gate",
    read: { plan: null },
  }));
  rows[2] = { asset: { symbol: "USDT", excluded: "Stablecoin" }, read: null, exchange: null };
  const page = { rows, asOf: now - 120000, issued: now - 50000, time };
  const usable = (overrides) => reusableRadarPage({ ...page, ...overrides }, time, now, primary);
  assert.equal(usable({}), true);
  assert.equal(usable({ time: time - STEP }), false);
  assert.equal(usable({ issued: now + 2001 }), false);
  assert.equal(usable({ issued: time * 1000 - 1 }), false);
  assert.equal(usable({ asOf: now - RANK_TTL + 20000 }), false);
  assert.equal(usable({ rows: rows.slice(1) }), false);
  for (const change of [
    { read: { plan: { ratio: 2 } } },
    { read: { plan: { ratio: 3 } } },
    { read: null },
    { exchange: "Bybit" },
    { exchange: "Binance" },
  ]) {
    const sample = [{ ...rows[0], ...change }, ...rows.slice(1)];
    assert.equal(settledRadarPage(sample, primary), false);
    assert.equal(usable({ rows: sample }), false);
  }
});

test("selective thresholds use pre-entry information and fail closed at unobserved inputs", () => {
  const buy = { turnover: 50000, move48: 0, move24: 1, wick: 0.1, atrPct: 0.0799, range: 1, volume: 1 };
  const sell = { ...buy, turnover: 250000, move24: 2, wick: 0.3, atrPct: 0.5 };
  assert.equal(entryScreen("Long", buy), null);
  assert.equal(entryScreen("Short", sell), null);
  assert.equal(entryScreen("Short", { ...sell, atrPct: 1 }), null);
  for (const [side, valid, rejected] of [
    ["Long", buy, [{ atrPct: 0.08 }, { range: 0.999 }, { volume: 0.999 }, { turnover: 49999 }]],
    [
      "Short",
      sell,
      [
        { atrPct: 0.4999 },
        { atrPct: 1.0001 },
        { move24: 2.0001 },
        { wick: 0.3001 },
        { turnover: 249999 },
      ],
    ],
  ]) {
    for (const patch of [...rejected, { move48: -0.01 }, { volume: 0 }, { atrPct: 0 }, { wick: -0.01 }])
      assert.ok(entryScreen(side, { ...valid, ...patch }));
    for (const key of Object.keys(valid)) assert.ok(entryScreen(side, { ...valid, [key]: NaN }));
  }
});

test("selection is fixed before entry on either side, including end-of-file and late exits", () => {
  for (const side of ["Long", "Short"]) {
    const buy = side === "Long";
    const hist = base.map((b, i) => {
      if (buy)
        return {
          ...b,
          open: b.open + 150,
          close: b.close + 150,
          high: b.high + 150,
          low: b.low + 150,
          volume: b.volume * 10,
        };
      const open = 100 - i * 0.01;
      return i === 60
        ? candle(i, 99.4, 99.45, 98.97, 99.02, 8000)
        : candle(i, open, open + 0.32, open - 0.32, open - 0.01, 3200);
    });
    const open = hist.at(-1).close;
    const p = scanScalp(hist, now, open)?.plan;
    assert.equal(p?.side, side);
    assert.ok(p.selection.qualifies, p.selection.reason);
    const initial = hist.slice(-48);
    assert.equal(p.selection.turnover, (initial.reduce((x, y) => x + y.volume, 0) / 48) * open);
    const flats = Array.from({ length: HOLD }, (_, i) => candle(i + 61, open));
    const changed = hist.map((b, i) => (i < 8 ? { ...b, volume: 1e10 } : b));
    assert.deepEqual(scanScalp(changed, now, open).plan, p);
    for (const ratio of [2, 3]) {
      const next = pricePlan(p, ratio);
      assert.equal(next.stop, p.stop);
      assert.equal(next.entry, p.entry);
      assert.ok(next.reward >= ratio * next.risk);
      for (const outcome of ["Target", "Stop", "Unresolved"]) {
        const x = outcome === "Target" ? next.target : outcome === "Stop" ? p.stop : open;
        const last = candle(61 + HOLD, open, Math.max(x, open), Math.min(x, open), x, 99999);
        const sample = replayScalps([...hist, ...flats, last], ratio);
        const match = sample.find((t) => t[0] === now);
        assert.equal(match[7], outcome);
        assert.equal(match[9], HOLD + 1);
        assert.equal(match[13], 1);
        const first = replayScalps([...hist, { ...last, time: now }, ...flats.slice(1)], ratio).find(
          (t) => t[0] === now,
        );
        assert.equal(first[13], 1);
        assert.deepEqual(first.slice(0, 7), match.slice(0, 7));
      }
    }
  }
});
test("selective replay and live filters cannot borrow a broader estimate or reactivate a touched plan", () => {
  const plan = { ...long, focused: true, selection: { qualifies: true, reason: "Quiet expansion" } };
  const hit = settle(plan, [candle(0, plan.entry, plan.target + 1)]);
  const rows = Array.from({ length: 90 }, (_, i) => [
    ...hit.slice(0, 12),
    i < 60 ? 1 : 0,
    i < 8 ? 1 : 0,
  ]);
  const archive = makeEvidence([{ time: t - STEP }], "Binance", rows);
  const broader = studyFor(plan, "Binance", archive, "all");
  const study = studyFor(plan, "Binance", archive, "focused");
  const selectedStudy = studyFor(plan, "Binance", archive, "selective");
  assert.equal(broader.count, 90);
  assert.equal(study.count, 60);
  assert.equal(selectedStudy.count, 8);
  assert.equal(selectedStudy.estimate, null);
  assert.equal(studyFor({ ...plan, ratio: 3 }, "Binance", archive, "selective"), null);
  const row = {
    read: { plan },
    study,
    selectedStudy,
    broader,
    outcome: "Target",
    three: { plan: pricePlan(plan, 3), selectedStudy: null, outcome: "Stop" },
  };
  const selected = selectMode(row, "selective");
  assert.equal(selected.study, selectedStudy);
  assert.equal(selected.broader, null);
  assert.equal(selected.outcome, "Target");
  assert.equal(selectMode(row, "focused").study, study);
  assert.equal(selectMode(row, "all").study, broader);
  const alternative = selectMode(selectRatio(row, 3), "selective");
  assert.equal(alternative.study, null);
  assert.equal(alternative.outcome, "Stop");
  for (const selection of [undefined, { qualifies: false, reason: "Under threshold" }]) {
    const blocked = { ...plan, selection };
    const filtered = selectMode({ ...row, read: { plan: blocked } }, "selective");
    assert.equal(filtered.read.plan, null);
    assert.equal(filtered.study, null);
    assert.ok(!filtered.three);
    assert.equal(studyFor(blocked, "Binance", archive, "selective"), null);
  }
});
test("live and replay default to selective and keep explicit filter choices across navigation", () => {
  for (const val of ["", "other", "selective", "focused", "all"]) {
    const expected = val === "all" || val === "focused" ? val : "selective";
    const params = new URLSearchParams({
      mode: val,
      rr: "3",
      coin: "BTC",
      regime: "Calm",
      view: "timeframes",
    });
    assert.equal(radarMode(params), expected);
    const link = new URL(scalpDestination("/scalp-radar", params), "https://app.example");
    assert.equal(radarMode(link.searchParams), expected);
    assert.equal(radarRatio(link.searchParams), 3);
    assert.equal(link.searchParams.has("coin"), false);
    assert.equal(link.searchParams.has("view"), false);
  }
});

test("the live preload and all replay payloads share one model version", () => {
  for (const query of ["page=0", "view=ranks", "view=history&market=BTC&rr=3"]) {
    assert.equal(scalpEndpoint(query), "/api/scalp?" + query + "&v=" + SCALP_MODEL);
  }
});
