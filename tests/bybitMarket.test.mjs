import assert from "node:assert/strict";
import { test } from "node:test";
import bybitMarket from "../netlify/edge-functions/bybit.js";

const origin = "https://coinframe.test/api/markets?";
const market = (query, code = "IN", region = "ap-south-1") =>
  bybitMarket(new Request(origin + query), { geo: { country: { code } }, server: { region } });
const tickers = "kind=tickers&source=Bybit";

test("legacy Bybit snapshots use the local edge, reject unsupported requests and pass other venues through", async (t) => {
  const now = Date.UTC(2026, 11, 29, 16, 30, 3);
  t.mock.method(Date, "now", () => now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init]);
    const row = (symbol) => ({
      symbol,
      lastPrice: "101",
      prevPrice24h: "100",
      turnover24h: "6100",
      highPrice24h: "103",
      lowPrice24h: "89",
    });
    const list = [row("BTCUSDT"), row("MNTUSDT"), row("UNKNOWNUSDT")];
    return Response.json({ retCode: 0, time: now, result: { category: "spot", list } });
  });
  assert.equal(await market("kind=featured"), undefined);
  assert.equal(await market("kind=tickers&source=Gate"), undefined);
  assert.equal(await market("kind=tickers&source=Binance"), undefined);
  assert.equal((await market(tickers, "US")).status, 403);
  assert.equal((await market(tickers, "CN")).status, 403);
  assert.equal((await market(tickers, "IN", "us-east-2")).status, 403);
  for (const query of ["&symbol=UNKNOWN", "&interval=3", "&subset=invalid"])
    assert.equal((await market(tickers + query)).status, 400);
  assert.equal((await market("kind=candles&source=Bybit&interval=5&symbol=BTC&limit=9999")).status, 400);
  assert.equal(calls.length, 0);
  const r = await market(tickers);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Netlify-Vary"), "query");
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  const rows = (await r.json()).tickers;
  assert.deepEqual(
    rows.map((x) => x.symbol),
    ["BTC", "MNT"],
  );
  assert.ok(rows.every((x) => x.asOf === now && x.source === "Bybit"));
  assert.deepEqual((await (await market(tickers + "&subset=primary")).json()).tickers, [rows[1]]);
  assert.deepEqual((await (await market("kind=featured&source=Bybit")).json()).tickers, [rows[0]]);
  assert.ok(
    calls.every(
      ([url, init]) =>
        url === "https://api.bytick.com/v5/market/tickers?category=spot" &&
        init.credentials === "omit" &&
        init.referrerPolicy === "no-referrer" &&
        !init.headers,
    ),
  );
});

test("edge candles have source and interval identity and never promote an unconfirmed bar", async (t) => {
  const now = Date.UTC(2026, 11, 29, 17, 1, 0);
  t.mock.method(Date, "now", () => now);
  const path = "kind=candles&symbol=BTC&interval=5&limit=4&source=Bybit";
  let valid = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    const list = Array.from({ length: 4 }, (_, i) => [
      now - 60000 - i * 300000,
      100,
      120,
      99,
      105,
      170,
      280,
    ]);
    if (!valid) list[1][0] -= 300000;
    assert.equal(
      url,
      "https://api.bytick.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=5&limit=4",
    );
    return Response.json({ retCode: 0, time: now, result: { category: "spot", symbol: "BTCUSDT", list } });
  });
  const data = await (await market(path)).json();
  assert.equal(data.source, "Bybit");
  assert.equal(data.symbol, "BTC");
  assert.equal(data.interval, 5);
  assert.deepEqual(
    data.candles.map((q) => q.closed),
    [true, true, true, false],
  );
  valid = false;
  assert.equal((await market(path)).status, 503);
});
