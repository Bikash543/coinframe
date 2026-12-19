import { test } from "node:test";
import assert from "node:assert/strict";
import { depthMessage, depthSnapshot, depthStatus, readDepthBook } from "../src/lib/depth.ts";

const now = 1_800_000_000_000;
const book = {
  lastUpdateId: 10,
  bids: [
    ["100", "1.25"],
    ["101", "0.0000001"],
  ],
  asks: [
    ["104.50", "3.1"],
    ["102", "6"],
  ],
};
const gate = {
  channel: "spot.order_book",
  event: "update",
  time_ms: now,
  result: { ...book, s: "O_USDT", t: now - 120, l: "20" },
};

test("Binance partial depth snapshots sort best first and use local receipt time", () => {
  const frame = depthMessage("Binance", "BTC", book, now);
  assert.deepEqual(frame, {
    version: 10,
    book: {
      symbol: "BTC",
      time: now,
      bids: [
        [101, 1e-7],
        [100, 1.25],
      ],
      asks: [
        [102, 6],
        [104.5, 3.1],
      ],
    },
  });
  assert.deepEqual(readDepthBook("BTC", frame.book, now), frame.book);
  assert.equal(readDepthBook("ETH", frame.book, now), null);
  assert.equal(depthMessage("Binance", "BTC", { e: "depthUpdate", b: [], a: [] }, now), null);
  assert.equal(depthMessage("Binance", "BTC", { ...book, lastUpdateId: null }, now), null);
  assert.equal(depthMessage("Binance", "BTC", { ...book, s: "ETHUSDT" }, now), null);
  assert.equal(depthMessage("Binance", "BTC", { ...book, error: "Bad request" }, now), null);
});

test("Gate depth notifications match the subscription, level count, pair and timestamp", () => {
  const frame = depthMessage("Gate", "O", gate, now);
  assert.equal(frame.version, 10);
  assert.equal(frame.book.time, now - 120);
  assert.equal(frame.book.symbol, "O");
  assert.equal(depthMessage("Gate", "ETH", gate, now), null);
  for (const bad of [
    { ...gate, channel: "spot.order_book_update" },
    { ...gate, event: "subscribe" },
    { ...gate, result: { ...gate.result, l: "10" } },
    { ...gate, result: { ...gate.result, t: now - 15000 } },
  ])
    assert.equal(depthMessage("Gate", "O", bad, now), null);
});

test("REST snapshots keep their original timestamp and expire even after cache hits", () => {
  const binance = depthSnapshot("Binance", "BTC", book, now - 1500, now);
  const snapshot = depthSnapshot("Gate", "O", { ...book, current: now - 600 }, now, now);
  assert.equal(snapshot.time, now - 600);
  assert.equal(binance.time, now - 1500);
  assert.equal(depthStatus(null, false, now, now), "connecting");
  assert.equal(depthStatus(null, false, now, now + 6000), "offline");
  assert.equal(depthStatus(snapshot, true, now, now), "live");
  assert.equal(depthStatus(snapshot, false, now, now), "delayed");
  assert.equal(depthStatus(snapshot, true, now, now + 4000), "delayed");
  assert.equal(depthStatus(snapshot, true, now, now + 15000), "offline");
  assert.equal(readDepthBook("O", snapshot, now + 15000), null);
  assert.equal(depthSnapshot("Binance", "BTC", book, now + 6000, now), null);
});

test("reject missing sides, malformed values, duplicate and crossed prices", () => {
  for (const bids of [
    null,
    [],
    [[99]],
    [[100, 1, 2]],
    [[-1, 4]],
    [[102, 1]],
    [[105, 2]],
    [[100, 0]],
    [[true, "1"]],
    [[101, ""]],
    [[100, "0x10"]],
    [[100, Infinity]],
    [
      [100, 2],
      ["100.0", 1],
    ],
    Array.from({ length: 21 }, (_, i) => [100 - i, 1]),
  ])
    assert.equal(depthMessage("Binance", "BTC", { ...book, bids }, now), null);
  assert.equal(depthMessage("Binance", "BTC", { ...book, asks: [] }, now), null);
});
