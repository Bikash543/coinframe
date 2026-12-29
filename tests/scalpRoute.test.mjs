import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import source from "../scripts/radar-universe.json" with { type: "json" };
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (ctx.parentURL?.includes("/node_modules/")) return next(id, ctx);
    if (id.startsWith("@/lib/")) id = new URL("../src/lib/" + id.slice(6), import.meta.url).href;
    if (id.endsWith(".json")) return { ...next(id, ctx), importAttributes: { type: "json" } };
    if ((id.startsWith("file:") || id.startsWith(".")) && !/\.(m?js|ts)$/.test(id))
      return next(id + ".ts", ctx);
    return next(id, ctx);
  },
});
const { GET } = await import("../src/app/api/scalp/route.ts");
const { selectRatio } = await import("../src/lib/scalpRanks.ts");
hooks.deregister();

test("Radar returns both ratios in one scan, checks only the primary venue, and keeps replay samples separate", async (t) => {
  const open = Date.UTC(2026, 11, 25, 11, 5),
    now = open + 106000;
  t.mock.timers.enable({ apis: ["Date"], now });
  let age = 0,
    high = 101.69,
    ranks = 0;
  const quotes = [];
  const assets = source.assets.map(({ symbol, id, rank }) => ({
    id,
    symbol,
    rank,
    name: symbol,
    price_usd: "101.68",
    market_cap_usd: String(100000 - rank),
  }));
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.hostname.includes("coinlore")) {
      ranks++;
      return Response.json({ data: assets, meta: { synced_at: new Date(Date.now()).toISOString() } });
    }
    const params = url.searchParams,
      limit = Number(params.get("limit"));
    const gate = params.has("currency_pair");
    const pair = params.get("symbol") || params.get("currency_pair");
    quotes.push([pair, limit]);
    const bars = Array.from({ length: 120 }, (_, i) => {
      const n = i - 58,
        stamp = open + (i - 119) * 300000;
      const x = 100 + n * 0.025;
      const [o, h, l, c, v] =
        i === 119
          ? [101.68, high, 101.67, 101.68, 70]
          : i === 118
            ? [101.5, 101.7, 101.48, 101.68, 100]
            : [x, x + 0.06, x - 0.04, x + 0.02, 42];
      return gate
        ? [stamp / 1000, 4000, c, h, l, o, v, i < 119]
        : [stamp, o, h, l, c, v, stamp + 299999];
    }).slice(-limit);
    return Response.json(bars, { headers: { Date: new Date(Date.now() - age).toUTCString() } });
  });
  const query = (params) => GET(new Request("http://localhost/api/scalp?" + params));
  for (const key of [
    "page=5",
    "view=history&market=BTC&rr=1",
    "view=check&market=btc",
    "view=bad",
    "view=history&market=../BTC",
  ])
    assert.equal((await query(key)).status, 400);
  assert.equal(ranks, 0);
  const [scan, second] = await Promise.all([query("page=0"), query("page=0")]);
  const batch = await scan.json();
  assert.deepEqual(await second.json(), batch);
  assert.equal(ranks, 1);
  assert.equal(batch.rows.length, 10);
  assert.equal(quotes.filter(([p]) => p === "BTCUSDT").length, 1);
  const row = batch.rows[0];
  assert.equal(row.exchange, "Binance");
  const two = row.read.plan,
    three = selectRatio(row, 3).read.plan;
  assert.equal(two.ratio, 2);
  assert.equal(three.ratio, 3);
  assert.equal(two.stop, three.stop);
  assert.ok(three.target > two.target);
  assert.ok(two.reward / two.risk >= 2 && three.reward / three.risk >= 3);
  assert.equal(row.outcome, null);
  const checks = () => quotes.filter(([p]) => p === "BTCUSDT").length;
  const check = (rr) => query("view=check&market=BTC&rr=" + rr);
  const first = await check(2);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.equal((await first.json()).checkedAt, now);
  const calls = checks();
  high = (two.target + three.target) / 2;
  assert.equal((await check(2)).status, 409);
  assert.ok(checks() > calls, "a price check must bypass the resolved result cache");
  const alt = await (await check(3)).json();
  assert.deepEqual(alt.row.read.plan, three);
  assert.equal(alt.row.outcome, null);
  high = three.target;
  assert.equal((await check(3)).status, 409);
  high = 101.69;
  age = 9000;
  assert.equal((await check(2)).status, 409);
  age = 0;
  const gate = await (await query("view=check&market=VVV&rr=3")).json();
  assert.equal(gate.row.exchange, "Gate");
  assert.equal(gate.row.read.plan.ratio, 3);
  assert.equal((await query("view=check&market=USDT")).status, 404);
  assert.equal((await query("view=history&market=NEVER")).status, 404);
  const replay = async (rr) => (await query("view=history&market=BTC&rr=" + rr)).json();
  const [a, b] = await Promise.all([replay(2), replay(3)]);
  assert.equal(a.archive.ratio, 2);
  assert.equal(b.archive.ratio, 3);
  assert.equal(a.trades.length, b.trades.length);
  assert.notEqual(a.trades[0][5], b.trades[0][5]);
  assert.equal(a.snapshot, b.snapshot);
  assert.equal(ranks, 1);
});

test("incomplete Radar pages retry promptly after a close and back off without relaxing validation", async () => {
  const { radarRefreshMs } = await import("../src/lib/scalpRanks.ts");
  const time = 1800000000;
  const pending = { asset: { excluded: null }, read: null };
  const excluded = { asset: { excluded: "Stablecoin" }, read: null };
  const ready = { ...pending, read: { plan: null } };
  const delay = (row, age) => radarRefreshMs({ rows: [row], time, issued: time * 1000 + age });
  assert.equal(delay(pending, 1500), 5000);
  assert.equal(delay(pending, 31000), 9500);
  assert.equal(delay(pending, 90000), 15000);
  assert.equal(delay(ready, 1500), 15000);
  assert.equal(delay(excluded, 1500), 15000);
});
