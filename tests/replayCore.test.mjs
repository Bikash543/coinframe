import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addTrade,
  group,
  intervals,
  readings,
  replaySegment,
  roundTrips,
  rules,
} from "../scripts/replay-core.mjs";
import breakdown from "../src/features/signalBreakdown.json" with { type: "json" };
import report from "../src/features/signalReplay.json" with { type: "json" };
import { evidenceCaution, signalEvidence, signalStats } from "../src/features/signalStatistics.ts";
import manifest from "../src/lib/archives.json" with { type: "json" };

const at = (i) => Date.UTC(2026, 0, 1) / 1000 + i * 300;
const hourClose = 119 * 12;

function bar(i, open, direction, volume) {
  return {
    time: at(i),
    open,
    close: open + direction * 0.5,
    high: open + 1.25,
    low: open - 1.25,
    volume,
  };
}

// A volume increase in the last hour triggers all three timeframes at the same UTC close.
function trend(direction) {
  return Array.from({ length: hourClose + 48 }, (_, i) =>
    bar(i, 10_000 + i * direction, direction, i < hourClose - 12 ? 100 : i < hourClose ? 160 : 180),
  );
}

function trades(bars, start, split, end) {
  const rows = [];
  replaySegment(bars, { start: at(start), split: at(split), end: at(end) }, (row) => rows.push(row));
  return rows;
}

test("both sides skip the open bar and hold exactly three full bars on each timeframe", () => {
  for (const direction of [1, -1]) {
    const bars = trend(direction);
    const rows = trades(bars, hourClose, hourClose + 48, hourClose + 96);
    const first = rows.filter((row) => row.close === at(hourClose) && rules[row.index] === "Momentum");
    assert.deepEqual(
      first.map((row) => row.minutes),
      [5, 15, 60],
    );
    for (const { minutes, side, gross } of first) {
      const size = minutes / 5;
      // Read original five-minute bars independently of the replay's aggregation and scoring.
      const entry = bars[hourClose + size].open;
      const exit = bars[hourClose + 4 * size - 1].close;
      assert.equal(side, direction === 1 ? "long" : "short");
      assert.ok(Math.abs(gross - (direction * 10_000 * (exit - entry)) / entry) < 1e-8);
    }
  }
});

test("alignment uses only completed UTC buckets even when the next quarter-hour reverses", () => {
  const bars = trend(1).map((row, i) => (i <= hourClose ? row : bar(i, 8000 - i, -1, 180)));
  const recent = (source) =>
    Array.from(readings(source))
      .filter(({ close }) => close >= at(hourClose - 1) && close <= at(hourClose + 1))
      .map(({ close, minutes, decisions }) => [close, minutes, decisions]);
  const full = recent(bars);
  assert.deepEqual(full, recent(bars.slice(0, hourClose + 1)));
  const aligned = rules.indexOf("Timeframe alignment");
  assert.deepEqual(
    full.map(([close, minutes, decisions]) => [close, minutes, decisions[aligned]]),
    [
      [at(hourClose - 1), 5, 0],
      [at(hourClose), 5, 1],
      [at(hourClose), 15, 1],
      [at(hourClose), 60, 1],
      [at(hourClose + 1), 5, 1],
    ],
  );
});

test("repeated signals and reversals share one holding window per rule and never straddle cutoffs", () => {
  const bars = Array.from({ length: 145 }, (_, i) =>
    bar(i, i < 120 ? 10_000 + i : 10_120 - i, i < 120 ? 1 : -1, i < 118 ? 100 : 150 + 12 * (i - 118)),
  );
  const raw = Array.from(readings(bars), ({ decisions }) => decisions[rules.indexOf("Momentum")]);
  assert.deepEqual(raw.slice(0, 5), [1, 1, -1, -1, -1]);
  const rows = trades(bars, 120, 127, 134);
  for (const name of ["Momentum", "Guarded momentum"]) {
    const signals = rows.filter(({ index }) => rules[index] === name);
    assert.deepEqual(
      signals.map(({ close, side, period }) => [close, side, period]),
      [
        [at(120), "long", "earlier"],
        [at(123), "short", "earlier"],
        [at(127), "short", "later"],
        [at(130), "short", "later"],
      ],
    );
    assert.ok(signals[0].gross < 0);
  }
  assert.deepEqual(trades(bars.slice(0, 123), 120, 127, 134), []);
  assert.deepEqual(trades(bars.slice(120), 120, 127, 134), []);
});

test("every market and side reconciles to the published counts, hits and rounded net means", () => {
  const { costs, detail } = breakdown;
  const symbols = Object.keys(manifest).sort();
  assert.deepEqual(costs, roundTrips);
  assert.equal(report.markets, symbols.length);
  assert.equal(report.delay, 1);
  assert.equal(report.hold, 3);
  assert.equal(detail.length, symbols.length * intervals.length * rules.length * 2);
  assert.deepEqual(
    report.rows.map((row) => row.minutes),
    intervals,
  );
  for (const row of report.rows) {
    for (const period of ["earlier", "later"]) {
      assert.deepEqual(
        row[period].map(({ rule }) => rule),
        rules,
      );
      for (const item of row[period]) {
        const rows = detail.filter(
          (r) => r.minutes === row.minutes && r.period === period && r.rule === item.rule,
        );
        assert.deepEqual(rows.map((r) => r.symbol).sort(), symbols);
        const stats = signalStats(rows, "both", costs, report.cost);
        assert.equal(stats.count, item.count);
        assert.equal(stats.hits, item.hits);
        assert.equal(stats.wins, item.netHits);
        assert.equal(Number(stats.netBps.toFixed(2)), item.meanBps);
      }
    }
  }
});

test("each market's win counts can only fall as the measured round-trip cost increases", () => {
  const { costs, detail } = breakdown;
  assert.deepEqual(costs, [0, 5, 10, 20]);
  for (const row of detail) {
    for (const { count, wins } of [row.long, row.short]) {
      assert.equal(wins.length, costs.length);
      for (const [i, n] of wins.entries()) {
        assert.ok(Number.isSafeInteger(n) && n >= 0 && n <= (wins[i - 1] ?? count));
      }
    }
  }
});

test("cost choices exclude break-even trades and pool by trade across unequal market samples", () => {
  const a = group();
  const b = group();
  for (const gross of [-4, 0, 5, 10 + 1e-10, 20]) addTrade(a, { index: 0, side: "long", gross });
  addTrade(b, { index: 0, side: "short", gross: 25 });
  const rows = [
    { ...a[0], symbol: "A", period: "earlier" },
    { ...b[0], symbol: "B", period: "earlier" },
    { ...b[0], symbol: "A", period: "later" },
  ];
  for (const [cost, expectedWins] of [
    [0, 4],
    [5, 3],
    [10, 2],
    [20, 1],
  ]) {
    const { earlier, later } = signalEvidence(rows, "both", roundTrips, cost);
    assert.equal(earlier.markets, 2);
    assert.equal(earlier.count, 6);
    assert.equal(earlier.hits, 4);
    assert.equal(earlier.wins, expectedWins);
    assert.equal(earlier.profitable, (100 * expectedWins) / 6);
    assert.ok(Math.abs(earlier.netBps - (56 / 6 - cost)) < 1e-8);
    assert.equal(earlier.bestBps, 25 - cost);
    assert.equal(earlier.worstBps, -4 - cost);
    assert.equal(later.count, 1);
    assert.equal(later.netBps, 25 - cost);
  }
  const { earlier, later } = signalEvidence(rows, "long", roundTrips, 10);
  assert.equal(earlier.markets, 1);
  assert.equal(earlier.wins, 1);
  assert.equal(later.count, 0);
  assert.equal(later.netBps, null);
  assert.equal(later.profitable, null);
  assert.equal(signalStats(rows, "short", roundTrips, 5).markets, 2);
  assert.throws(() => signalStats(rows, "both", roundTrips, 7), /Unmeasured cost/);
});

test("missing and small samples take precedence over return signs", () => {
  assert.equal(evidenceCaution(null, 3, 0), "No comparison");
  assert.equal(evidenceCaution(1, 3, 99), "Small sample");
  assert.equal(evidenceCaution(1, 3, 100), "Positive in both");
  assert.equal(evidenceCaution(0, 3, 100), "Mixed results");
  assert.equal(evidenceCaution(-1, 0, 100), "No net gain");
});
