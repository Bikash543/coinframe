// Offline reproduction for the 5m entry filter. Run the archive preparation
// commands in reports/README.md once, then use --download for missing extensions.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { netReturn, STEP, HISTORY, HOLD, SCALP_MODEL, summarizeScalps } from "../src/lib/scalp.ts";
import { readCandles } from "../src/features/archiveCandles.ts";
import { fetchMonth, fetchDay } from "../src/features/binanceArchive.ts";
import { key, digest, months, from } from "./prepare-scalp.mjs";
import { differences } from "./radar-uncertainty.mjs";
import { simulateAll } from "./radar-timeframe-core.mjs";
import extension from "./radar-validation-hashes.json" with { type: "json" };
import december from "./forward-hashes.json" with { type: "json" };
import manifest from "../src/lib/scalpEvidence.json" with { type: "json" };
import archives from "../src/lib/archives.json" with { type: "json" };
import universe from "./radar-universe.json" with { type: "json" };
import report from "../src/features/radarTimeframes.json" with { type: "json" };

const dir = ".qa/radar-validation";
const assets = universe.assets.filter((a) => !a.excluded).map((a) => a.symbol);
const core = assets.filter((s) => archives[s]);
assert.equal(core.length, 20);
assert.equal(assets.length, 36);
assert.equal(SCALP_MODEL, manifest.model);
assert.equal(SCALP_MODEL, report.model);
const utc = (day) => Date.parse(day + "T00:00:00Z") / 1000;
const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const round = (n) => Number(n.toFixed(6));
const unpack = (buffer) => gunzipSync(buffer, { maxOutputLength: 32 * 1024 * 1024 });
const read = async (path) => unpack(await readFile(path));
const periods = [
  ["older", "2023-12-01", "2024-12-01", "earlier check"],
  ["training", "2024-12-01", "2025-12-01", "development"],
  ["dev", "2025-12-01", "2026-09-01", "development"],
  ["recent", "2026-09-01", "2026-12-01", "primary check"],
  ["year", "2025-12-01", "2026-12-01", "overlaps dev and recent"],
  ["check", "2026-12-01", "2026-12-25", "later check"],
  ["extended", "2026-12-01", "2026-12-27", "includes check"],
];
async function extra(symbol, date) {
  const id = symbol + "-" + date,
    path = dir + "/" + id + ".json.gz";
  assert.ok(extension[id], "Missing input hash for " + id);
  let data;
  try {
    data = await read(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!process.argv.includes("--download")) throw Error("Run with --download for " + id);
    const fetcher = date.length === 7 ? fetchMonth : fetchDay;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        data = Buffer.from(JSON.stringify(await fetcher(symbol, date, 30000)));
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        await wait(1500 * attempt);
      }
    }
    assert.equal(digest(data), extension[id], id);
    await writeFile(path, gzipSync(data));
    await wait(200);
  }
  assert.equal(digest(data), extension[id], id);
  return JSON.parse(data);
}
async function candles(id, symbol, start, end) {
  let bars = [];
  if (id === "older" || id === "training") {
    for (let i = 0; i < 12; i++) {
      const m = new Date(Date.UTC(id === "older" ? 2023 : 2024, 11 + i, 1)).toISOString().slice(0, 7);
      bars.push(...(await extra(symbol, m)));
    }
  } else if (id === "recent") {
    for (const m of months.filter((m) => m >= from(symbol))) {
      const data = await read(key(symbol, m));
      assert.equal(digest(data), manifest.report[symbol].inputs[m]);
      bars.push(...JSON.parse(data));
    }
  } else {
    const packed = await readFile("history/" + symbol + "USDT-5m.csv.gz");
    assert.equal(digest(packed), archives[symbol].sha256);
    bars = readCandles(unpack(packed).toString()).filter((b) => b.time < end);
    if (id === "check" || id === "extended") {
      const forward = readCandles((await read(".qa/december/" + symbol + ".gz")).toString());
      assert.equal(digest(JSON.stringify(forward)), december[symbol]);
      bars = bars.slice(-(HISTORY + HOLD - 1)).concat(forward);
      if (id === "extended") {
        for (const day of ["2026-12-25", "2026-12-26"]) bars.push(...(await extra(symbol, day)));
      }
    }
  }
  assert.equal(bars.at(-1).time + STEP, end, symbol);
  assert.ok(bars[0].time <= start || (id === "recent" && symbol === "HYPE"));
  return bars;
}

function metrics(rows) {
  const data = summarizeScalps(rows);
  const bars = rows
    .filter((t) => t[7] !== "Unresolved")
    .map((t) => t[9])
    .sort((a, b) => a - b);
  const median = bars.length
    ? (bars[Math.floor(bars.length / 2)] + bars[Math.floor((bars.length - 1) / 2)]) * 2.5
    : null;
  const rates = data.count ? round((100 * data.hits) / data.count) : null;
  return { ...data, rates, median };
}

const rowsOut = [
  [
    "period",
    "role",
    "from_utc",
    "through_utc",
    "eligible_markets",
    "reward_r",
    "sample",
    "setups",
    "unresolved",
    "resolved",
    "targets",
    "stops",
    "target_pct",
    "avg_net_pct_1x",
    "median_exit_minutes",
    "active_markets",
    "active_days",
    "retained_pct",
    "largest_market",
    "largest_market_setups",
    "without_largest_resolved",
    "without_largest_target_pct",
    "without_largest_net_pct",
    "target_change_pp",
    "net_change_pp",
    "day_resamples",
    "target_change_95_low_pp",
    "target_change_95_high_pp",
    "net_change_95_low_pp",
    "net_change_95_high_pp",
    "zero_volume_entry_or_exit",
  ],
];
const checks = [
  [
    "period",
    "reward_r",
    "symbol",
    "input_bars",
    "resolved",
    "targets",
    "stops",
    "unresolved",
    "mean_net_pct_1x",
    "long_setups",
    "short_setups",
  ],
];
await mkdir(dir, { recursive: true });
await mkdir("reports", { recursive: true });
for (const [id, left, right, role] of periods) {
  const universe = id === "recent" ? assets : core;
  const start = utc(left),
    end = utc(right);
  const groups = [[], []];
  for (const sym of universe) {
    const bars = await candles(id, sym, start, end);
    const byTime = new Map(bars.map((b, i) => [b.time, i]));
    const cases = simulateAll(bars, 5, start, end);
    const [a, b] = cases.map((x) => x.levels);
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) {
      assert.ok(
        a[i][0] === b[i][0] &&
          a[i][1] === b[i][1] &&
          a[i][2] === b[i][2] &&
          a[i][3] === b[i][3] &&
          a[i][4] === b[i][4] &&
          a[i][13] === b[i][13],
        "Reward choice changed an entry or stop",
      );
    }
    for (const [j, { ratio, levels }] of cases.entries()) {
      if (id === "recent") {
        const path = "history/scalp/" + sym + (ratio === 3 ? "-3r" : "") + ".json.gz";
        assert.equal(digest(JSON.stringify(levels)), digest(await read(path)));
      }
      for (const t of levels) {
        const [time, side, , entry, stop, target] = t;
        assert.ok(t[7] !== "Timeout" && time >= start && time + t[9] * STEP <= end);
        const reward = netReturn(side, entry, target),
          risk = -netReturn(side, entry, stop);
        // Bundled quote levels are rounded to 11 significant digits.
        assert.ok(risk > 0 && Math.abs(reward / risk - ratio) < 1e-6, "Wrong reward multiple");
        const k = byTime.get(time);
        const zeroVolume =
          bars[k].volume <= 0 || (t[7] !== "Unresolved" && bars[k + t[9] - 1].volume <= 0);
        groups[j].push([...t, sym, zeroVolume]);
      }
      const selected = levels.filter((t) => t[13] === 1);
      const m = metrics(selected),
        longs = selected.filter((t) => t[1] === "Long").length;
      checks.push([
        id,
        ratio,
        sym,
        bars.length,
        m.count,
        m.hits,
        m.stops,
        m.unresolved,
        m.mean,
        longs,
        selected.length - longs,
      ]);
    }
  }
  for (const [index, all] of groups.entries()) {
    const ratio = index + 2,
      selected = all.filter((t) => t[13] === 1),
      raw = metrics(all);
    const delta = differences(all, start, end);
    const intervals = [delta.draws, ...delta.hit, ...delta.net];
    const record = report.records.find((r) => r.id === id)?.[ratio === 2 ? "table" : "three"]?.[0];
    if (record) assert.deepEqual(record.selective.delta, delta);
    for (const [filter, list] of Object.entries({
      all,
      focused: all.filter((t) => t[12] === 1),
      selective: selected,
      long: selected.filter((t) => t[1] === "Long"),
      short: selected.filter((t) => t[1] === "Short"),
      liquidPrints: selected.filter((t) => !t[15]),
    })) {
      const m = metrics(list);
      if (record && ["all", "focused", "selective"].includes(filter)) {
        const row = filter === "all" ? record : record[filter];
        assert.equal(row.count, m.count);
        assert.equal(row.hits, m.hits);
        assert.equal(row.unresolved, m.unresolved);
        assert.equal(row.medianMinutes, m.median);
        assert.equal(row.mean, m.mean === null ? null : round(m.mean));
      }
      const byMarket = Object.entries(Object.groupBy(list, (t) => t[14])).sort(
        (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
      );
      const [largest, top] = byMarket[0] ?? [null, []];
      const sub = metrics(list.filter((t) => t[14] !== largest));
      const stats =
        filter === "selective"
          ? [
              m.count ? round(m.rates - raw.rates) : null,
              m.count ? round(m.mean - raw.mean) : null,
              ...intervals,
            ]
          : Array(7).fill(null);
      rowsOut.push([
        id,
        role,
        left,
        dayOf(end - 1),
        universe.length,
        ratio,
        filter,
        list.length,
        m.unresolved,
        m.count,
        m.hits,
        m.stops,
        m.rates,
        m.mean === null ? null : round(m.mean),
        m.median,
        byMarket.length,
        new Set(list.map((t) => dayOf(t[0]))).size,
        round((100 * list.length) / all.length),
        largest,
        top.length,
        sub.count,
        sub.rates,
        sub.mean === null ? null : round(sub.mean),
        ...stats,
        list.filter((t) => t[15]).length,
      ]);
      if (filter === "selective")
        console.log(id, ratio, m.count, m.rates, round(m.mean), stats.slice(0, 5));
    }
  }
}
for (const [name, rows] of [
  ["radar-validation", rowsOut],
  ["radar-validation-markets", checks],
]) {
  assert.ok(rows.every((x) => x.length === rows[0].length));
  await writeFile("reports/" + name + ".csv", rows.map((r) => r.join(",")).join("\n") + "\n");
}
