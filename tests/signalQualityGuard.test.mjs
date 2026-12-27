import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyze,
  chartTrend,
  confirmInterest,
  rejectedLevel,
  scanRow,
  spotConditions,
  spotTimeframeSummary,
  timeframeSummary,
} from "../src/features/signals.ts";

const now = Date.UTC(2026, 11, 1);
const minute = 60_000;

function history(minutes = 5, end = now, sign = 0, price = 100) {
  return Array.from({ length: 42 }, (_, i) => {
    const close = price + sign * (i - 41);
    return {
      time: end / 1000 - (42 - i) * minutes * 60,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: i === 41 ? 150 : 100,
    };
  });
}

function read(minutes, sign, oi = 1, price = 100, asOf = now) {
  const step = minutes * minute;
  const end = Math.floor(asOf / step) * step;
  return analyze(history(minutes, end, sign, price), minutes, oi, asOf);
}

test("a high-volume jump after zero volatility cannot bypass the distance guard", () => {
  for (const close of [80, 120]) {
    const bars = history().map((bar) => ({ ...bar, high: 100, low: 100 }));
    Object.assign(bars.at(-1), {
      close,
      high: Math.max(100, close),
      low: Math.min(100, close),
      volume: 500,
    });
    const spot = spotConditions(bars, 5, now);
    assert.equal(spot.state, "Unavailable");
    assert.match(spot.reason, /volatility|ATR/i);
    assert.equal(spot.closedAt, null);
    assert.equal(spot.strong, false);
    assert.equal(confirmInterest(spot, 1).state, "Unavailable");
    assert.equal(scanRow("BTC", spot, 1, now), null);
    assert.equal(chartTrend(bars, 5, now), null);
  }
});

test("overflow in the prior ranges or EMA distance invalidates a direction", () => {
  const huge = history().map((bar) => ({ ...bar, high: Number.MAX_VALUE }));
  const tiny = history().map((bar) => ({
    ...bar,
    low: 1e-301,
    open: 1e-301,
    close: 1e-301,
    high: 1e-301 + 1e-315,
  }));
  Object.assign(tiny.at(-1), { high: 1e-4, close: 1e-4, volume: 500 });
  for (const bars of [huge, tiny]) {
    const result = analyze(bars, 5, 1, now);
    assert.equal(result.state, "Unavailable");
    assert.match(result.reason, /volatility|ATR|distance/i);
  }
});

test("an incomplete volatility reading stays unavailable at the confirmation and scanner boundaries", () => {
  const good = spotConditions(history(5, now, 1), 5, now);
  for (const patch of [{ atr: null }, { atr: -1 }, { distance: null }, { distance: NaN }]) {
    const incomplete = { ...good, ...patch };
    assert.equal(confirmInterest(incomplete, 2).state, "Unavailable");
    assert.equal(scanRow("BTC", incomplete, 2, now), null);
  }
});

test("opposing pullback and failed-break alerts are withheld at every sweep depth", () => {
  for (const sign of [-1, 1]) {
    for (const depth of [0.25, 1]) {
      const bars = history();
      if (sign > 0) bars[24].high = 112;
      else bars[24].low = 88;
      Object.assign(bars.at(-1), {
        high: sign > 0 ? 109 : 101 + depth,
        low: sign > 0 ? 99 - depth : 91,
        close: 100 + 8 * sign,
        volume: 300,
      });
      const spot = spotConditions(bars, 5, now);
      assert.equal(spot.extended, true);
      assert.equal(spot.rangeConflict, false);
      assert.equal(spot.rangeEvent, sign > 0 ? "Low reclaimed" : "High rejected");
      assert.equal(spot.deepSweep, depth === 1);
      assert.equal(spot.alertConflict, true);
      const proxy = [
        spot,
        ...[15, 60].map((m) => spotConditions(history(m, now, sign, spot.close), m, now)),
      ];
      assert.equal(spotTimeframeSummary(proxy, 1).title, "Conflicting alerts");
      for (const oi of [null, 0, 1]) {
        const analysis = confirmInterest(spot, oi);
        assert.equal(analysis.state, "Wait");
        assert.match(analysis.reason, /oppos|conflict/i);
        assert.deepEqual(scanRow("BTC", spot, oi, now), []);
        const rows = [analysis, read(15, sign, 1, spot.close), read(60, sign, 1, spot.close)];
        for (const index of [0, 1]) {
          const verdict = timeframeSummary(rows, index);
          assert.equal(verdict.side, "wait");
          assert.match(verdict.title, /conflict/i);
        }
      }
    }
  }
});

test("all three distinct intervals need valid closed prices and known OI", () => {
  for (const sign of [-1, 1]) {
    const pair = [read(5, sign), read(15, sign)];
    const third = read(60, sign);
    for (const invalid of [
      null,
      pair[0],
      analyze([], 60, 1, now),
      read(60, sign, null),
      { ...third, atr: 0 },
      { ...third, distance: Infinity },
      { ...third, close: null },
      { ...third, priceTrend: null },
      { ...third, rsi: NaN },
      { ...third, checks: [] },
      { ...third, closedAt: now - 60 * minute },
    ]) {
      assert.equal(timeframeSummary([...pair, invalid], 0).side, "wait");
    }
    assert.equal(timeframeSummary(pair, 0).side, "wait");
    assert.equal(timeframeSummary([...pair, third, third], 0).side, "wait");
    assert.equal(timeframeSummary([...pair, read(60, 0, null)], 0).covered, 2);
    const missingSupport = { ...pair[0], checks: read(5, sign, 0).checks };
    assert.equal(timeframeSummary([missingSupport, pair[1], third], 0).side, "wait");
    for (const oi of [0, -1, 1]) {
      const rows = [...pair, read(60, 0, oi)];
      const result = timeframeSummary(rows, 1);
      assert.equal(result.covered, 3);
      assert.equal(result.side, sign > 0 ? "up" : "down");
      assert.equal(timeframeSummary(rows, 2).side, "wait");
    }
  }
});

test("only simultaneous closes must match, including a nonselected pair", () => {
  const first = read(5, 1);
  assert.equal(first.close, 100);
  assert.equal(first.minutes, 5);
  const mismatch = timeframeSummary([first, read(15, 1), read(60, 1, 1, 100.001)], 0);
  assert.equal(mismatch.side, "wait");
  assert.match(mismatch.title, /clos|price/i);
  const later = read(5, 1, 1, 102, now + 5 * minute);
  assert.equal(timeframeSummary([later, read(15, 1), read(60, 1, 1, 101)], 0).side, "wait");
  assert.equal(timeframeSummary([later, read(15, 1), read(60, 1)], 0).side, "up");
  const asOf = now + 55 * minute;
  const rows = [read(5, 1, 1, 102, asOf), read(15, 1, 1, 101, asOf), read(60, 1)];
  assert.equal(timeframeSummary(rows, 2).side, "up");
  assert.equal(timeframeSummary([...rows].reverse(), 0).side, "up");
  assert.equal(timeframeSummary([rows[0], read(15, 1), rows[2]], 0).side, "wait");
});

test("only explicit final flags or archived bars can support a signal", () => {
  const bars = history(5, now, 1);
  for (const closed of [false, null, 0, "false", "true"]) {
    bars[20].closed = closed;
    assert.equal(analyze(bars, 5, 1, now).state, "Unavailable");
  }
  const bar = { ...bars.at(-1), open: 100, low: 98, high: 101, close: 100.5 };
  assert.equal(rejectedLevel(bar, 99, 101, 2), "Low reclaimed");
  assert.equal(rejectedLevel({ ...bar, open: 90 }, 99, 101, 2), null);
  assert.equal(rejectedLevel({ ...bar, closed: "false" }, 99, 101, 2), null);
});

test("the spot proxy shares the live alignment guards without creating OI readings", () => {
  const samples = [5, 15, 60].map((minutes) => {
    const end = now + (minutes === 5 ? 55 : minutes === 15 ? 45 : 0) * minute;
    const spot = (sign, volume) => {
      const bars = history(minutes, end, sign);
      bars.at(-1).volume = volume;
      return spotConditions(bars, minutes, end);
    };
    return [
      spot(1, 150), spot(-1, 150), spot(0, 150), spot(1, 200), spot(-1, 200),
      spot(-1, 100), spot(1, 100), null,
    ];
  });
  const aligned = samples.map((rows) => rows[0]);
  const proxy = spotTimeframeSummary(aligned, 0);
  assert.equal(proxy.side, "up");
  assert.equal(proxy.covered, 3);
  assert.match(proxy.title, /spot/i);
  assert.match(proxy.detail, /three spot checks/i);
  assert.equal(timeframeSummary(aligned.map((row) => confirmInterest(row, null)), 0).side, "wait");
  assert.ok(aligned.every((row) => row.checks.every((check) => check.name !== "Open interest")));
  for (const a of samples[0]) {
    for (const b of samples[1]) {
      for (const c of samples[2]) {
        const rows = [a, b, c];
        const live = rows.map((row) => row && confirmInterest(row, 1));
        for (const index of [0, 1, 2]) {
          const spotResult = spotTimeframeSummary(rows, index);
          const result = timeframeSummary(live, index);
          assert.equal(spotResult.side, result.side);
          assert.equal(spotResult.covered, result.covered);
          if (result.side === "wait") assert.equal(spotResult.title, result.title);
        }
      }
    }
  }
});
