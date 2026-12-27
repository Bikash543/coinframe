import assert from "node:assert/strict";
import { test } from "node:test";
import {
  estimateFill,
  liquidity,
  liquiditySnapshot,
  liveSlippage,
  overallLiquidity,
  requiredLiquidityPairs,
} from "../src/features/liquidity.ts";

const book = {
  symbol: "BTC",
  time: 1_800_000_000_000,
  bids: [
    [99, 1],
    [98, 2],
    [97, 2.01],
    [96, 1],
    [95, 1],
    [94, 100],
  ],
  asks: [
    [101, 1],
    [102, 2],
    [103, 1.99],
    [104, 1],
    [105, 1],
    [106, 100],
  ],
};

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, actual + " vs " + expected);
}

test("spread uses midpoint, share and walls use visible USDT value rather than quantity", () => {
  const result = liquidity(book, 5);
  assert.equal(result.mid, 100);
  assert.equal(result.spread, 2);
  assert.equal(result.spreadBps, 200);
  close(result.bidValue, 680.97);
  close(result.askValue, 718.97);
  close(result.bidShare, (680.97 / (680.97 + 718.97)) * 100);
  assert.deepEqual(result.bidWall, { price: 98, value: 196 });
  assert.equal(result.askWall.price, 103);
  close(result.askWall.value, 204.97);
  assert.equal(liquidity(book, 10).bidWall.price, 94);
  assert.equal(liquidity(book, 20).askWall.price, 106);
});

test("partial and exact fills at the best quote have zero slippage", () => {
  assert.deepEqual(estimateFill(book, "buy", 50.5, 5), { average: 101, slippageBps: 0, quantity: 0.5 });
  assert.deepEqual(estimateFill(book, "sell", 99, 10), { average: 99, slippageBps: 0, quantity: 1 });
});

test("buy and sell consume the opposite side with positive costs relative to the best quote", () => {
  const buy = estimateFill(book, "buy", 152, 5);
  const sell = estimateFill(book, "sell", 148, 5);
  assert.equal(buy.quantity, 1.5);
  assert.equal(sell.quantity, 1.5);
  close(buy.average, 152 / 1.5);
  close(sell.average, 148 / 1.5);
  close(buy.slippageBps, (buy.average / 101 - 1) * 10000);
  close(sell.slippageBps, (1 - sell.average / 99) * 10000);
});

test("fills respect selected levels and reject insufficient depth or invalid input", () => {
  for (const side of ["buy", "sell"]) {
    const available = side === "buy" ? 718.97 : 680.97;
    assert.ok(estimateFill(book, side, available, 5));
    assert.equal(estimateFill(book, side, available + 0.01, 5), null);
    assert.ok(estimateFill(book, side, available + 0.01, 10));
    for (const amount of [0, -1, NaN, Infinity, 1e9])
      assert.equal(estimateFill(book, side, amount, 20), null);
  }
  assert.equal(estimateFill(book, "buy", 1, -1), null);
  assert.throws(() => liquidity(book, 0));
});

function market(halfSpread, bids, asks) {
  const bid = 100 - halfSpread;
  const ask = 100 + halfSpread;
  return { ...book, bids: [[bid, bids / bid]], asks: [[ask, asks / ask]] };
}

test("nearby liquidity requires value on both sides and respects inclusive spread thresholds", () => {
  const grade = (...input) => liquiditySnapshot(market(...input)).grade;
  assert.equal(grade(0.01, 50_000, 50_000), "High");
  assert.equal(grade(0.010001, 50_000, 50_000), "Moderate");
  assert.equal(grade(0.01, 49_999.99, 150_000), "Moderate");
  assert.equal(grade(0.05, 5_000, 5_000), "Moderate");
  assert.equal(grade(0.050001, 250_000, 250_000), "Low");
  assert.equal(grade(0.005, 1_000_000, 4_999.99), "Low");
});

test("the 0.10% midpoint band includes both boundaries and excludes more distant levels", () => {
  const snapshot = liquiditySnapshot({
    ...book,
    bids: [
      [99.995, 2],
      [99.9, 1],
      [99.89999, 1000],
    ],
    asks: [
      [100.005, 4],
      [100.1, 1],
      [100.10001, 1000],
    ],
  });
  close(snapshot.mid, 100);
  close(snapshot.spreadBps, 1);
  close(snapshot.bidValue, 299.89);
  close(snapshot.askValue, 500.12);
  close(snapshot.bidShare, (100 * 299.89) / 800.01);
  assert.equal(snapshot.grade, "Low");
  assert.equal(snapshot.bidLimited, false);
  assert.equal(snapshot.askLimited, false);
});

test("when the spread leaves the band empty there is no measurable bid share", () => {
  const snapshot = liquiditySnapshot(book);
  assert.equal(snapshot.bidValue, 0);
  assert.equal(snapshot.askValue, 0);
  assert.equal(snapshot.bidShare, null);
  assert.equal(snapshot.grade, "Low");
});

test("the top-20 cap is applied and flagged independently on each side", () => {
  const levels = (step) =>
    Array.from({ length: 21 }, (_, i) => [100 + (i + 1) * step, i === 20 ? 1000 : 1]);
  const first = liquiditySnapshot({ ...book, bids: levels(-0.001), asks: levels(0.006) });
  close(first.bidValue, 1999.79);
  assert.equal(first.bidLimited, true);
  assert.equal(first.askLimited, false);
  const second = liquiditySnapshot({ ...book, bids: levels(-0.001).slice(0, 19), asks: levels(0.001) });
  close(second.askValue, 2000.21);
  assert.equal(second.bidLimited, false);
  assert.equal(second.askLimited, true);
});

const at = 1800000000000;
const pairs = ["BTC", "ETH", "SOL", "XRP"];
function snapshot(symbol, qty, spread = 1) {
  return [
    symbol,
    { symbol, time: at, bids: [[10000 - spread / 2, qty]], asks: [[10000 + spread / 2, qty]] },
  ];
}
test("overall liquidity sums USDT within the band and measures a typical pair independently of size", () => {
  const books = new Map([
    snapshot("BTC", 200, 1),
    snapshot("ETH", 1, 3),
    snapshot("SOL", 2, 5),
    snapshot("XRP", 1, 24),
    snapshot("OTHER", 9999),
  ]);
  const { count, stats } = overallLiquidity(books, [...pairs, "BTC"], at);
  assert.equal(count, 4);
  assert.equal(stats.spreadBps, 4);
  assert.equal(stats.grade, "Moderate");
  assert.deepEqual(stats.grades, { High: 1, Moderate: 2, Low: 1 });
  close(stats.bidValue + stats.askValue, 203 * 20000);
  close(stats.bidShare, (100 * stats.bidValue) / (203 * 20000));
});
test("overall liquidity suppresses thin coverage and discards expired, mismatched or future books", () => {
  const books = new Map(pairs.map((s) => snapshot(s, 10)));
  books.get("SOL").time -= 5000;
  assert.equal(overallLiquidity(books, pairs, at).stats.grade, "High");
  books.get("XRP").time++;
  books.get("ETH").symbol = "OTHER";
  assert.deepEqual(overallLiquidity(books, pairs, at), { count: 1, stats: null });
  assert.deepEqual(overallLiquidity(books, pairs, at + 5001), { count: 0, stats: null });
});
test("overall liquidity distinguishes no nearby orders from no data, and flags truncated depth", () => {
  const books = new Map(pairs.map((s) => snapshot(s, 10, 30)));
  const { stats } = overallLiquidity(books, pairs, at);
  assert.equal(stats.grade, "Low");
  assert.equal(stats.bidShare, null);
  books.get("SOL").bids = Array.from({ length: 20 }, (_, i) => [9999 - i * 0.01, 1]);
  books.get("SOL").asks = [[10001, 1]];
  const limited = overallLiquidity(books, pairs, at).stats;
  assert.equal(limited.bidLimited, true);
  assert.equal(limited.askLimited, false);
});

test("live slippage compares both sides at the selected size and includes prices outside the band", () => {
  assert.equal(liquiditySnapshot(book).bidShare, null);
  assert.deepEqual(liveSlippage(book, "live", 99), { buy: 0, sell: 0 });
  const estimate = liveSlippage(book, "live", 152);
  close(estimate.buy, (152 / 1.5 / 101 - 1) * 10000);
  close(estimate.sell, (1 - 152 / (1 + 53 / 98) / 99) * 10000);
  const thin = { ...book, asks: book.asks.slice(0, 1) };
  assert.deepEqual(liveSlippage(thin, "live", 152), { buy: null, sell: estimate.sell });
  assert.deepEqual(liveSlippage(book, "live", 1e9), { buy: null, sell: null });
});

test("the overview never extrapolates beyond the twentieth price", () => {
  const levels = Array.from({ length: 21 }, (_, i) => [99 - i, 1]);
  const limited = { ...book, bids: levels, asks: [[101, 100]] };
  // The first twenty bids span 99 through 80, for a total of 1,790 USDT.
  const exact = liveSlippage(limited, "live", 1790);
  close(exact.sell, (1 - 89.5 / 99) * 10000);
  assert.deepEqual(liveSlippage(limited, "live", 1790.01), { buy: 0, sell: null });
});

test("live slippage is unavailable for missing, delayed or disconnected quotes", () => {
  for (const status of ["delayed", "connecting", "offline"])
    assert.equal(liveSlippage(book, status, 100), null);
  assert.equal(liveSlippage(null, "live", 100), null);
  for (const size of [0, -1, Infinity, NaN]) assert.equal(liveSlippage(book, "live", size), null);
  for (const asks of [[], [[99, 1]], [[98, 2]], [[Infinity, 1]]]) {
    assert.equal(liveSlippage({ ...book, asks }, "live", 100), null);
    assert.equal(estimateFill({ ...book, asks }, "sell", 10, 20), null);
  }
});

test("invalid prices or quantities cannot manufacture a fill", () => {
  for (const row of [
    [100, 1],
    [101, 1],
    [102, Infinity],
    [102, -1],
    [102, NaN],
    [102, 0],
  ]) {
    const broken = { ...book, asks: [[101, 1], row, [103, 100]] };
    assert.equal(estimateFill(broken, "buy", 102, 20), null);
  }
  assert.equal(estimateFill(book, "other", 100, 20), null);
});

test("coverage identifies missing pairs and ages only fresh, unique snapshots", () => {
  const books = new Map(pairs.map((s) => snapshot(s, 10)));
  books.get("ETH").time -= 4999;
  books.get("SOL").time -= 5000;
  const result = overallLiquidity(books, [...pairs, "BTC"], at);
  assert.equal(result.count, 3);
  assert.equal(result.stats.oldestAgeMs, 4999);
  assert.deepEqual(result.stats.missing, ["SOL"]);
  assert.deepEqual(overallLiquidity(books, pairs, at + 1), { count: 2, stats: null });
  assert.equal(requiredLiquidityPairs(20), 15);
  assert.equal(requiredLiquidityPairs(5), 4);
});

test("invalid timestamps, crossed and empty books do not inflate coverage", () => {
  const books = new Map(pairs.map((s) => snapshot(s, 10)));
  for (const time of [NaN, Infinity, at - 0.5, at + 1]) {
    books.get("ETH").time = time;
    const result = overallLiquidity(books, pairs, at);
    assert.deepEqual(result.stats.missing, ["ETH"]);
    assert.equal(result.stats.oldestAgeMs, 0);
  }
  books.get("XRP").asks = [];
  books.get("BTC").asks = [[9000, 1]];
  assert.deepEqual(overallLiquidity(books, pairs, at), { count: 1, stats: null });
  assert.deepEqual(overallLiquidity(books, pairs, NaN), { count: 0, stats: null });
});
