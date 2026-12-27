import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  confirmInterest,
  scanResults,
  scanRow,
  spotConditions,
  timeframeSummary,
} from "../src/features/signals.ts";

const now = Date.UTC(2026, 11, 1);

// Mirror prices around 100 for bearish fixtures. The prior ATR is always 2.
function spot(sign, { minutes = 5, slope = 0, volume = 200, body = 5, sweep = null, end = now } = {}) {
  const bars = Array.from({ length: 42 }, (_, i) => {
    const close = 100 + sign * slope * (i - 40);
    return {
      time: end / 1000 - (42 - i) * minutes * 60,
      open: close,
      close,
      low: close - 1,
      high: close + 1,
      volume: 100,
    };
  });
  const open = sweep === null ? 100 : 100 - sign * 0.4;
  const close = sweep === null ? 100 + sign * body : 100;
  const wick = sweep === null ? 100 : 100 - sign * (1 + sweep);
  Object.assign(bars.at(-1), {
    open,
    close,
    volume,
    high: Math.max(100.5, wick, close),
    low: Math.min(99.5, wick, close),
  });
  return spotConditions(bars, minutes, end);
}

test("the stretch guard requires both 2 prior ATR from EMA 9 and double volume", () => {
  for (const sign of [1, -1]) {
    const exact = spot(sign);
    assert.equal(exact.atr, 2);
    assert.equal(exact.distance, 2);
    assert.equal(exact.volumeRatio, 2);
    assert.equal(exact.extended, true);
    assert.equal(exact.state, sign > 0 ? "Rising" : "Falling");
    for (const below of [spot(sign, { body: 4.99 }), spot(sign, { volume: 199.99 })]) {
      assert.equal(below.extended, false);
      assert.equal(confirmInterest(below, 1).state, sign > 0 ? "Long bias" : "Short bias");
      assert.equal(confirmInterest(below, null).state, "Wait");
    }
  }
});

test("even a strong stretched breakout is only a risk alert, regardless of open interest", () => {
  for (const sign of [1, -1]) {
    const breakout = spot(sign, { slope: 1, body: 1.5 });
    assert.equal(breakout.strong, true);
    assert.equal(breakout.extended, true);
    for (const oi of [null, -1, 0, 1]) {
      const reading = confirmInterest(breakout, oi);
      assert.equal(reading.state, "Wait");
      assert.equal(reading.strong, false);
      const rows = scanRow("BTC", breakout, oi, now);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].side, sign > 0 ? "Bearish" : "Bullish");
      assert.equal(rows[0].pullbackRisk, true);
      assert.equal(rows[0].strong, false);
    }
    assert.equal(scanRow("BTC", breakout, 1, now + 300_000), null);
  }
});

test("deep sweeps require strictly more than a quarter ATR and at least double volume", () => {
  for (const sign of [1, -1]) {
    for (const [sweep, volume, deep] of [
      [0.5, 200, false],
      [0.51, 199, false],
      [0.51, 200, true],
    ]) {
      const failed = spot(sign, { sweep, volume });
      assert.equal(failed.rangeEvent, sign > 0 ? "Low reclaimed" : "High rejected");
      assert.equal(failed.deepSweep, deep);
      assert.equal(failed.extended, false);
      const rows = scanRow("ETH", failed, null, now);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].side, sign > 0 ? "Bullish" : "Bearish");
      assert.equal(rows[0].deepSweep, deep);
      assert.equal(rows[0].strong, false);
    }
    assert.equal(spot(sign, { sweep: 0.51, volume: 119 }).rangeEvent, null);
  }
});

test("scanner filters keep pullback alerts and sweeps separate from guarded momentum", () => {
  const rows = [
    ...scanRow("BTC", spot(1), 1, now),
    ...scanRow("ETH", spot(-1, { sweep: 1 }), null, now),
    ...scanRow("SOL", spot(1, { slope: 1, body: 1.5, volume: 150 }), 2, now),
    ...scanRow("XRP", spot(-1, { body: 4 }), 1, now),
    ...scanRow("ADA", spot(1, { body: 4 }), null, now),
  ];
  const symbols = (filter) => scanResults(rows, filter, "OI change").map((row) => row.symbol);
  assert.deepEqual(symbols("Momentum"), ["SOL", "XRP"]);
  assert.deepEqual(symbols("Breakouts"), ["SOL"]);
  assert.deepEqual(symbols("Failed breaks"), ["ETH"]);
  assert.deepEqual(symbols("Pullback risk"), ["BTC"]);
});

test("a stretched timeframe or opposing range event blocks an otherwise aligned verdict", () => {
  for (const sign of [1, -1]) {
    const pair = [5, 15].map((minutes) =>
      confirmInterest(spot(sign, { minutes, body: 4, end: now + 15 * 60_000 }), 1),
    );
    const stretched = confirmInterest(spot(sign, { minutes: 60 }), null);
    const summary = timeframeSummary([...pair, stretched], 2);
    assert.equal(summary.side, "wait");
    assert.equal(summary.title, sign > 0 ? "Pullback risk" : "Rebound risk");
    assert.equal(timeframeSummary([...pair, stretched], 0).side, "wait");
    const event = (direction) => confirmInterest(spot(direction, { minutes: 60, sweep: 1 }), 0);
    const conflict = timeframeSummary([...pair, event(-sign)], 0);
    assert.equal(conflict.side, "wait");
    assert.equal(conflict.title, "Range conflict");
    assert.equal(timeframeSummary([...pair, event(sign)], 0).side, sign > 0 ? "up" : "down");
  }
});

test("an opposing rejection cannot produce both momentum and a contrary sweep", () => {
  for (const sign of [1, -1]) {
    const bars = Array.from({length:42}, (_,i) => {
      const close = 100 + sign * 0.2 * (i - 40);
      return {time:now/1000-(42-i)*300,open:close,high:close+1,low:close-1,close,volume:100};
    });
    Object.assign(bars.at(-1), {
      open:100+sign*0.6,high:sign>0?102:100.4,low:sign>0?99.6:98,volume:200,
    });
    const row=spotConditions(bars,5,now);
    assert.equal(row.rangeConflict,true);
    assert.equal(row.deepSweep,true);
    assert.equal(confirmInterest(row,1).state,"Wait");
    const matches=scanRow("BTC",row,1,now);
    assert.equal(matches.length,1);
    assert.equal(matches[0].side,sign>0?"Bearish":"Bullish");
    assert.equal(scanResults(matches,"Momentum","Relative volume").length,0);
  }
});

test("spot replay compares both directions on the same stretched trades in every period", () => {
  const replay = JSON.parse(
    readFileSync(new URL("../src/features/signalReplay.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    replay.rows.map((row) => row.minutes),
    [5, 15, 60],
  );
  assert.equal(replay.cost, 10);
  assert.equal(replay.hold, 3);
  const { start, split, end } = replay;
  for (const row of replay.rows) {
    for (const [phase, span] of [
      [row.earlier, Date.parse(split) - Date.parse(start)],
      [row.later, Date.parse(end) + 86_400_000 - Date.parse(split)],
    ]) {
      const max = replay.markets * Math.floor(span / (row.minutes * 60_000 * replay.hold));
      const byRule = Object.fromEntries(phase.map((item) => [item.rule, item]));
      assert.equal(Object.keys(byRule).length, phase.length);
      for (const { count, hits, netHits, meanBps } of phase) {
        assert.ok([count, hits, netHits].every(Number.isSafeInteger));
        assert.ok(0 < count && count <= max);
        assert.ok(0 <= netHits && netHits <= hits && hits <= count);
        assert.ok(Number.isFinite(meanBps));
      }
      const stretch = byRule["Stretched move"];
      const risk = byRule["Pullback risk"];
      assert.equal(stretch.count, risk.count);
      // Flat exits miss in both directions. Opposite gross returns cancel before rounding.
      assert.ok(stretch.hits + risk.hits <= stretch.count);
      assert.ok(Math.abs(stretch.meanBps + risk.meanBps + 2 * replay.cost) < 0.011);
      assert.ok(byRule["Deep sweep"].count <= byRule["Failed break"].count);
      for (const rule of ["Guarded momentum", "Stretched move", "Breakout", "Within 1 ATR"]) {
        assert.ok(byRule[rule].count <= byRule.Momentum.count);
      }
    }
  }
});
