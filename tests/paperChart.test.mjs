import { test } from "node:test";
import assert from "node:assert/strict";
import { paperChart } from "../src/features/paperChart.ts";

const start = 1_800_000_000;
const opened = start * 1000 + 12_345;
const long = { symbol: "BTC", side: "Long", opened, entry: 100 };
const short = { ...long, side: "Short" };
const empty = { history: [], positions: [], pending: [] };

test("chart groups fills by UTC candle and side, including both directions of a close", () => {
  const account = {
    ...empty,
    positions: [long, { ...short, symbol: "ETH" }],
    history: [
      { ...short, closed: opened + 600_000 },
      { ...long, closed: opened + 300_000 },
      { ...short, symbol: "ETH", closed: opened + 300_000 },
    ],
  };
  const { fills, levels } = paperChart(account, "BTC", 5);
  assert.deepEqual(fills, [
    { time: start, buy: false, count: 1 },
    { time: start, buy: true, count: 2 },
    { time: start + 300, buy: false, count: 1 },
    { time: start + 600, buy: true, count: 1 },
  ]);
  assert.deepEqual(
    levels.map((l) => l.title),
    ["Long"],
  );
  assert.deepEqual(paperChart(account, "BTC", 15).fills, [
    { time: start, buy: false, count: 2 },
    { time: start, buy: true, count: 3 },
  ]);
  assert.deepEqual(paperChart(account, "SOL", 5), { fills: [], levels: [] });
});

test("unfilled orders show levels only and shared prices use one line", () => {
  const order = { symbol: "BTC", side: "Long", limit: 95, takeProfit: 115, stopLoss: 90 };
  const account = { ...empty, pending: [order, order, { ...order, symbol: "ETH" }] };
  assert.deepEqual(paperChart(account, "BTC", 5), {
    fills: [],
    levels: [
      { price: 95, title: "Buy limit ×2", tone: "buy" },
      { price: 115, title: "TP ×2", tone: "buy" },
      { price: 90, title: "SL ×2", tone: "sell" },
    ],
  });
  const withShort = { ...account, positions: [{ ...short, takeProfit: 90, stopLoss: 115 }] };
  const { fills, levels } = paperChart(withShort, "BTC", 5);
  assert.deepEqual(fills, [{ time: start, buy: false, count: 1 }]);
  assert.equal(levels.length, 4);
  assert.deepEqual(
    levels.find((l) => l.price === 90),
    {
      price: 90,
      title: "TP / SL ×2",
      tone: "neutral",
    },
  );
});

test("focused charts isolate matching, hedged and pending orders without dropping fill markers", () => {
  const account = {
    ...empty,
    positions: [
      { ...long, id: "first", takeProfit: 105, stopLoss: 95 },
      { ...long, id: "second", takeProfit: 105, stopLoss: 92 },
      { ...short, id: "opposite", takeProfit: 95, stopLoss: 105 },
    ],
    pending: [{ id: "waiting", symbol: "BTC", side: "Long", limit: 97, takeProfit: 105, stopLoss: 90 }],
  };
  const focused = (id) => paperChart(account, "BTC", 5, id);
  assert.deepEqual(
    focused("first").levels.map((l) => l.price),
    [100, 105, 95],
  );
  assert.deepEqual(
    focused("second").levels.map((l) => l.price),
    [100, 105, 92],
  );
  assert.deepEqual(
    focused("opposite").levels.map((l) => [l.price, l.title]),
    [
      [100, "Short"],
      [95, "TP"],
      [105, "SL"],
    ],
  );
  assert.deepEqual(
    focused("waiting").levels.map((l) => l.price),
    [97, 105, 90],
  );
  assert.deepEqual(focused("new").levels, []);
  assert.deepEqual(focused("gone").levels, []);
  assert.deepEqual(focused("opposite").fills, paperChart(account, "BTC", 5).fills);
  assert.deepEqual(paperChart(account, "ETH", 5, "first"), { fills: [], levels: [] });
});
