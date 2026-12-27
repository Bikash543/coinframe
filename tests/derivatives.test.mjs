import assert from "node:assert/strict";
import { test } from "node:test";
import { parseContractStats, parseFunding, parseFundingHistory } from "../src/lib/derivatives.ts";

const minute = 60_000;
const close = Date.UTC(2026, 11, 19, 7, 37);
const now = close + 15_000;
const bar = {
  time: close / 1000 - 60,
  lsr_account: 1.3670487568614789,
  long_users: 16935,
  short_users: 12388,
  lsr_taker: 1.463728868094006,
  top_lsr_account: 0.4352941176470588,
  top_long_account: 37,
  top_short_account: 85,
  top_lsr_size: 1.0454483661686484,
  short_liq_size: 22,
  short_liq_amount: 0.0022,
  short_liq_usd_new: 103.8246,
  long_liq_usd_new: 0,
  open_interest_usd: 3667844698.1772,
  open_interest: 777201004,
};

test("Gate statistics use account ratios and USDT notionals for the closed minute", () => {
  assert.deepEqual(parseContractStats([bar], now), [
    {
      time: close,
      longs: 0,
      shorts: 103.8246,
      ratio: 16935 / 12388,
      topRatio: 37 / 85,
      oi: 3667844698.1772,
    },
  ]);
  const [legacy] = parseContractStats(
    [
      {
        time: String(bar.time),
        lsr_account: "2.1",
        top_lsr_account: "0.8",
        long_liq_usd: "500",
        short_liq_usd: "100",
        short_liq_usd_new: "200",
      },
    ],
    now,
  );
  assert.deepEqual(legacy, { time: close, longs: 500, shorts: 200, ratio: 2.1, topRatio: 0.8, oi: null });
});

test("missing, malformed or undefined values do not masquerade as zero or other measures", () => {
  const partial = {
    time: bar.time,
    long_liq_size: 1,
    long_liq_amount: 1,
    short_liq_usd: "0",
    lsr_taker: 2,
    top_lsr_size: 4,
    open_interest: 123,
  };
  const expected = { time: close, longs: null, shorts: 0, ratio: null, topRatio: null, oi: null };
  assert.deepEqual(parseContractStats([partial], now), [expected]);
  for (const bad of [null, false, "", " ", "abc", "1x", -1, Infinity, NaN, []]) {
    assert.deepEqual(
      parseContractStats(
        [
          {
            ...partial,
            long_liq_usd: bad,
            lsr_account: bad,
            top_lsr_account: bad,
            open_interest_usd: bad,
          },
        ],
        now,
      ),
      [expected],
    );
  }
  const [zero] = parseContractStats([{ ...bar, short_users: 0, top_long_account: 0 }], now);
  assert.equal(zero.ratio, null);
  assert.equal(zero.topRatio, 0);
});

test("minute statistics are sorted, deduplicated and reject partial, off-grid or stale rows", () => {
  const earlier = { ...bar, time: bar.time - 3 * 60 };
  const incomplete = { ...bar, time: bar.time + 60 };
  const list = [bar, earlier, null, earlier, incomplete, { ...bar, time: bar.time - 1 }];
  assert.deepEqual(
    parseContractStats(list, now).map((p) => p.time),
    [close - 3 * minute, close],
  );
  assert.deepEqual(parseContractStats([incomplete], now), []);
  assert.deepEqual(parseContractStats([bar], close + 5 * minute + 1), []);
  assert.deepEqual(parseContractStats([bar], NaN), []);
  assert.deepEqual(parseContractStats({ error: "busy" }, now), []);
  const rows = Array.from({ length: 350 }, (_, i) => ({ ...bar, time: bar.time - 60 * i }));
  assert.equal(parseContractStats(rows, now).length, 300);
});

test("conflicting minute statistics leave a gap in any order, even with a third copy", () => {
  const current = { ...bar, mark_price: 100, long_taker_size: 5, short_taker_size: 3 };
  const equal = { ...current, time: String(bar.time), mark_price: "100.0", long_liq_usd_new: "0" };
  assert.deepEqual(parseContractStats([current, equal], now), parseContractStats([current], now));
  const earlier = { ...bar, time: bar.time - 60 };
  for (const change of [
    { open_interest_usd: 4 },
    { mark_price: 99 },
    { long_taker_size: 0 },
    { short_taker_size: null },
    { top_short_account: 42 },
    { short_users: 12387 },
    { long_liq_usd_new: 1 },
    { short_liq_usd_new: 1 },
  ]) {
    const conflict = { ...current, ...change };
    for (const rows of [[current, conflict, equal], [conflict, equal, current]]) {
      assert.deepEqual(parseContractStats([earlier, ...rows], now), parseContractStats([earlier], now));
    }
  }
});

const contract = {
  name: "BTC_USDT",
  type: "direct",
  status: "trading",
  funding_rate: "-0.0000912",
  funding_rate_indicative: "0.0004",
  funding_interval: 28800,
  funding_next_apply: Date.UTC(2026, 11, 19, 8) / 1000,
  mark_price: "47208.4",
  index_price: "47213.39",
};
const read = (body, asOf = now - 1000) => parseFunding(body, contract.name, asOf, now);

test("funding preserves fractions and converts seconds into hours and UTC milliseconds", () => {
  assert.deepEqual(read(contract), {
    rate: -0.0000912,
    next: Date.UTC(2026, 11, 19, 8),
    intervalHours: 8,
    mark: 47208.4,
    index: 47213.39,
    asOf: now - 1000,
  });
  const missing = read({
    ...contract,
    funding_rate: "0",
    funding_interval: 3600,
    mark_price: "",
    index_price: 0,
  });
  assert.equal(missing.rate, 0);
  assert.equal(missing.intervalHours, 1);
  assert.equal(missing.index, null);
  assert.equal(missing.mark, null);
});

test("expired settlements, stale snapshots and inactive or mismatched contracts fail closed", () => {
  for (const fields of [
    { name: "ETH_USDT" },
    { type: "inverse" },
    { status: "delisted" },
    { in_delisting: true },
    { is_pre_market: true },
    { contract_type: "other" },
    { funding_interval: null },
    { funding_rate: "" },
    { funding_rate: NaN },
    { funding_next_apply: now / 1000 },
    { funding_next_apply: now / 1000 + 36000 },
    { funding_interval: 0 },
  ])
    assert.equal(read({ ...contract, ...fields }), null);
  for (const time of [now - minute - 1, now + 5001, NaN]) assert.equal(read(contract, time), null);
});

test("only completed, distinct funding observations are ordered oldest to newest", () => {
  const t = close / 1000;
  const latest = { t, r: "-0.0001" };
  const rows = [
    latest,
    { t: t - 28800, r: "0" },
    latest,
    { t: t + 28800, r: 0.1 },
    null,
    { t: t - 10, r: "" },
  ];
  assert.deepEqual(parseFundingHistory(rows, now), [
    { time: close - 28800000, rate: 0 },
    { time: close, rate: -0.0001 },
  ]);
  assert.deepEqual(parseFundingHistory(null, now), []);
});
