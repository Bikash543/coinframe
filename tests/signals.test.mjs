import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, spotConditions, confirmInterest } from "../src/features/signals.ts";

const boundary = Date.UTC(2026, 11, 19, 12);
const now = boundary + 1_000;

function history(direction = 1, minutes = 5, count = 21) {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + direction * i;
    return {
      time: boundary / 1000 - (count - i) * minutes * 60,
      open: close,
      low: close - 1,
      high: close + 1,
      close,
      volume: i === count - 1 ? 120 : 100,
    };
  });
}

test("up/down trends use matching completed candles across all supported timeframes", () => {
  for (const minutes of [5, 15, 60]) {
    const up = analyze(history(1, minutes), minutes, 1, now);
    assert.equal(up.state, "Long bias");
    assert.equal(up.emaFast, 116);
    assert.equal(up.emaSlow, 110);
    assert.equal(up.rsi, 100);
    assert.equal(up.volumeRatio, 1.2);
    assert.ok(Math.abs(up.priceChange - 100 / 119) < 1e-10);
    assert.equal(up.closedAt, boundary);
    const down = analyze(history(-1, minutes), minutes, 0.1, now);
    assert.equal(down.state, "Short bias");
    assert.equal(down.rsi, 0);
    assert.ok(down.priceChange < 0);
  }
});

test("an unfinished candle cannot change metrics or give an early signal", () => {
  const bars = history();
  const live = { ...bars[0], time: boundary / 1000, volume: 999_999, close: 0.01 };
  assert.deepEqual(analyze([...bars, live], 5, 1, now), analyze(bars, 5, 1, now));
  assert.equal(analyze(bars, 5, 1, boundary + 300_000).state, "Unavailable");
});

test("rising OI cannot override flat price, low volume or mixed direction", () => {
  const bars = history();
  for (const oi of [0, null, NaN, Infinity, -0.001]) {
    const r = analyze(bars, 5, oi, now);
    assert.equal(r.state, "Wait");
    assert.equal(r.volumeRatio, 1.2);
  }
  const flat = analyze(history(0), 5, 1, now);
  assert.equal(flat.state, "Wait");
  assert.equal(flat.rsi, 50);
  bars.at(-1).volume = 119;
  assert.equal(analyze(bars, 5, 1, now).state, "Wait");
  Object.assign(bars.at(-1), { volume: 200, close: 118, low: 117 });
  assert.equal(analyze(bars, 5, 1, now).state, "Wait");
});

test("invalid data, duplicate timestamps, gaps and absent volume yield no bias", () => {
  const bars = history();
  const malformed = [
    [],
    bars.slice(1),
    bars.filter((_, i) => i !== 7),
    [bars[1], ...bars.slice(1)],
    bars.map((x) => ({ ...x, volume: 0 })),
    bars.map((x) => ({ ...x, high: x.close - 1 })),
    bars.map((x) => ({ ...x, low: NaN })),
    bars.map((x) => ({ ...x, volume: -1 })),
    bars.map((x) => ({ ...x, time: x.time + 1 })),
  ];
  for (const data of malformed) {
    const result = analyze(data, 5, 1, now);
    assert.equal(result.state, "Unavailable");
    assert.equal(result.closedAt, null);
  }
  assert.equal(analyze(bars, 7, 1, now).state, "Unavailable");
  assert.equal(analyze(bars, 5, 1, NaN).state, "Unavailable");
});
test("the scan and coin view agree for both directions at all timeframes", () => {
  for (const minutes of [5, 15, 60])
    for (const direction of [-1, 0, 1]) {
      const bars = history(direction, minutes);
      const candidate = spotConditions(bars, minutes, now);
      for (const change of [null, -1, 0, 1]) {
        const outcome = confirmInterest(candidate, change);
        assert.deepEqual(outcome, analyze(bars, minutes, change, now));
        if (change === null || change <= 0 || !direction) assert.equal(outcome.state, "Wait");
        else assert.equal(outcome.state, direction === 1 ? "Long bias" : "Short bias");
      }
    }
});

test("breakouts require four core checks, a directional ADX and a close beyond the prior range", () => {
  for (const minutes of [5, 15, 60])
    for (const sign of [1, -1]) {
      const bars = history(sign, minutes, 42);
      const base = analyze(bars, minutes, 0.5, now);
      assert.equal(base.state, sign === 1 ? "Long bias" : "Short bias");
      assert.equal(base.adx, 100);
      assert.equal(base.strong, false, "touching the range edge is insufficient");
      const last = bars.at(-1);
      last.close += sign * 0.5;
      const result = analyze(bars, minutes, 0.5, now);
      assert.equal(result.rangeHigh, Math.max(...bars.slice(-21, -1).map((b) => b.high)));
      assert.equal(result.rangeLow, Math.min(...bars.slice(-21, -1).map((b) => b.low)));
      assert.equal(result.strong, true);
      assert.deepEqual(
        result.checks.map((c) => c.passed),
        [true, true, true, true, true, true],
      );
      assert.deepEqual(confirmInterest(spotConditions(bars, minutes, now), 0.5), result);
      const forming = { ...last, time: boundary / 1000, closed: false, high: 1e8, volume: 0 };
      assert.deepEqual(analyze([...bars, forming], minutes, 0.5, now), result);
      for (const change of [null, 0, -1, NaN]) {
        const failed = analyze(bars, minutes, change, now);
        assert.equal(failed.state, "Wait");
        assert.equal(failed.strong, false);
        assert.equal(failed.checks[3].passed, change === null || Number.isNaN(change) ? null : false);
      }
      last.volume = 119;
      assert.equal(analyze(bars, minutes, 0.5, now).strong, false);
      assert.match(analyze(bars, minutes, null, now).reason, /volume/i);
    }
});
test("provisional and missing data cannot count as a confirmed breakout", () => {
  const bars = history(1, 5, 27);
  bars.at(-1).close += 0.5;
  const short = analyze(bars, 5, 1, now);
  assert.equal(short.adx, null);
  assert.equal(short.checks[4].passed, null);
  assert.equal(short.strong, false);
  bars.at(-1).closed = false;
  const result = analyze(bars, 5, 1, now);
  assert.equal(result.state, "Unavailable");
  assert.equal(result.strong, false);
  assert.equal(result.checks.length, 0);
  const flat = analyze(history(0, 5, 50), 5, 3, now);
  assert.equal(flat.adx, 0);
  assert.equal(flat.strong, false);
});
test("ADX alone cannot confirm a breakout against directional movement", () => {
  const bars = history(1, 5, 50);
  // Price rises even as successive lows expand downward.
  for (const [i, bar] of bars.entries()) bar.low = 99 - 1.5 * i;
  bars.at(-1).close += 0.5;
  const result = analyze(bars, 5, 1, now);
  assert.equal(result.adx, 100);
  assert.equal(result.state, "Long bias");
  assert.equal(result.strong, false);
  assert.deepEqual(
    result.checks.map((c) => c.passed),
    [true, true, true, true, false, true],
  );
});
