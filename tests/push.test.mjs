import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  trustedEndpoint,
  parseSnapshot,
  outcome,
} from "../supabase/functions/coinframe-push/rules.mjs";

test("push destinations require an exact supported origin and token path", () => {
  for (const endpoint of [
    "fcm.googleapis.com/fcm/send/token:abc_DEF",
    "updates.push.services.mozilla.com/wpush/v2/abc123",
    "web.push.apple.com/abc_def0123456",
  ])
    assert(trustedEndpoint("https://" + endpoint));
  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/test",
    "https://example.org/push/token",
    "https://fcm.googleapis.com.example.org/fcm/send/test",
    "https://web.push.apple.com/user?foo=1",
    "https://web.push.apple.com/user/abc",
    "https://fcm.googleapis.com/fcm/send/" + "b".repeat(1501),
  ])
    assert(!trustedEndpoint(endpoint));
});
test("background scans use fresh USDT snapshots for each venue", () => {
  const t = 1800000000000;
  const data = [
    { symbol: "BTCUSDT", price: "12.75" },
    { symbol: "ETHUSDT", price: "0" },
    { symbol: "BTCUSDC", price: "15" },
    { symbol: "ETHUSDT", price: "Infinity" },
  ];
  const ticker = parseSnapshot("Binance", data, t, t + 5000);
  assert.equal(ticker.size, 1);
  assert.equal(ticker.get("BTC").price, 12.75);
  assert.equal(parseSnapshot("Binance", data, t, t + 30001).size, 0);
  assert.equal(parseSnapshot("Binance", data, t, t - 5001).size, 0);
  assert.equal(
    parseSnapshot("Gate", [{ currency_pair: "O_USDT", last: "4.5" }], t, t).get("O").price,
    4.5,
  );
});
test("expired subscriptions are pruned and temporary errors have bounded retries", () => {
  assert.equal(outcome(201, 1), "delivered");
  for (const status of [404, 410]) assert.equal(outcome(status, 1), "remove");
  for (const status of [0, 408, 429, 502]) {
    assert.equal(outcome(status, 2), "retry");
    assert.equal(outcome(status, 3), "failed");
  }
  assert.equal(outcome(400, 1), "failed");
});
test("push worker only shows valid alerts and links to a market on this origin", async () => {
  const actions = {},
    opened = [],
    shown = [];
  const self = {
    addEventListener: (key, f) => (actions[key] = f),
    registration: { showNotification: (title, options) => shown.push({ title, options }) },
    clients: { matchAll: async () => [], openWindow: (value) => opened.push(value) },
  };
  vm.runInNewContext(readFileSync(new URL("../public/coinframe-push.js", import.meta.url), "utf8"), {
    self,
  });
  let pending;
  const trigger = (row) => {
    actions.push({
      data: { json: () => row },
      waitUntil: (p) => {
        pending = p;
      },
    });
    return pending;
  };
  const id = "10000000-0000-4000-8000-000000000000";
  const valid = { id, symbol: "BTC", above: true, price: 100, target: 100 };
  await trigger({ ...valid, symbol: "//example.org" });
  await trigger({ ...valid, target: -1 });
  await trigger(valid);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].options.tag, "coinframe-" + id);
  actions.notificationclick({
    notification: { data: shown[0].options.data, close() {} },
    waitUntil() {},
  });
  assert.deepEqual(opened, ["/overview?market=BTC"]);
});
