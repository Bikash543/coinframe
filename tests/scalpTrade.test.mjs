import { targetFor, pricePlan, netReturn } from "../src/lib/scalp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  blank,
  processQuote,
  parseAccount,
  closePosition,
  updateExits,
  exitError,
} from "../src/features/engine.ts";

const hooks = registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/lib/"))
      return next(new URL("../src/lib/" + spec.slice(6) + ".ts", import.meta.url).href, ctx);
    if (spec === "./engine") return next(spec + ".ts", ctx);
    if (spec === "./assets.json") return { ...next(spec, ctx), importAttributes: { type: "json" } };
    return next(spec, ctx);
  },
});
const { sameSetup, alreadyAccepted, decideScalp, spendableMargin } = await import(
  "../src/features/scalpTrade.ts"
);
hooks.deregister();

const started = 1800000000000;
const now = started + 15000;
const quote = (price = 100, asOf = now) => ({ symbol: "BTC", price, asOf });
const candidate = {
  symbol: "BTC",
  plan: {
    time: started / 1000,
    side: "Long",
    pattern: "Breakout",
    regime: "Normal",
    entry: 100,
    stop: 99,
    ratio: 2,
    target: targetFor("Long", 100, 99, 2),
    leverage: 2,
  },
};
const size = { margin: 20.25, leverage: 7 };
const row = { asset: { symbol: "BTC", rank: 1 }, read: { plan: candidate.plan }, exchange: "Binance" };

test("radar only accepts a fresh, still matching primary venue setup in the top 50", () => {
  assert.equal(sameSetup(candidate, row), true);
  for (const changed of [
    { asset: { symbol: "BTC", rank: 51 } },
    { asset: { ...row.asset, excluded: "ineligible" } },
    { exchange: "Bybit" },
    { outcome: "Stop" },
    { read: { plan: { ...candidate.plan, stop: 98 } } },
    { read: null },
  ])
    assert.equal(sameSetup(candidate, { ...row, ...changed }), false);
  for (const q of [
    quote(99),
    quote(candidate.plan.target),
    quote(104),
    quote(100, now - 8001),
    quote(100, now + 2001),
    quote(100, started - 1),
    { ...quote(), symbol: "SOL" },
  ])
    assert.ok(decideScalp(blank, candidate, size, q, now).error);
  assert.match(
    decideScalp(blank, candidate, size, quote(100, started + 300000), started + 300000).error,
    /expired/,
  );
  assert.equal(blank.positions.length, 0);
});

test("paper sizing overrides the model without touching its levels and executes once", () => {
  const fill = decideScalp(blank, candidate, size, quote(), now);
  assert.equal(fill.entry, 100);
  const [position] = fill.account.positions;
  assert.deepEqual(
    [position.margin, position.leverage, position.takeProfit, position.stopLoss, position.scalpAt],
    [20.25, 7, candidate.plan.target, 99, started],
  );
  assert.equal(candidate.plan.leverage, 2);
  assert.equal(alreadyAccepted(fill.account, candidate), true);
  assert.ok(decideScalp(fill.account, candidate, size, quote(), now).error);
  const closed = processQuote(fill.account, quote(102.6, now + 500), now + 500);
  assert.equal(closed.history[0].reason, "Take profit");
  assert.equal(alreadyAccepted(closed, candidate), true);
  assert.ok(decideScalp(closed, candidate, size, quote(), now).error);
  assert.deepEqual(parseAccount(JSON.stringify(closed)), closed);
});
test("a reprice never silently changes a fill, size or leverage and expires after 15 seconds", () => {
  const { ask } = decideScalp(blank, candidate, size, quote(100.1), now);
  assert.deepEqual(ask, {
    price: 100.1,
    expires: now + 15000,
    ...size,
    ratio: 2,
    target: targetFor("Long", 100.1, 99, 2),
  });
  for (const [terms, q, at] of [
    [size, quote(100.12), now],
    [{ ...size, margin: 25 }, quote(100.1), now],
    [{ ...size, leverage: 4 }, quote(100.1), now],
    [size, quote(100.1, ask.expires), ask.expires],
  ]) {
    const again = decideScalp(blank, candidate, terms, q, at, ask);
    assert.ok(again.ask);
    assert.equal(again.account, undefined);
  }
  const accepted = decideScalp(blank, candidate, size, quote(100.1), now, ask);
  assert.equal(accepted.entry, 100.1);
  const p = processQuote(accepted.account, quote(98.9, now + 300), now + 300);
  assert.equal(p.history[0].reason, "Stop loss");
});

test("sizing enforces balance, 1–50x leverage, precision and liquidation distance", () => {
  for (const bad of [
    { margin: 0.99 },
    { margin: 4.256 },
    { margin: 10001 },
    { leverage: 0 },
    { leverage: 1.4 },
    { leverage: 51 },
  ]) {
    assert.ok(decideScalp(blank, candidate, { ...size, ...bad }, quote(), now).error);
  }
  const high = { ...size, leverage: 50 };
  assert.equal(decideScalp(blank, candidate, high, quote(), now).account.positions[0].leverage, 50);
  const wide = { ...candidate, plan: pricePlan({ ...candidate.plan, stop: 97 }, 2) };
  assert.match(decideScalp(blank, wide, high, quote(), now).error, /liquidation/);
  const little = { ...blank, balance: 25, startingBalance: 25 };
  const open = decideScalp(little, candidate, size, quote(), now);
  assert.match(
    decideScalp(open.account, { ...candidate, symbol: "ETH" }, size, { ...quote(), symbol: "ETH" }, now)
      .error,
    /balance/,
  );
});

for (const side of ["Long", "Short"]) {
  test(
    side +
      " radar fills stay open across the old timer, reload and multiple days until a price or manual exit",
    () => {
      const isLong = side === "Long";
      const trade = isLong
        ? candidate
        : {
            ...candidate,
            plan: { ...candidate.plan, side, stop: 101, target: targetFor(side, 100, 101, 2) },
          };
      const fill = decideScalp(blank, trade, size, quote(), now);
      let a = fill.account;
      for (const age of [1799999, 1800000, 1800001, 24 * 3600000, 14 * 86400000]) {
        const at = started + age;
        a = parseAccount(JSON.stringify(processQuote(a, quote(100.1, at), at)));
        assert.equal(a.positions.length, 1);
        assert.equal(a.positions[0].id, fill.id);
        assert.equal(a.positions[0].leverage, size.leverage);
        assert.equal(a.history.length, 0);
      }
      const at = started + 15 * 86400000;
      const latest = quote(100.1, at);
      const exits = isLong ? { stopLoss: 99.5, takeProfit: 101 } : { stopLoss: 100.5, takeProfit: 99 };
      assert.equal(exitError(a.positions[0], latest, at, exits), null);
      const edited = updateExits(a, fill.id, latest, at, exits);
      assert.equal(edited.positions[0].stopLoss, exits.stopLoss);
      assert.equal(edited.positions[0].takeProfit, exits.takeProfit);
      const manual = closePosition(edited, fill.id, latest, at);
      assert.equal(manual.history[0].reason, "Manual");
      assert.equal(manual.positions.length, 0);
      for (const [price, reason] of [
        [exits.stopLoss, "Stop loss"],
        [exits.takeProfit, "Take profit"],
      ]) {
        const result = processQuote(edited, quote(price, at + 1), at + 1);
        assert.equal(result.positions.length, 0);
        assert.equal(result.history[0].reason, reason);
        assert.equal(result.history[0].leverage, size.leverage);
        assert.deepEqual(parseAccount(JSON.stringify(result)), result);
      }
    },
  );
}

test("old journal entries are readable after timed exits are retired", () => {
  const { account, id } = decideScalp(blank, candidate, size, quote(), now);
  const at = started + 1800000;
  const archived = closePosition(account, id, quote(100.1, at), at);
  archived.history[0].reason = "Time limit";
  assert.deepEqual(parseAccount(JSON.stringify(archived)), archived);
});

test("a second setup for the same coin cannot resize or auto-close an older fill", () => {
  const first = decideScalp(blank, candidate, size, quote(), now);
  const at = started + 3600000;
  const second = decideScalp(
    first.account,
    { ...candidate, plan: { ...candidate.plan, time: at / 1000 } },
    { margin: 12.25, leverage: 4 },
    quote(100, at),
    at,
  );
  const a = parseAccount(JSON.stringify(second.account));
  assert.deepEqual(
    a.positions.map((t) => [t.id, t.leverage, t.margin]),
    [
      [second.id, 4, 12.25],
      [first.id, 7, 20.25],
    ],
  );
  const later = at + 3600000;
  const closed = closePosition(a, second.id, quote(100, later), later);
  assert.equal(closed.history[0].reason, "Manual");
  assert.equal(closed.positions.length, 1);
  assert.equal(closed.positions[0].id, first.id);
  assert.equal(closed.positions[0].leverage, 7);
});

test("the active scan survives journal rotation, resync and other concurrent setups", () => {
  const first = decideScalp(blank, candidate, size, quote(), now);
  const other = { ...candidate, symbol: "ETH" };
  const next = decideScalp(first.account, other, size, { ...quote(), symbol: "ETH" }, now);
  const after = processQuote(
    processQuote(next.account, quote(103, now + 1), now + 1),
    { ...quote(103, now + 2), symbol: "ETH" },
    now + 2,
  );
  assert.equal(after.positions.length, 0);
  const rotated = parseAccount(JSON.stringify({ ...after, history: [] }));
  assert.deepEqual(rotated.scalpReceipts, { at: started, symbols: ["BTC", "ETH"] });
  assert.match(
    decideScalp(rotated, candidate, size, quote(100, now + 3), now + 3).error,
    /already accepted/,
  );
  const later = { ...candidate, plan: { ...candidate.plan, time: candidate.plan.time + 300 } };
  const fresh = decideScalp(rotated, later, size, quote(100, now + 300000), now + 300000);
  assert.deepEqual(fresh.account.scalpReceipts, { at: started + 300000, symbols: ["BTC"] });
  for (const receipts of [
    null,
    {},
    { at: 1, symbols: ["BTC"] },
    { at: started, symbols: ["BTC", "BTC"] },
    { at: started, symbols: [null] },
  ]) {
    assert.equal(parseAccount(JSON.stringify({ ...blank, scalpReceipts: receipts })), null);
  }
});
test("Max permits an exact cent without rounding up unavailable funds", () => {
  for (const n of [1.15, 19.99, 1, 5.55, 99.95]) assert.equal(spendableMargin(n), n);
  assert.equal(spendableMargin(19.99999), 19.99);
  assert.equal(spendableMargin(0.99999), 0.99);
});

test("repricing both directions keeps the stop fixed and confirms a cost-adjusted 1:2 or 1:3 before filling", () => {
  for (const side of ["Long", "Short"])
    for (const ratio of [2, 3])
      for (const price of [99.9, 100, 100.7])
        for (const leverage of [1, 4, 7, 20, 50]) {
          const plan = pricePlan({ ...candidate.plan, side, stop: side === "Long" ? 99 : 101 }, ratio);
          const testTrade = { ...candidate, plan };
          const terms = { ...size, leverage };
          let decision = decideScalp(blank, testTrade, terms, quote(price), now);
          if (price !== 100) {
            const { ask } = decision;
            assert.equal(ask.ratio, ratio);
            assert.equal(ask.target, targetFor(side, price, plan.stop, ratio));
            assert.notEqual(ask.target, plan.target);
            for (const stale of [
              { ...ask, target: plan.target },
              { ...ask, ratio: 1 },
            ]) {
              assert.ok(decideScalp(blank, testTrade, terms, quote(price), now, stale).ask);
            }
            decision = decideScalp(blank, testTrade, terms, quote(price), now, ask);
          }
          const position = decision.account?.positions[0];
          assert.ok(position, decision.error);
          assert.equal(position.leverage, leverage);
          assert.equal(position.margin, terms.margin);
          assert.equal(position.stopLoss, plan.stop);
          assert.equal(position.takeProfit, targetFor(side, price, plan.stop, ratio));
          assert.ok(position.entryPlan.reward / position.entryPlan.risk >= ratio);
          const risk = -netReturn(side, price, plan.stop);
          assert.ok(Math.abs(netReturn(side, price, position.takeProfit) / risk - ratio) < 1e-9);
          const against = { ...testTrade, plan: pricePlan(plan, ratio === 2 ? 3 : 2) };
          assert.ok(decideScalp(decision.account, against, terms, quote(price), now).error);
          assert.equal(sameSetup(testTrade, { ...row, read: { plan: against.plan } }), false);
        }
});

test("paper recheck rejects a revised setup that no longer passes the entry filter", () => {
  const selected = {
    ...candidate,
    plan: { ...candidate.plan, selection: { qualifies: true }, focused: false },
  };
  const verified = { ...row, read: { plan: selected.plan } };
  assert.equal(sameSetup(selected, verified), true);
  for (const selection of [undefined, { qualifies: false }]) {
    assert.equal(
      sameSetup(selected, { ...verified, read: { plan: { ...selected.plan, selection } } }),
      false,
    );
  }
});
