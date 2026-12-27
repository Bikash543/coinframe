import test from "node:test";
import assert from "node:assert/strict";
import {
  analyze,
  chartTrend,
  rejectedLevel,
  scanResults,
  scanRow,
  spotConditions,
  timeframeSummary,
} from "../src/features/signals.ts";

const now = Date.UTC(2026, 10, 3);
function series(sign = 0, minutes = 5) {
  return Array.from({ length: 42 }, (_, i) => {
    const close = 100 + sign * i;
    return {
      time: now / 1000 - (42 - i) * minutes * 60,
      open: close,
      close,
      low: close - 1,
      high: close + 1,
      volume: i === 41 ? 150 : 100,
      closed: true,
    };
  });
}
function reclaim() {
  const bars = series();
  Object.assign(bars.at(-1), { high: 100.85, low: 98, close: 100.6 });
  return bars;
}

test("a failed break needs a one-sided sweep, strong close back inside and volume", () => {
  const bar = reclaim().at(-1);
  const event = (patch, ratio = 1.2) => rejectedLevel({ ...bar, ...patch }, 99, 101, ratio);
  assert.equal(event({}), "Low reclaimed");
  assert.equal(event({ high: 102, low: 99.2, close: 99.4 }), "High rejected");
  assert.equal(event({}, 1.199), null);
  for (const invalid of [
    { closed: false },
    { close: 101 },
    { close: 99 },
    { low: 99 },
    { high: 102 },
    { open: 100.61 },
    { open: 99, close: 99.5 },
    { high: NaN },
  ])
    assert.equal(event(invalid), null);
});

test("chart and scanner share the closed bar and the previous volatility baseline", () => {
  const bars = reclaim();
  const spot = spotConditions(bars, 5, now);
  assert.equal(spot.atr, 2);
  assert.ok(spot.distance > 0 && spot.distance < 1);
  assert.equal(spot.rangeEvent, "Low reclaimed");
  assert.equal(chartTrend(bars, 5, now).rangeEvent, spot.rangeEvent);
  const rows = scanRow("BTC", spot, null, now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].side, "Bullish");
  assert.equal(rows[0].strong, false);
  assert.equal(scanResults(rows, "Momentum", "OI change").length, 0);
  assert.equal(scanRow("BTC", spot, 2, now + 300000), null);
  assert.equal(chartTrend(bars, 5, now + 300000), null);
  bars.at(-1).closed = false;
  assert.equal(chartTrend(bars, 5, now), null);
});

test("alignment needs three feeds and a second match without an opposing trend", () => {
  const read = (sign, minutes, oi = 1) => {
    const bars = series(sign, minutes);
    // At a shared boundary the same market must have a single close.
    for (const bar of bars) {
      for (const key of ["open", "high", "low", "close"]) bar[key] -= sign * 41;
    }
    return analyze(bars, minutes, oi, now);
  };
  const up = read(1, 5),
    up15 = read(1, 15),
    down = read(-1, 60);
  assert.equal(timeframeSummary([up, up15, null], 0).side, "wait");
  assert.equal(timeframeSummary([up, up15, null], 0).covered, 2);
  assert.equal(timeframeSummary([up, up15, null], 2).side, "wait");
  assert.equal(timeframeSummary([up, up15, read(0, 60)], 0).side, "up");
  assert.equal(timeframeSummary([up, up15, down], 0).title, "Conflicting signals");
  assert.equal(timeframeSummary([up, up15, read(-1, 60, null)], 0).title, "Mixed trends");
  assert.equal(timeframeSummary([up, read(1, 15, 0), read(0, 60)], 0).title, "Single timeframe");
  assert.equal(timeframeSummary([read(-1, 5), null, down], 2).side, "wait");
  assert.equal(timeframeSummary([read(-1, 5), read(0, 15), down], 2).side, "down");
  const stale = analyze(series(1, 5), 5, 1, now + 300000);
  assert.equal(timeframeSummary([stale, up15, null], 1).side, "wait");
});

test("scan filters separate price events from confirmed momentum and sort missing values last", () => {
  const bars = series(1);
  Object.assign(bars.at(-1), { close: 142, high: 143 });
  const spot = spotConditions(bars, 5, now);
  assert.deepEqual(scanRow("BTC", spot, null, now), []);
  const [momentum] = scanRow("BTC", spot, 1, now);
  const [event] = scanRow("BTC", spotConditions(reclaim(), 5, now), null, now);
  const rows = [
    event,
    { ...momentum, symbol: "ETH", distance: null, strong: false },
    { ...momentum, symbol: "SOL", distance: 0.2 },
    { ...momentum, distance: 1.5 },
  ];
  const symbols = (filter, watch) =>
    scanResults(rows, filter, "EMA distance", watch).map((r) => r.symbol);
  assert.deepEqual(symbols("Momentum"), ["SOL", "BTC", "ETH"]);
  assert.deepEqual(symbols("Breakouts", new Set(["ETH", "BTC"])), ["BTC"]);
  assert.deepEqual(symbols("Failed breaks"), ["BTC"]);
  assert.deepEqual(symbols("Momentum", new Set()), []);
  assert.equal(rows[0], event);
});
