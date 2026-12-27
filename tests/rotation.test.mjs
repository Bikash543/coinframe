import assert from "node:assert/strict";
import { test } from "node:test";
import { rotationSummary } from "../src/features/rotation.ts";

function ticker(symbol, change, volume) {
  return Object.freeze({ symbol, change, volume, price: 10, high: 11, low: 9, asOf: 1800000000000 });
}

test("rotation requires a valid BTC benchmark and filters invalid peers before ranking", () => {
  const invalid = [
    [1, 0],
    [1, -1],
    [1, Infinity],
    [1, NaN],
    [1, "10"],
    [-100, 1000],
    [-101, 1000],
    [Infinity, 1000],
    [NaN, 1000],
    ["1", 1000],
  ];
  const peer = ticker("ETH", -99.99, 1);
  assert.equal(rotationSummary([], []), null);
  assert.equal(rotationSummary([peer], []), null);
  for (const [change, volume] of invalid) {
    assert.equal(rotationSummary([peer, ticker("BTC", change, volume)], []), null);
  }
  const quotes = invalid.map(([change, volume], i) => ticker("X" + i, change, volume));
  const { groups } = rotationSummary([...quotes, peer, ticker("BTC", 0, 1)], ["X0", "ETH"]);
  assert.deepEqual(groups[0].rows, [{ ...peer, rank: 1, spread: -99.99 }]);
  assert.deepEqual(groups[4].rows, groups[0].rows);
});

test("a BTC-only feed keeps all bands empty without inventing a median", () => {
  const { groups } = rotationSummary([ticker("BTC", 2, 1000)], ["BTC"]);
  assert.deepEqual(
    groups.map((g) => g.id),
    ["all", "top", "middle", "rest", "watch"],
  );
  for (const group of groups) {
    assert.deepEqual(group.rows, []);
    assert.equal(group.median, null);
    assert.equal(group.spread, null);
    assert.equal(group.turnover, 0);
    assert.deepEqual([group.ahead, group.tied, group.behind], [0, 0, 0]);
  }
});

test("spreads use percentage points and count negative moves ahead of a weaker BTC", () => {
  const benchmark = ticker("BTC", -2, 5000);
  const quotes = Object.freeze([
    ticker("SOL", -1, 10),
    ticker("ETH", -4, 100),
    benchmark,
    ticker("XRP", -2, 50),
    ticker("ADA", 7, 5),
  ]);
  const stars = Object.freeze(["BTC", "ADA", "SOL", "XRP", "SOL", "MISSING"]);
  const { btc, groups } = rotationSummary(quotes, stars);
  const [all, , , , watch] = groups;
  assert.deepEqual(btc, benchmark);
  assert.deepEqual(
    all.rows.map((r) => [r.symbol, r.spread]),
    [
      ["ETH", -2],
      ["XRP", 0],
      ["SOL", 1],
      ["ADA", 9],
    ],
  );
  assert.deepEqual([all.ahead, all.tied, all.behind], [2, 1, 1]);
  assert.deepEqual([all.median, all.spread, all.turnover], [-1.5, 0.5, 165]);
  assert.deepEqual(
    watch.rows.map((r) => r.rank),
    [2, 3, 4],
  );
  assert.deepEqual([watch.ahead, watch.tied, watch.behind], [2, 1, 0]);
  assert.deepEqual([watch.median, watch.spread, watch.turnover], [-1, 1, 65]);
});

test("volume bands split at ranks 20 and 100 with deterministic ties and global watchlist ranks", () => {
  const peers = Array.from({ length: 102 }, (_, i) =>
    ticker("X" + String(i + 1).padStart(3, "0"), i, 1000 - Math.floor((i + 1) / 2)),
  );
  const quotes = [ticker("BTC", 20, 1e6), ...peers];
  const stars = ["X101", "X020", "X021", "X100"];
  const { groups } = rotationSummary(quotes, stars);
  assert.deepEqual(rotationSummary(quotes.reverse(), stars.reverse()).groups, groups);
  const [all, top, middle, rest, watch] = groups;
  assert.deepEqual([top.rows.length, middle.rows.length, rest.rows.length], [20, 80, 2]);
  assert.deepEqual([...top.rows, ...middle.rows, ...rest.rows], all.rows);
  assert.deepEqual(
    all.rows.map((r) => r.symbol),
    peers.map((p) => p.symbol),
  );
  assert.deepEqual(
    watch.rows.map((r) => r.rank),
    [20, 21, 100, 101],
  );
  assert.deepEqual([top.median, middle.median, rest.median], [9.5, 59.5, 100.5]);
  assert.deepEqual([middle.ahead, middle.tied, middle.behind], [79, 1, 0]);
  assert.equal(top.turnover + middle.turnover + rest.turnover, all.turnover);
});
