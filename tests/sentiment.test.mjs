import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { averageFlow, breadth, whaleAverage, whaleFlow } from "../src/features/sentiment.ts";
import { price } from "../src/lib/format.ts";

const now = 1_800_000_000_000;
const markets = JSON.parse(readFileSync(new URL("../src/lib/assets.json", import.meta.url), "utf8"));
const quotes = markets.map(({ symbol }, i) => ({
  symbol,
  price: 10,
  change: i < 275 ? 1 : -1,
  asOf: now,
}));
const refs = new Map(
  quotes.map(({ symbol }, i) => [symbol, { symbol, open: i < 275 ? 11 : 9, time: now - 14400000 }]),
);

test("the catalog contains 500 distinct USDT assets and the core 20 are Binance", () => {
  assert.equal(markets.length, 500);
  assert.equal(new Set(markets.map((m) => m.symbol)).size, 500);
  assert.equal(new Set(markets.map((m) => m.name.toLowerCase())).size, 500);
  assert(
    markets.every((m) => /^[A-Z0-9]{1,16}$/.test(m.symbol) && ["Gate", "Binance"].includes(m.venue)),
  );
  assert(markets.slice(0, 20).every((m) => m.venue === "Binance"));
  assert.notEqual(Number(price(0.00000000042)), 0);
});

test("breadth uses independent 4h and 24h comparisons and counts each coin once", () => {
  assert.deepEqual(breadth([...quotes, quotes[0]], 24, refs, now), {
    up: 275,
    down: 225,
    flat: 0,
    total: 500,
    bias: "Bullish",
  });
  assert.equal(breadth(quotes, 4, refs, now).bias, "Bearish");
  assert.equal(
    breadth(
      quotes.map((q) => ({ ...q, change: 0 })),
      24,
      refs,
      now,
    ).bias,
    "Neutral",
  );
});
test("breadth suppresses stale or incomplete readings", () => {
  assert.equal(breadth(quotes.slice(0, 399), 24, refs, now).bias, "Insufficient data");
  assert.equal(breadth(quotes, 24, refs, now + 100000).total, 0);
  assert.equal(breadth(quotes, 4, new Map(), now).total, 0);
  assert.equal(
    breadth(quotes, 4, new Map([...refs].map(([k, r]) => [k, { ...r, time: now }])), now).total,
    0,
  );
});
const prints = Array.from({ length: 5 }, (_, i) => ({
  symbol: "BTC",
  price: 10000,
  qty: i === 0 ? 8 : 1,
  side: i === 0 ? "buy" : "sell",
  id: i,
  time: now,
}));
test("large trade sentiment weights USDT value, excludes duplicates and requires five fresh fills", () => {
  assert.equal(whaleFlow([...prints, prints[1]], 10000, now).bias, "Bullish");
  assert.equal(
    whaleFlow(
      prints.map((t) => ({ ...t, qty: 1 })),
      10000,
      now,
    ).bias,
    "Bearish",
  );
  assert.equal(
    whaleFlow(
      prints.map((t) => ({ ...t, qty: t.id === 0 ? 4 : 1 })),
      10000,
      now,
    ).bias,
    "Neutral",
  );
  assert.equal(whaleFlow(prints, 25000, now).bias, "Insufficient data");
  assert.equal(whaleFlow(prints, 10000, now + 901000).count, 0);
});

test("market averages skip invalid percentages and require three eligible coins", () => {
  assert.deepEqual(averageFlow([NaN, Infinity, -2, 101], 55), {
    share: null,
    markets: 0,
    bias: "Insufficient data",
  });
  assert.deepEqual(averageFlow([100, NaN, 90, 101], 55), {
    share: 95,
    markets: 2,
    bias: "Insufficient data",
  });
  assert.deepEqual(averageFlow([0, 100, 50, Infinity, -1], 55), {
    share: 50,
    markets: 3,
    bias: "Neutral",
  });
});

test("thresholds are symmetric, inclusive and tolerant of rounding noise", () => {
  for (const threshold of [55, 60]) {
    const lower = 100 - threshold;
    assert.equal(averageFlow([threshold, threshold, threshold - 1e-12], threshold).bias, "Bullish");
    assert.equal(averageFlow([lower, lower, lower + 1e-12], threshold).bias, "Bearish");
    assert.equal(averageFlow([threshold, threshold, threshold - 0.01], threshold).bias, "Neutral");
    assert.equal(averageFlow([lower, lower, lower + 0.01], threshold).bias, "Neutral");
  }
});

const core = new Set(["BTC", "ETH", "SOL"]);
const fills = [
  { id: "1", symbol: "BTC", price: 100000, qty: 100, side: "sell", time: now },
  { id: "1", symbol: "ETH", price: 2000, qty: 20, side: "buy", time: now },
  { id: "2", symbol: "ETH", price: 2000, qty: 5, side: "sell", time: now },
  { id: "1", symbol: "SOL", price: 100, qty: 100, side: "buy", time: now },
  { id: "2", symbol: "SOL", price: 100, qty: 100, side: "buy", time: now - 900_000 },
];
const overall = (rows) => whaleAverage(rows, core, 10_000, now);

test("whale shares weight fills by value within a market, then give each market equal weight", () => {
  // A single large BTC sale dominates USDT volume, but the coin shares are 0%, 80%, 100%.
  assert.deepEqual(overall(fills), {
    share: 60,
    markets: 3,
    bias: "Bullish",
    count: 5,
    buyCount: 3,
    sellCount: 2,
    buys: 60_000,
    sells: 10_010_000,
  });
  const reversed = fills.map((t) => ({ ...t, side: t.side === "buy" ? "sell" : "buy" }));
  assert.equal(overall(reversed).bias, "Bearish");
  assert.equal(overall(reversed).share, 40);
  assert.equal(overall([...fills, { ...fills[1], id: "3", side: "sell" }]).bias, "Neutral");
});

test("whale sentiment needs both three markets and five valid distinct fills", () => {
  assert.equal(overall(fills.slice(0, 4)).bias, "Insufficient data");
  assert.equal(overall(fills.slice(0, 4)).markets, 3);
  const fewerMarkets = overall(
    fills.map((t, i) => ({ ...t, symbol: i ? "ETH" : "BTC", id: String(i) })),
  );
  assert.equal(fewerMarkets.count, 5);
  assert.equal(fewerMarkets.markets, 2);
  assert.equal(fewerMarkets.bias, "Insufficient data");
  assert.equal(whaleAverage(fills, core, 10_001, now).count, 2);
  assert.equal(whaleAverage(fills, new Set(), 0, now).share, null);
});

test("non-core, duplicate, stale and invalid prints never alter the overall reading", () => {
  const invalid = [
    { symbol: "XRP" },
    { time: now - 900_001 },
    { time: now + 5001 },
    { time: NaN },
    { qty: 0 },
    { price: -1 },
    { price: "100000" },
    { qty: Infinity },
    { qty: 0.01 },
    { price: Number.MAX_VALUE },
    { id: "" },
    { side: "unknown" },
  ].map((fields, i) => ({ ...fills[0], id: "invalid-" + i, ...fields }));
  const invalidFirst = { ...fills[0], side: "unknown" };
  assert.deepEqual(overall([invalidFirst, ...invalid, ...fills, ...fills]), overall(fills));
  assert.equal(whaleAverage(fills, core, 0, NaN).count, 0);
  assert.equal(whaleAverage(fills, core, NaN, now).markets, 0);
});

test("an older large trade sample is available for inspection but no longer directional", () => {
  const older = fills.map((t) => ({ ...t, time: now - 90_001 }));
  assert.equal(overall(older).bias, "Insufficient data");
  assert.equal(overall(older).count, 5);
  older[0].time = now - 90_000;
  assert.equal(overall(older).bias, "Bullish");
});
