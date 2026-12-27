import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptQuote, blank, placeOrder, processQuote, updateExits } from "../src/features/engine.ts";
import {
  observePaperSymbols,
  preferTrade,
  publishPaperQuote,
  watchPaperPrices,
} from "../src/lib/paperPrices.ts";

const time = 1_800_000_000_000;
const tick = (price, symbol = "BTC", asOf = time) => ({ symbol, price, asOf });
const order = (side, stopLoss, takeProfit) => ({ side, margin: 100, leverage: 2, stopLoss, takeProfit });

test("a repeated snapshot cannot hide a brief trade or a new ticker price", () => {
  const trade = { price: 100, time };
  assert.ok(preferTrade(trade, tick(99, "BTC", time - 1)));
  assert.ok(preferTrade(trade, tick(100, "BTC", time + 200)));
  assert.equal(preferTrade(trade, tick(99)), false);
  assert.equal(preferTrade(trade, tick(101, "BTC", time + 1)), false);
  assert.equal(preferTrade(trade, tick(100, "BTC", time + 1500)), false);
});

test("watch lists merge by symbol, update after fills and unsubscribe without replaying prints", async (t) => {
  const seen = [],
    subscriptions = [];
  const observer = observePaperSymbols((symbols) => subscriptions.push([...symbols].sort()));
  let stop = watchPaperPrices(new Set(["BTC", "ETH"]), (q) => {
    seen.push(q.price);
    stop();
    stop = watchPaperPrices(new Set(["ETH"]), (next) => seen.push(next.price));
  });
  const other = watchPaperPrices(new Set(["ETH", "SOL"]), () => {});
  t.after(() => {
    stop();
    other();
    observer();
  });
  await Promise.resolve();
  assert.deepEqual(subscriptions, [["BTC", "ETH", "SOL"]]);
  publishPaperQuote(tick(101, "ETH"));
  publishPaperQuote(tick(99));
  publishPaperQuote(tick(102, "ETH"));
  assert.deepEqual(seen, [101, 102]);
  other();
  await Promise.resolve();
  assert.deepEqual(subscriptions.at(-1), ["ETH"]);
  stop();
  await Promise.resolve();
  assert.deepEqual(subscriptions.at(-1), []);
  publishPaperQuote(tick(103, "ETH"));
  assert.deepEqual(seen, [101, 102]);
});

test("same-millisecond touches and reversals execute each matching ticket exactly once", (t) => {
  let wallet = placeOrder(blank, tick(100), time, order("Long", 99, 103));
  wallet = placeOrder(wallet, tick(100), time, order("Long", 97, 102));
  wallet = placeOrder(wallet, tick(100), time, order("Short", 102, 99));
  wallet = placeOrder(wallet, tick(100, "ETH"), time, order("Short", 101, 98));
  assert.equal(wallet.positions.length, 4);
  const ids = wallet.positions.map((p) => p.id).sort();
  const marks = new Map();
  const stop = watchPaperPrices(new Set(["BTC", "ETH"]), (q) => {
    if (acceptQuote(marks, q, time + 1)) wallet = processQuote(wallet, q, time + 1);
  });
  t.after(stop);
  for (const price of [99, 100, 99]) publishPaperQuote(tick(price));
  assert.deepEqual(wallet.history.map((p) => p.reason).sort(), ["Stop loss", "Take profit"]);
  assert.equal(wallet.positions.length, 2);
  publishPaperQuote(tick(102));
  publishPaperQuote(tick(100));
  assert.equal(wallet.history[0].reason, "Take profit");
  assert.equal(wallet.positions[0].symbol, "ETH");
  publishPaperQuote(tick(97, "ETH"));
  assert.equal(wallet.history[0].takeProfit, 98);
  assert.equal(wallet.history[0].exit, 97);
  const done = wallet;
  publishPaperQuote(tick(97, "ETH"));
  assert.equal(wallet, done);
  assert.deepEqual(wallet.history.map((p) => p.id).sort(), ids);
  assert.equal(wallet.positions.length, 0);
});

test("edits and neutral ticks protect against late prints and invalid timestamps", (t) => {
  let wallet = placeOrder(blank, tick(100), time, order("Long", 98, 104));
  const id = wallet.positions[0].id;
  wallet = updateExits(wallet, id, tick(100, "BTC", time + 5), time + 5, { stopLoss: 99 });
  const now = time + 10;
  const marks = new Map();
  const stop = watchPaperPrices(new Set(["BTC"]), (q) => {
    if (acceptQuote(marks, q, now)) wallet = processQuote(wallet, q, now);
  });
  t.after(stop);
  for (const [price, stamp] of [
    [98, time],
    [100, now],
    [98, now - 1],
    [98, now + 6000],
  ])
    publishPaperQuote(tick(price, "BTC", stamp));
  assert.equal(wallet.history.length, 0);
  publishPaperQuote(tick(99, "BTC", now));
  assert.equal(wallet.history[0].id, id);
  assert.equal(wallet.history[0].exit, 99);
});
