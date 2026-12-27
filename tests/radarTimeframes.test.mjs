import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aggregate, simulateAll, intervals, title } from "../scripts/radar-timeframe-core.mjs";
import { differences } from "../scripts/radar-uncertainty.mjs";
import snapshot from "../src/features/radarSnapshot.json" with { type: "json" };
import { SCALP_MODEL } from "../src/lib/scalp.ts";
import report from "../src/features/radarTimeframes.json" with { type: "json" };

const t = Date.UTC(2026, 8, 1) / 1000;
function fixture(minutes) {
  const n = minutes / 5;
  const closed = Array.from({ length: 60 }, (_, i) => {
    const x = 100 + i * 0.025;
    return [x, x + 0.06, x - 0.04, x + 0.02, 42];
  });
  closed.push([101.5, 101.7, 101.48, 101.68, 100]);
  for (let i = 0; i < 8; i++) closed.push([101.68, 101.68, 101.68, 101.68, 42]);
  return closed.flatMap(([open, high, low, close, volume], j) =>
    Array.from({ length: n }, (_, i) => ({
      time: t + (j * n + i) * 300,
      open,
      high,
      low,
      close,
      volume: volume / n,
      closed: true,
    })),
  );
}

test("aggregation aligns to complete UTC windows and rejects invalid or missing bars", () => {
  for (const m of intervals) {
    const raw = fixture(m),
      n = m / 5;
    const bars = aggregate(raw, m);
    assert.equal(bars.length, 69);
    assert.equal(bars[1].time, t + m * 60);
    assert.equal(bars[60].open, 101.5);
    assert.equal(bars[60].close, 101.68);
    assert.ok(Math.abs(bars[60].volume - 100) < 1e-9);
    assert.equal(aggregate(raw.slice(1), m)[0].time, t + m * 60);
    assert(
      !aggregate(
        raw.filter((_, i) => i !== 5 * n),
        m,
      ).some((b) => b.time === t + 5 * m * 60),
    );
    assert.throws(() => aggregate([...raw.slice(0, -1), raw.at(-2)], m));
    assert.throws(() => aggregate([{ ...raw[0], closed: false }], m));
  }
  assert.throws(() => aggregate([], 97));
});
test("1h, 2h and 3h use five-minute ordering, skip gaps and separate the two exit rules", () => {
  for (const m of [60, 120, 180]) {
    const n = m / 5,
      raw = fixture(m),
      at = 61 * n;
    const run = (r = raw, end = Infinity) => simulateAll(r, m, t, end);
    const [a, b] = run();
    for (const v of [a, b]) {
      assert.equal(v.window.length, 1);
      assert.equal(v.window[0][7], "Timeout");
      assert.equal(v.window[0][9], 6 * n);
      assert.equal(v.levels[0][7], "Unresolved");
      assert.equal(v.levels[0][8], null);
      assert.equal(v.levels[0][10], null);
    }
    assert.equal(a.levels[0][4], b.levels[0][4]);
    const far = at + 6 * n + 1;
    raw[far].high = 104;
    assert.equal(run()[0].levels[0][7], "Target");
    assert.equal(run()[0].window[0][7], "Timeout");
    assert.equal(run(raw, raw[far].time)[0].levels[0][7], "Unresolved");
    assert.equal(run(raw.filter((_, i) => i !== far - 1))[0].levels[0][7], "Unresolved");
    raw[at].high = (a.levels[0][5] + b.levels[0][5]) / 2;
    raw[at + 1].low = 100;
    const [two, three] = run();
    assert.equal(two.levels[0][7], "Target");
    assert.equal(three.levels[0][7], "Stop");
    assert.equal(two.levels[0][9], 1);
    assert.equal(three.levels[0][9], 2);
    assert.deepEqual(two.levels[0].slice(0, 7), a.levels[0].slice(0, 7));
    raw[at].low = 100;
    assert.equal(run()[0].levels[0][7], "Stop");
    for (const idx of [at - n, at + 3, at + 6 * n - 1]) {
      assert.equal(run(raw.filter((_, i) => i !== idx))[0].levels.length, 0);
    }
  }
});
const csv = (name) => {
  const [header, ...rows] = readFileSync("reports/radar-" + name + ".csv", "utf8")
    .trim()
    .split(/\r?\n/);
  const fields = header.split(",");
  return rows.map((line) => {
    const values = line.split(",");
    assert.equal(values.length, fields.length);
    return Object.fromEntries(fields.map((k, i) => [k, values[i]]));
  });
};
test("shipped comparison data, per-market totals, groups and CSV exports reconcile across all three entry filters", () => {
  assert.equal(report.model, SCALP_MODEL);
  const prefix = ["", "focused-", "selective-"];
  for (const p of prefix) {
    const markets = csv(p + "markets"),
      groups = csv(p + "groups"),
      totals = csv(p ? p.slice(0, -1) : "timeframes");
    assert.equal(totals.length, report.records.length * intervals.length * 4);
    for (const rec of report.records)
      for (const [i, m] of intervals.entries()) {
        let eligible;
        for (const [key, rr, exit] of [
          ["table", 2, "levels"],
          ["three", 3, "levels"],
          ["window", 2, "window"],
          ["windowThree", 3, "window"],
        ]) {
          const item = rec[key][i],
            row = p ? item[p.slice(0, -1)] : item;
          assert.equal(row.label, title(m));
          assert.equal(row.minutes, m);
          const same = (x) =>
            x.period === rec.id &&
            x.timeframe === row.label &&
            +x.reward_r === rr &&
            x.exit_rule === exit;
          const total = totals.find(same),
            assets = markets.filter(same),
            subs = groups.filter(same);
          assert.equal(assets.length, rec.symbols.length);
          assert.equal(subs.length, 4);
          assert.equal(+total.resolved, row.count);
          assert.equal(
            total.median_exit_minutes === "" ? null : +total.median_exit_minutes,
            row.medianMinutes,
          );
          assert.equal(+total.setups, row.count + row.unresolved);
          eligible ??= +total.setups;
          assert.equal(eligible, +total.setups);
          assert.equal(row.count, row.hits + row.stops + row.timeout);
          if (exit === "levels") assert.equal(row.timeout, 0);
          else assert.equal(row.unresolved, 0);
          for (const k of [
            "setups",
            "unresolved",
            "resolved",
            "targets",
            "stops",
            "timeouts",
            "positive",
          ]) {
            assert.equal(
              assets.reduce((n, a) => n + Number(a[k]), 0),
              +total[k],
            );
            assert.equal(
              subs.reduce((n, a) => n + Number(a[k]), 0),
              2 * total[k],
            );
          }
          assert.equal(total.mean_net_pct_1x === "" ? null : +total.mean_net_pct_1x, row.mean);
          assert.equal(row.hitPct, row.count ? +((100 * row.hits) / row.count).toFixed(6) : null);
          assert.equal(row.interval === null, row.count < 30);
        }
      }
  }
});

test("UTC day resampling uses the same days in both samples and excludes unresolved trades", () => {
  const x = (day, hit, pnl, selective) => [
    t + 86400 * day,
    "Long",
    "Breakout",
    1,
    2,
    3,
    1,
    hit,
    0,
    1,
    pnl,
    "Calm",
    0,
    selective,
  ];
  const rows = [0, 1, 2].flatMap((day) => [
    x(day, "Target", 2, 1),
    x(day, "Stop", -1, 0),
    x(day, "Unresolved", null, 1),
  ]);
  assert.deepEqual(differences(rows, t, t + 86400 * 3), { draws: 5000, hit: [50, 50], net: [1.5, 1.5] });
  assert.deepEqual(differences([], t, t + 86400), { draws: 0, hit: [null, null], net: [null, null] });
});
test("the live summary reflects only the current model's 5m TP/SL replays", () => {
  assert.equal(snapshot.model, SCALP_MODEL);
  const data = report.records.find((r) => r.id === "recent");
  assert.equal(data.start, snapshot.start);
  assert.equal(data.through, snapshot.through);
  for (const rr of [2, 3]) {
    const row = data[rr === 2 ? "table" : "three"][0];
    assert.equal(row.minutes, 5);
    for (const name of ["all", "selective", "focused"]) {
      const actual = name === "all" ? row : row[name];
      for (const [key, value] of Object.entries(snapshot.byRatio[rr][name]))
        assert.equal(actual[key], value);
    }
  }
});
test("5m validation exports reconcile across dates, sides, assets, and both reward settings", () => {
  const samples = csv("validation"),
    assets = csv("validation-markets");
  const checks = samples.filter((s) => s.sample === "selective");
  assert.equal(checks.length, 14);
  for (const r of checks) {
    const byCase = (x) => x.period === r.period && x.reward_r === r.reward_r;
    const included = assets.filter(byCase);
    assert.equal(included.length, +r.eligible_markets);
    const byName = (name) => samples.find((x) => byCase(x) && x.sample === name);
    for (const k of ["resolved", "targets", "stops", "unresolved"]) {
      assert.equal(
        included.reduce((acc, v) => acc + Number(v[k]), 0),
        +r[k],
      );
      assert.equal(+byName("long")[k] + Number(byName("short")[k]), +r[k]);
    }
    assert.equal(+r.setups, +r.resolved + Number(r.unresolved));
    assert.equal(+byName("liquidPrints").setups, +r.setups - Number(r.zero_volume_entry_or_exit));
    const alt = checks.find((s) => s.period === r.period && s.reward_r !== r.reward_r);
    assert.equal(r.setups, alt.setups);
    const rec = report.records.find((s) => s.id === r.period);
    if (!rec) continue;
    const selected = rec[r.reward_r === "2" ? "table" : "three"][0].selective;
    assert.deepEqual(selected.delta.hit, [+r.target_change_95_low_pp, +r.target_change_95_high_pp]);
    assert.deepEqual(selected.delta.net, [+r.net_change_95_low_pp, +r.net_change_95_high_pp]);
    assert.equal(selected.delta.draws, +r.day_resamples);
    assert.equal(+r.targets, selected.hits);
    assert.equal(+r.resolved, selected.count);
  }
});
