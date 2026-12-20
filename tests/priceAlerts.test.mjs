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
test("fresh quotes, matching markets and unique active targets are required", () => {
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
