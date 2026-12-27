import test from "node:test";
import assert from "node:assert/strict";
import {
  liquidationChannel,
  tickerChannel,
  staleAfter,
  perpetualQuote,
  updatePerpetual,
} from "../src/lib/perpetualStream.ts";

const contract = "BTC_USDT";
const now = 1797666215826;
const initial = { status: "connecting", subscribed: false, ticker: null, events: [] };
const ack = {
  channel: liquidationChannel,
  event: "subscribe",
  result: { status: "success" },
  payload: [contract],
};
const subscribed = { ...initial, subscribed: true };
const order = { contract, time: 1797666215520, price: "46942.8", size: -98 };
const ticker = {
  contract,
  t: now - 34,
  funding_rate: "0.0000924",
  funding_rate_indicative: "0.001",
  mark_price: "47091.6",
  index_price: "47105.68",
};
const message = (channel, result) => ({ event: "update", channel, time_ms: now, result });
const apply = (frame, state = subscribed) => updatePerpetual(state, frame, contract, now);

test("only a successful acknowledgment for the selected liquidation subscription enables orders", () => {
  assert.deepEqual(apply(ack, initial), subscribed);
  for (const bad of [
    { channel: tickerChannel },
    { result: { status: "fail" } },
    { error: { code: 2 } },
    { payload: ["ETH_USDT"] },
    { event: "unsubscribe" },
    { event: "update" },
  ])
    assert.equal(apply({ ...ack, ...bad }, initial).subscribed, false);
  assert.equal(apply({ ...ack, event: "unsubscribe" }).subscribed, false);
  assert.equal(apply(message(liquidationChannel, [order]), initial), initial);
});

test("Gate ticker uses the funding fraction and the selected row's own UTC timestamp", () => {
  const current = apply(message(tickerChannel, [ticker, { ...ticker, contract: "ETH_USDT" }]));
  assert.deepEqual(current, {
    ...subscribed,
    status: "live",
    ticker: { time: now - 34, rate: 0.0000924, mark: 47091.6, index: 47105.68 },
  });
  const missing = { contract, funding_rate: "0", mark_price: "0", index_price: null };
  assert.deepEqual(apply(message(tickerChannel, [missing])).ticker, {
    time: now,
    rate: 0,
    mark: null,
    index: null,
  });
  const older = { ...ticker, t: now - 2000 };
  assert.equal(apply(message(tickerChannel, [older]), current), current);
  const negative = { ...ticker, funding_rate: "-0.0001" };
  assert.equal(apply(message(tickerChannel, [negative])).ticker.rate, -0.0001);
});

test("individual orders keep signed quantities, same-time duplicates and descending exchange time", () => {
  const next = apply(
    message(liquidationChannel, [
      order,
      { ...order, size: "4.5", time: now },
      order,
      { ...order, contract: "ETH_USDT" },
    ]),
  );
  const expected = { time: order.time, price: 46942.8, size: -98 };
  assert.deepEqual(next.events, [{ time: now, price: 46942.8, size: 4.5 }, expected, expected]);
  const batch = Array.from({ length: 80 }, (_, i) => ({ ...order, time: now - i - 1 }));
  const capped = apply(message(liquidationChannel, batch.reverse()), next);
  assert.equal(capped.events.length, 50);
  assert.equal(capped.events[0].time, now);
  assert.equal(capped.events.at(-1).time, now - 49);
  assert.equal(next.events.length, 3);
});

test("unrelated, stale, malformed and future messages cannot mark the feed live", () => {
  const wrong = [
    { contract: "ETH_USDT" },
    { t: now - staleAfter },
    { t: now + 5001 },
    { funding_rate: "" },
    { funding_rate: false },
    { funding_rate: null },
  ];
  const invalid = [
    { time: now / 1000 },
    { time: now + 5001 },
    { time: now - staleAfter },
    { price: 0 },
    { price: -15 },
    { price: "" },
    { size: "NaN" },
    { size: true },
    { size: 0 },
  ];
  for (const frame of [
    null,
    [],
    {},
    { channel: "futures.pong" },
    message(
      tickerChannel,
      wrong.map((fields) => ({ ...ticker, ...fields })),
    ),
    message(
      liquidationChannel,
      invalid.map((fields) => ({ ...order, ...fields })),
    ),
    { ...message(tickerChannel, [ticker]), error: { code: 1 } },
    message("spot.tickers", [ticker]),
    message("futures.trades", [order]),
  ])
    assert.equal(apply(frame), subscribed);
});

test("cross-settlement and late WebSocket snapshots never replace a fresher funding rate",()=>{
  const feed={...initial,status:"live",ticker:{time:now-1000,rate:0.02,mark:98,index:99}};
  const old={asOf:now-3000,next:now,intervalHours:1};
  const current={asOf:now+10,next:now+3600000,intervalHours:1};
  assert.equal(perpetualQuote(feed,old,now-200),feed.ticker);
  assert.equal(perpetualQuote(feed,old,now+200),null);
  assert.equal(perpetualQuote(feed,current,now+200),null);
  feed.ticker={...feed.ticker,time:now+100};
  assert.equal(perpetualQuote(feed,current,now+200),feed.ticker);
  assert.equal(perpetualQuote(feed,old,now+200),feed.ticker);
  assert.equal(perpetualQuote(feed,current,now+22000),null);
  assert.equal(perpetualQuote({...feed,status:"offline"},current,now+200),null);
});
