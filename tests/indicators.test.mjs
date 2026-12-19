import assert from "node:assert/strict";
import { test } from "node:test";
import { createIndicatorFeed, defaultIndicators } from "../src/features/indicatorMath.ts";

const all = { ...defaultIndicators, sma: true, ema: true, bands: true, rsi: true, macd: true };
const rows = (prices) => prices.map((close, i) => ({ time: 1800000000 + i * 300, close }));
const calculate = (candles, settings = all) => createIndicatorFeed(settings)(candles).points;
const ramp = Array.from({ length: 60 }, (_, i) => i + 1);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `Expected ${a} to be near ${b}`);

test("disabled indicators add no values and moving averages wait for a full window", () => {
  const data = rows(ramp);
  assert.deepEqual(
    calculate(data, defaultIndicators),
    data.map(({ time }) => ({ time })),
  );
  const points = calculate(data);
  assert.equal(points[18].sma, undefined);
  assert.equal(points[19].sma, 10.5);
  assert.equal(points[20].sma, 11.5);
  assert.equal(points[48].ema, undefined);
  assert.equal(points[49].ema, 25.5);
  const custom = calculate(rows([2, 5, 8, 13, 6]), { ...all, smaPeriod: 3, emaPeriod: 3 });
  assert.equal(custom[2].ema, 5);
  assert.equal(custom[3].ema, 9);
  assert.equal(custom[4].ema, 7.5);
  assert.equal(custom[4].sma, 9);
});

test("Bollinger bands use two population deviations over the most recent 20 closes", () => {
  const points = calculate(rows(ramp));
  assert.equal(points[18].basis, undefined);
  assert.equal(points[19].basis, 10.5);
  near(points[19].upper, 10.5 + 2 * Math.sqrt(33.25));
  near(points[20].lower, 11.5 - 2 * Math.sqrt(33.25));
  const flat = calculate(rows(Array(20).fill(0.0000004))).at(-1);
  assert.equal(flat.upper, flat.basis);
  assert.equal(flat.lower, flat.basis);
});

test("Wilder RSI uses 14 changes, then smooths gains and losses and handles flat prices", () => {
  const mixed = rows([...Array.from({ length: 15 }, (_, i) => 100 + (i % 2)), 102]);
  const values = calculate(mixed);
  assert.equal(values[13].rsi, undefined);
  near(values[14].rsi, 50);
  near(values[15].rsi, (100 * 8.5) / 15);
  assert.equal(calculate(rows(ramp)).at(-1).rsi, 100);
  assert.equal(calculate(rows([...ramp].reverse())).at(-1).rsi, 0);
  assert.equal(calculate(rows(Array(16).fill(2))).at(-1).rsi, 50);
});

test("MACD seeds its 12 and 26 period EMAs separately and uses a 9 period signal", () => {
  const points = calculate(rows([...ramp.slice(0, 34), 45]));
  assert.equal(points[24].macd, undefined);
  near(points[25].macd, 7);
  assert.equal(points[32].signal, undefined);
  near(points[33].signal, 7);
  near(points[33].histogram, 0);
  const impulse = 10 * (2 / 13 - 2 / 27);
  near(points[34].macd, 7 + impulse);
  near(points[34].signal, 7 + impulse * 0.2);
  near(points[34].histogram, impulse * 0.8);
});

test("repeated live ticks only replace the current sample and match full recalculation", () => {
  const live = createIndicatorFeed(all);
  const history = rows(ramp);
  assert.deepEqual(live(history), { replace: true, points: calculate(history) });
  assert.deepEqual(live(history), { replace: false, points: [] });
  assert.deepEqual(live(rows(ramp)), { replace: false, points: [] });
  for (const price of [67, 49, 55]) {
    const revised = rows([...ramp.slice(0, -1), price]);
    assert.deepEqual(live(revised), { replace: false, points: calculate(revised).slice(-1) });
  }
  const appended = rows([...ramp, 64]);
  assert.deepEqual(live(appended), { replace: false, points: calculate(appended).slice(-2) });
  const added = rows([...ramp, 64, 70]);
  assert.deepEqual(live(added), { replace: false, points: calculate(added).slice(-1) });
});

test("corrections, window shifts and empty history replace obsolete indicator samples", () => {
  const live = createIndicatorFeed(all);
  const corrected = rows(ramp);
  corrected[21].close = 99;
  live(rows(ramp));
  for (const data of [corrected, corrected.slice(1), [], rows(ramp)]) {
    assert.deepEqual(live(data), { replace: true, points: calculate(data) });
  }
});
