import assert from "node:assert/strict";
import { test } from "node:test";
import { blank, parseAccount, placeOrder, processQuote } from "../src/features/engine.ts";
import { paperChart } from "../src/features/paperChart.ts";

const midnight = Date.UTC(2026, 11, 1);
const time = midnight / 1000;
const symbol = "BTC";
const long = { margin: 100, leverage: 2, side: "Long" };
const quote = (price, asOf = midnight) => ({ symbol, price, asOf });

test("simultaneous hedged exits and a gap through a new stop share two arrows at UTC midnight", () => {
  const before = midnight - 1;
  const prior = quote(100, before);
  let account = placeOrder(blank, prior, before, { ...long, stopLoss: 97 });
  account = placeOrder(account, prior, before, { ...long, side: "Short", takeProfit: 97 });
  account = placeOrder(account, prior, before, { ...long, limit: 98, stopLoss: 96 });
  const id = account.pending[0].id;
  const settled = processQuote(account, quote(95), midnight);
  assert.equal(settled.history.length, 3);
  for (const interval of [5, 15, 60, 240, 1440]) {
    const previous = time - interval * 60;
    assert.deepEqual(paperChart(settled, symbol, interval, id), {
      levels: [],
      fills: [
        { time: previous, buy: false, count: 1 },
        { time: previous, buy: true, count: 1 },
        { time, buy: false, count: 2 },
        { time, buy: true, count: 2 },
      ],
    });
  }
});

test("overlapping entries and opposing exits keep consistent labels and markers across ticket order", () => {
  const buy = { symbol, opened: midnight, side: "Long", entry: 100, takeProfit: 110, stopLoss: 90 };
  const sell = { ...buy, side: "Short", takeProfit: 90, stopLoss: 110 };
  const positions = [buy, buy, sell];
  for (const rows of [positions, positions.toReversed()]) {
    const chart = paperChart({ ...blank, positions: rows }, symbol, 5);
    assert.deepEqual(chart.fills, [
      { time, buy: false, count: 1 },
      { time, buy: true, count: 2 },
    ]);
    assert.deepEqual(
      chart.levels.toSorted((a, b) => a.price - b.price),
      [
        { price: 90, title: "TP / SL ×2", tone: "neutral" },
        { price: 100, title: "Long ×2 / Short", tone: "neutral" },
        { price: 110, title: "TP ×2 / SL", tone: "neutral" },
      ],
    );
  }
});

test("a restored limit only draws a fill after execution and focus follows the actual entry", () => {
  const account = placeOrder(blank, quote(100), midnight, { ...long, limit: 98, stopLoss: 95 });
  const [order] = account.pending;
  // Additional persisted fields must not turn a pending order into an open position.
  const restored = parseAccount(
    JSON.stringify({
      ...account,
      pending: [{ ...order, entry: 99, opened: midnight }],
    }),
  );
  assert.deepEqual(paperChart(restored, symbol, 5, order.id), {
    fills: [],
    levels: [
      { price: 98, title: "Buy limit", tone: "buy" },
      { price: 95, title: "SL", tone: "sell" },
    ],
  });
  const next = midnight + 300_000;
  const filled = processQuote(restored, quote(97, next), next);
  const chart = paperChart(filled, symbol, 5, order.id);
  assert.deepEqual(chart.fills, [{ time: time + 300, buy: true, count: 1 }]);
  assert.deepEqual(chart.levels, [
    { price: 97, title: "Long", tone: "neutral" },
    { price: 95, title: "SL", tone: "sell" },
  ]);
  assert.deepEqual(paperChart(filled, symbol, 5, "new"), { levels: [], fills: chart.fills });
});

test("invalid timestamps, intervals and levels cannot send non-finite coordinates to the chart", () => {
  const position = {
    symbol,
    side: "Long",
    opened: midnight,
    entry: 100,
    takeProfit: Infinity,
    stopLoss: -5,
  };
  const account = { ...blank, positions: [position, { ...position, opened: NaN, entry: NaN }] };
  const levels = [{ price: 100, title: "Long", tone: "neutral" }];
  assert.deepEqual(paperChart(account, symbol, 5), { fills: [{ time, buy: true, count: 1 }], levels });
  for (const invalid of [0, -1, NaN, Infinity]) {
    assert.deepEqual(paperChart(account, symbol, invalid), { fills: [], levels });
  }
});
