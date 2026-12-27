import { test } from "node:test";
import assert from "node:assert/strict";
import {
  keyFor,
  targetDistance,
  ruleId,
  arm,
  evaluate,
  fresh,
  parseTarget,
  readAlerts,
  maxActive,
} from "../src/features/priceAlertRules.ts";
const t = 1_800_000_000_000;
const symbols = new Set(["BTC", "ETH"]);
const empty = { active: [], history: [] };
const alert = { symbol: "BTC", above: true, target: 110 };
const quote = (price, asOf = t, symbol = "BTC") => ({ price, symbol, asOf });
const tick = (state, ...quotes) => evaluate(state, new Map(quotes.map((q) => [q.symbol, q])), t + 500);
test("price alerts accept positive decimal USDT targets only", () => {
  for (const x of ["", "0", "NaN", "-3", "Infinity", "1e4", "0x12", "0.", "7,0", "."])
    assert.equal(parseTarget(x), null);
  assert.equal(parseTarget(" .00000003 "), 3e-8);
  assert.equal(parseTarget("100.2"), 100.2);
});
test("supplied quotes must be fresh and match a unique active target", () => {
  for (const q of [undefined, quote(0), quote(Infinity), quote(9, t + 5001), quote(92, t - 30001)])
    assert.equal(fresh(q, t), false);
  assert.equal(arm(empty, alert, quote(91, t, "ETH"), t), empty);
  const state = arm(empty, alert, quote(90), t);
  assert.equal(arm(state, alert, quote(90), t), state);
  assert.equal(arm(state, { ...alert, target: NaN }, quote(90), t), state);
  for (const q of [
    quote(110),
    quote(110, t - 1),
    quote(110, t + 7000),
    quote(110, t + 1, "ETH"),
    quote(108, t + 1),
  ])
    assert.equal(tick(state, q).next, state);
  assert.equal(evaluate(state, new Map([["BTC", quote(110, t + 1)]]), t + 31000).next, state);
});
test("an alert saved without a quote waits for its first valid observation on either side", () => {
  const up = arm(empty, alert, undefined, t);
  const both = arm(up, { ...alert, above: false }, undefined, t);
  const saved = readAlerts(JSON.stringify(both), symbols);
  assert.deepEqual(saved, both);
  assert.equal(saved.active.length, 2);
  assert.ok(saved.active.every((row) => row.pending && row.waiting));
  assert.equal(arm(saved, alert, undefined, t), saved);
  for (const q of [quote(100), quote(90, t - 1), quote(0, t + 1), quote(90, t + 7000)])
    assert.equal(tick(saved, q).next, saved);
  assert.equal(evaluate(saved, new Map([["BTC", quote(100, t + 1, "ETH")]]), t + 500).next, saved);
  const first = tick(saved, quote(120, t + 2));
  assert.deepEqual(first.hits, []);
  assert.ok(first.next.active.every((row) => !row.pending && row.since === t + 2));
  assert.deepEqual(
    first.next.active.map((row) => row.waiting),
    [false, true],
  );
  assert.equal(tick(first.next, quote(90, t + 2)).next, first.next);
  const down = tick(first.next, quote(98, t + 3));
  assert.deepEqual(
    down.hits.map((hit) => hit.above),
    [false],
  );
  const crossed = tick(down.next, quote(110, t + 4));
  assert.deepEqual(
    crossed.hits.map((hit) => hit.above),
    [true],
  );
  assert.equal(crossed.next.active.length, 0);
});
test("an exact first touch needs a reset and another crossing", () => {
  const pending = arm(empty, alert, undefined, t);
  const first = tick(pending, quote(alert.target, t + 1));
  assert.deepEqual(first.hits, []);
  assert.equal(first.next.active[0].waiting, true);
  assert.equal(first.next.active[0].pending, undefined);
  assert.equal(tick(first.next, quote(120, t + 2)).next, first.next);
  const reset = tick(first.next, quote(100, t + 3)).next;
  assert.equal(tick(reset, quote(110, t + 4)).hits.length, 1);
});
test("only the primary venue can establish, reset or trigger an alert", () => {
  const pending = arm(empty, alert, undefined, t);
  const armed = arm(empty, alert, quote(90), t);
  const waiting = arm(empty, alert, quote(120), t);
  for (const source of ["Bybit", "Gate", "", "Other", null]) {
    const high = { ...quote(115, t + 1), source };
    const low = { ...quote(95, t + 1), source };
    assert.equal(fresh(high, t), false);
    assert.equal(arm(empty, alert, low, t), empty);
    assert.equal(tick(pending, low).next, pending);
    assert.equal(tick(waiting, low).next, waiting);
    assert.equal(tick(armed, high).next, armed);
  }
  assert.equal(tick(armed, { ...quote(110, t + 2), source: "Binance" }).hits.length, 1);
  const gate = arm(empty, { ...alert, symbol: "EVAA" }, quote(100, t, "EVAA"), t);
  const next = quote(115, t + 2, "EVAA");
  assert.equal(tick(gate, { ...next, source: "Binance" }).next, gate);
  assert.equal(tick(gate, { ...next, source: "Gate" }).hits.length, 1);
  assert.equal(fresh(quote(115, t, "UNKNOWN"), t), false);
  assert.equal(arm(empty, { ...alert, symbol: "UNKNOWN" }, undefined, t), empty);
});
test("invalid pending states and missing timestamps cannot become monitored targets", () => {
  for (const now of [0, NaN, Infinity]) assert.equal(arm(empty, alert, undefined, now), empty);
  const row = { ...alert, since: t, waiting: false };
  for (const pending of [true, null, "yes", 1]) {
    assert.deepEqual(readAlerts(JSON.stringify({ active: [{ ...row, pending }] }), symbols), empty);
  }
});
test("up and down alerts trigger only once, including exact touches and gaps", () => {
  const upper = arm(empty, alert, quote(80), t);
  const both = arm(upper, { above: false, target: 50, symbol: "ETH" }, quote(55, t, "ETH"), t);
  const result = tick(both, quote(110, t + 1), quote(47, t + 2, "ETH"));
  assert.equal(result.next.active.length, 0);
  assert.deepEqual(
    result.hits.map((h) => [h.symbol, h.price]),
    [
      ["ETH", 47],
      ["BTC", 110],
    ],
  );
  assert.deepEqual(result.hits, result.next.history);
  assert.equal(tick(result.next, quote(120, t + 3)).next, result.next);
  assert.equal(upper.history.length, 0);
});
test("rearming beyond a threshold waits for a reset before another crossing", () => {
  const armed = arm(empty, alert, quote(110), t);
  assert.equal(armed.active[0].waiting, true);
  assert.equal(tick(armed, quote(115, t + 2)).next, armed);
  const reset = tick(armed, quote(109, t + 4)).next;
  assert.equal(reset.active[0].waiting, false);
  assert.equal(tick(reset, quote(115, t + 3)).next, reset);
  const fired = tick(reset, quote(115, t + 7)).next;
  assert.equal(fired.history[0].time, t + 7);
  assert.equal(ruleId(fired.history[0]), ruleId(alert));
});
test("storage separates accounts, restores valid rows once and limits growth", () => {
  assert.notEqual(keyFor(null), keyFor("alpha"));
  assert.notEqual(keyFor("alpha"), keyFor("beta"));
  for (const raw of [null, "{", "{}", "null", '{"active":[null,3]}'])
    assert.deepEqual(readAlerts(raw, symbols), empty);
  const state = arm(empty, alert, quote(100), t);
  const row = state.active[0];
  const damaged = JSON.stringify({
    active: [row, row, { ...row, symbol: "BAD" }],
    history: [null, { ...row, price: 20, time: t }],
  });
  assert.deepEqual(readAlerts(damaged, symbols), state);
  const many = readAlerts(
    JSON.stringify({ active: Array.from({ length: 150 }, (_, i) => ({ ...row, target: i + 1 })) }),
    symbols,
  );
  assert.equal(many.active.length, maxActive);
  assert.equal(arm(many, alert, quote(109), t), many);
  const full = tick(many, quote(150, t + 1)).next;
  assert.deepEqual(readAlerts(JSON.stringify(full), symbols), full);
});

test("distance uses the current spot quote and doesn't round tiny moves to zero", () => {
  assert.equal(targetDistance(101, 100), "1.00% above spot");
  assert.equal(targetDistance(0.00000007, 0.0000001), "30.00% below spot");
  assert.equal(targetDistance(50000.01, 50000), "<0.01% above spot");
  assert.equal(targetDistance(20, 20), "At target");
  assert.equal(targetDistance(20, 0), "Distance unavailable");
});

test("alerts use the current primary listing independently of historical Binance archives", () => {
  for (const symbol of ["GLMR", "GNS", "HEI", "MOVR"]) {
    const q = quote(91, t, symbol);
    assert.equal(fresh({ ...q, source: "Binance" }, t), false);
    assert.equal(fresh({ ...q, source: "Gate" }, t), true);
  }
});
