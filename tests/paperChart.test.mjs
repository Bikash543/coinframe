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
  assert.deepEqual(levels.map((l) => l.title), ["Long"]);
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
  assert.deepEqual(levels.find((l) => l.price === 90), {
    price: 90,
    title: "TP / SL ×2",
    tone: "neutral",
  });
});
