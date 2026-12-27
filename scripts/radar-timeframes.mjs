// Offline only. Generate a compact report for Scalp replay and shareable research tables.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { SCALP_MODEL, STEP, HOLD, summarizeScalps } from "../src/lib/scalp.ts";
import { differences } from "./radar-uncertainty.mjs";
import { simulateAll, intervals, title } from "./radar-timeframe-core.mjs";
import { readCandles } from "../src/features/archiveCandles.ts";
import { key, digest, months, from } from "./prepare-scalp.mjs";
import universe from "./radar-universe.json" with { type: "json" };
import archives from "../src/lib/archives.json" with { type: "json" };
import manifest from "../src/lib/scalpEvidence.json" with { type: "json" };
import extra from "./forward-hashes.json" with { type: "json" };

const file = async (path) => gunzipSync(await readFile(path), { maxOutputLength: 24 * 1024 * 1024 });
const date = (day) => Date.parse(day + "T00:00:00Z") / 1000;
const round = (n) => Number(n.toFixed(6));
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const symbols = universe.assets.filter((a) => !a.excluded).map((a) => a.symbol);
assert.equal(universe.assets.length, 50);
assert.equal(new Set(symbols).size, symbols.length);
assert.equal(SCALP_MODEL, manifest.model);
const sets = [
  { id: "recent", start: "2026-09-01", until: "2026-12-01", symbols },
  { id: "year", start: "2025-12-01", until: "2026-12-01", symbols: symbols.filter((s) => archives[s]) },
  {
    id: "check",
    start: "2026-12-01",
    until: "2026-12-25",
    symbols: symbols.filter((s) => archives[s] && extra[s]),
  },
];
const variants = [
  { key: "table", ratio: 2, exit: "levels" },
  { key: "three", ratio: 3, exit: "levels" },
  { key: "window", ratio: 2, exit: "window" },
  { key: "windowThree", ratio: 3, exit: "window" },
];
const records = [],
  monthly = [],
  overall = [[], [], []],
  markets = [[], [], []],
  groups = [[], [], []];
const summary = (trades) => {
  const { count, hits, stops, positive, mean, interval, unresolved } = summarizeScalps(trades);
  return {
    count,
    hits,
    stops,
    unresolved,
    timeout: count - hits - stops,
    positive,
    mean: mean === null ? null : round(mean),
    hitPct: count ? round((100 * hits) / count) : null,
    winPct: count ? round((100 * positive) / count) : null,
    interval: interval?.map(round) ?? null,
  };
};
const breakdown = (label, sample) => {
  const list = sample.filter((t) => t[7] !== "Unresolved");
  const result = summary(sample);
  const concentration = new Map(),
    entries = new Map();
  for (const t of list) {
    concentration.set(t[14], (concentration.get(t[14]) ?? 0) + 1);
    entries.set(t[0], (entries.get(t[0]) ?? 0) + 1);
  }
  const top = [...concentration].sort((a, b) => b[1] - a[1])[0];
  // Break ties by earliest time. Never choose the date using profitability.
  const peak = [...entries].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  let cluster = null;
  if (peak) {
    const [time, count] = peak,
      day = iso(time);
    const rest = summary(list.filter((t) => iso(t[0]) !== day));
    cluster = {
      time,
      count,
      hits: list.filter((t) => t[0] === time && t[7] === "Target").length,
      day,
      withoutDay: { count: rest.count, hits: rest.hits, hitPct: rest.hitPct, mean: rest.mean },
    };
  }
  const bars = list.map((t) => t[9]).sort((a, b) => a - b);
  const medianMinutes = bars.length
    ? (5 * (bars[Math.floor((bars.length - 1) / 2)] + bars[Math.floor(bars.length / 2)])) / 2
    : null;
  return {
    label,
    medianMinutes,
    markets: concentration.size,
    ...result,
    largest: top?.[0] ?? null,
    largestCount: top?.[1] ?? 0,
    distinctTimes: entries.size,
    cluster,
  };
};

function flat(r) {
  return [
    r.count + r.unresolved,
    r.unresolved,
    r.count,
    r.hits,
    r.stops,
    r.timeout,
    r.positive,
    r.hitPct,
    r.winPct,
    r.mean,
    ...(r.interval ?? [null, null]),
  ];
}

for (const set of sets) {
  const start = date(set.start),
    end = date(set.until);
  const trades = Object.fromEntries(variants.map((v) => [v.key, intervals.map(() => [])]));
  for (const symbol of set.symbols) {
    let bars = [];
    if (set.id === "recent") {
      for (const month of months) {
        if (month < from(symbol)) continue;
        const buf = await file(key(symbol, month));
        assert.equal(digest(buf), manifest.report[symbol].inputs[month]);
        bars.push(...JSON.parse(buf.toString()));
      }
    } else {
      const raw = await readFile("history/" + symbol + "USDT-5m.csv.gz");
      assert.equal(digest(raw), archives[symbol].sha256);
      bars = readCandles(gunzipSync(raw).toString());
      if (set.id === "check") {
        const following = readCandles((await file(".qa/december/" + symbol + ".gz")).toString());
        assert.equal(digest(JSON.stringify(following)), extra[symbol]);
        assert.equal(following[0].time, start);
        // Earlier bars are warm-up only. Never include a pre-December trade.
        bars = bars.slice(-54 * 288).concat(following);
      }
      assert.equal(bars.at(-1).time + STEP, end);
      assert(bars[0].time <= start);
    }
    for (const [i, m] of intervals.entries()) {
      const samples = simulateAll(bars, m, start, end);
      for (const v of variants) {
        const sample = samples.find((x) => x.ratio === v.ratio);
        const current = sample[v.exit];
        if (m === 5 && set.id === "recent" && v.exit === "levels") {
          const shipped = await file(
            "history/scalp/" + symbol + (v.ratio === 3 ? "-3r" : "") + ".json.gz",
          );
          assert.equal(
            digest(JSON.stringify(current)),
            digest(shipped),
            symbol + " diverged from radar archive",
          );
        }
        const rowHeader = [
          set.id,
          v.ratio,
          v.exit,
          symbol,
          manifest.report[symbol].source,
          iso(Math.max(bars[0].time, start)),
          iso(end - 1),
          title(m),
        ];
        markets[0].push([...rowHeader, ...flat(summary(current))]);
        markets[1].push([...rowHeader, ...flat(summary(current.filter((t) => t[12] === 1)))]);
        markets[2].push([...rowHeader, ...flat(summary(current.filter((t) => t[13] === 1)))]);
        for (const trial of current) trades[v.key][i].push([...trial, symbol]);
      }
    }
  }
  const record = { ...set, through: iso(end - 1) };
  for (const v of variants) {
    const head = [set.id, v.ratio, v.exit];
    record[v.key] = intervals.map((m, i) => {
      const list = trades[v.key][i];
      const [all, focused, selective] = [
        list,
        list.filter((t) => t[12] === 1),
        list.filter((t) => t[13] === 1),
      ].map((sample, k) => {
        for (const key of ["Long", "Short", "Breakout", "Pullback"]) {
          const sub = sample.filter((t) => t[1] === key || t[2] === key);
          groups[k].push([...head, title(m), key, ...flat(summary(sub))]);
        }
        if (m === 5) {
          const byMonth = Object.groupBy(sample, (t) => iso(t[0]).slice(0, 7));
          for (const day of Object.keys(byMonth).sort()) {
            const rows = byMonth[day];
            monthly.push([
              ...head,
              day,
              ["all", "focused", "selective"][k],
              ...flat(summary(rows)),
              new Set(rows.map((t) => t[0])).size,
            ]);
          }
        }
        const r = { minutes: m, ...breakdown(title(m), sample) };
        overall[k].push([
          ...head,
          set.start,
          record.through,
          set.symbols.length,
          r.label,
          v.exit === "levels" ? "" : (r.minutes * HOLD) / 60,
          r.markets,
          ...flat(r),
          r.largest,
          r.largestCount,
          r.distinctTimes,
          r.cluster ? new Date(r.cluster.time * 1000).toISOString() : null,
          r.cluster?.count,
          r.cluster?.hits,
          r.cluster?.withoutDay.count,
          r.cluster?.withoutDay.hitPct,
          r.cluster?.withoutDay.mean,
          r.medianMinutes,
        ]);
        return r;
      });
      if (m === 5 && v.exit === "levels") selective.delta = differences(list, start, end);
      return { ...all, focused, selective };
    });
    console.log(...head, set.symbols.length);
    for (const r of record[v.key])
      console.log(
        r.label,
        r.markets,
        r.count,
        r.unresolved,
        r.hits,
        r.hitPct?.toFixed(2),
        r.winPct?.toFixed(2),
        r.mean?.toFixed(4),
        r.largest,
        r.largestCount,
        "focused",
        r.focused.count,
        r.focused.hits,
        r.focused.hitPct?.toFixed(2),
        r.focused.winPct?.toFixed(2),
        r.focused.mean?.toFixed(4),
      );
  }
  records.push(record);
}
const prefix = ["period", "reward_r", "exit_rule"];
const fields = [
  "setups",
  "unresolved",
  "resolved",
  "targets",
  "stops",
  "timeouts",
  "positive",
  "target_pct",
  "profitable_pct",
  "mean_net_pct_1x",
  "target_ci95_low",
  "target_ci95_high",
];
const csv = (name, lines) =>
  writeFile("reports/" + name + ".csv", lines.map((r) => r.join(",")).join("\n") + "\n");
await mkdir("reports", { recursive: true });
for (const k of [0, 1, 2]) {
  const base = ["radar-", "radar-focused-", "radar-selective-"][k];
  await csv(["radar-timeframes", "radar-focused", "radar-selective"][k], [
    [
      ...prefix,
      "start_utc",
      "through_utc",
      "universe_size",
      "timeframe",
      "holding_hours",
      "markets_triggered",
      ...fields,
      "most_frequent_symbol",
      "most_frequent_count",
      "distinct_entry_times",
      "busiest_entry_utc",
      "cluster_setups",
      "cluster_targets",
      "without_entry_day_count",
      "without_entry_day_target_pct",
      "without_entry_day_mean_net_pct",
      "median_exit_minutes",
    ],
    ...overall[k],
  ]);
  await csv(base + "markets", [
    [...prefix, "market", "exchange", "start_utc", "through_utc", "timeframe", ...fields],
    ...markets[k],
  ]);
  await csv(base + "groups", [[...prefix, "timeframe", "group", ...fields], ...groups[k]]);
}
await csv("radar-5m-months", [
  [...prefix, "entry_month", "filter", ...fields, "distinct_entry_times"],
  ...monthly,
]);
await writeFile(
  "src/features/radarTimeframes.json",
  JSON.stringify(
    { model: SCALP_MODEL, rankedAt: universe.asOf, source: universe.source, records },
    null,
    1,
  ) + "\n",
);

// Only a 5-minute aggregate belongs in the live client bundle.
const recent = records.find((r) => r.id === "recent");
function snapshot({ count, hits, unresolved, mean, medianMinutes, markets, largest, largestCount }) {
  return { count, hits, unresolved, mean, medianMinutes, markets, largest, largestCount };
}
function groupsFor(key) {
  const row = recent[key].find((r) => r.minutes === 5);
  return { all: snapshot(row), focused: snapshot(row.focused), selective: snapshot(row.selective) };
}
await writeFile(
  "src/features/radarSnapshot.json",
  JSON.stringify(
    {
      model: SCALP_MODEL,
      start: recent.start,
      through: recent.through,
      byRatio: { 2: groupsFor("table"), 3: groupsFor("three") },
    },
    null,
    2,
  ) + "\n",
);
