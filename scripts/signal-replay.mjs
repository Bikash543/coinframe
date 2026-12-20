// Local QA: node scripts/signal-replay.mjs [round-trip cost in basis points]
// No orders, exchange requests, account access or parameter fitting.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { aggregateCandles, readCandles } from "../src/features/archiveCandles.ts";
import { spotConditions } from "../src/features/signals.ts";

const cost = Number(process.argv[2] ?? 10);
assert.ok(Number.isFinite(cost) && cost >= 0, "Provide a nonnegative round-trip cost in bps.");
const lookback = 119; // 120 live bars minus the still-forming candle
const hold = 3;
const periods = [5, 15, 60];
const manifest = JSON.parse(
  await readFile(new URL("../src/lib/archives.json", import.meta.url), "utf8"),
);
const assets = Object.entries(manifest);
const end = Math.min(...assets.map(([, info]) => Date.parse(info.end) / 1000 + 86400));
const cutoff = new Date(end * 1000);
assert.equal(cutoff.getUTCDate(), 1, "Expected archives ending on a complete month.");
const split = cutoff.setUTCMonth(cutoff.getUTCMonth() - 3) / 1000;
const start = cutoff.setUTCMonth(cutoff.getUTCMonth() - 9) / 1000;
const mode = process.argv[3] ?? "both";
assert.ok(["earlier", "later", "both"].includes(mode));
const day = (s) => new Date(s * 1000).toISOString().slice(0, 10);

function stats() {
  return { setups: 0, trades: 0, hits: 0, netHits: 0, total: 0 };
}
const rules = ["Momentum", "Breakout", "Within 1 ATR", "Failed break"];
function groups() {
  return rules.map(() => ({ all: stats(), long: stats(), short: stats() }));
}
const totals = periods.map((minutes) => ({ minutes, earlier: groups(), later: groups() }));

// Never aggregate across a gap or use a candle from before it for warm-up.
function* segments(csv) {
  const [header, ...rows] = csv.trimEnd().split(/\r?\n/);
  let from = 0;
  let previous = -Infinity;
  for (const [i, row] of rows.entries()) {
    const time = Number(row.slice(0, row.indexOf(",")));
    assert.ok(time > previous, "Duplicate or out-of-order timestamps.");
    if (i > 0 && time - previous > 300) {
      yield readCandles([header, ...rows.slice(from, i)].join("\n"));
      from = i;
    }
    previous = time;
  }
  yield readCandles([header, ...rows.slice(from)].join("\n"));
}

function replay(source, { minutes, earlier, later }) {
  const bars = minutes === 5 ? source : aggregateCandles(source, minutes);
  const nextEntry = new Map();
  for (let entry = lookback; entry + hold <= bars.length; entry++) {
    const close = bars[entry - 1].time + minutes * 60;
    if (close < start || (mode === "later" && close < split)) continue;
    const limit = close < split ? split : end;
    if (close + hold * minutes * 60 > limit) continue;
    if (mode === "earlier" && close >= split) break;
    const history = bars.slice(entry - lookback, entry);
    const spot = spotConditions(history, minutes, close * 1000);
    if (spot.closedAt === null) continue;
    assert.equal(spot.closedAt, close * 1000);
    const impulse = spot.state === "Rising" ? 1 : spot.state === "Falling" ? -1 : 0;
    const sides = [
      impulse,
      spot.strong ? impulse : 0,
      spot.distance !== null && spot.distance <= 1 ? impulse : 0,
      spot.rangeEvent === "Low reclaimed" ? 1 : spot.rangeEvent === "High rejected" ? -1 : 0,
    ];
    const group = close < split ? earlier : later;
    for (const [index, direction] of sides.entries()) {
      if (!direction) continue;
      const rule = group[index];
      const stats = [rule.all, direction === 1 ? rule.long : rule.short];
      for (const stat of stats) stat.setups++;
      if (entry < (nextEntry.get(rule) ?? 0)) continue;
      nextEntry.set(rule, entry + hold);
      const gross = direction * (bars[entry + hold - 1].close / bars[entry].open - 1) * 10000;
      for (const stat of stats) {
        stat.trades++;
        stat.hits += Number(gross > 0);
        stat.netHits += Number(gross - cost > 1e-8);
        stat.total += gross;
      }
    }
  }
}

let gaps = 0;
for (const [symbol, info] of assets) {
  assert.match(symbol, /^[A-Z0-9]{1,20}$/);
  const compressed = await readFile(new URL("../history/" + symbol + "USDT-5m.csv.gz", import.meta.url));
  assert.equal(createHash("sha256").update(compressed).digest("hex"), info.sha256, symbol);
  const csv = gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8");
  let count = 0;
  for (const source of segments(csv)) {
    count++;
    for (const result of totals) replay(source, result);
  }
  gaps += count - 1;
}

function summarize(minutes, rule, { setups, trades, hits, netHits, total }) {
  const average = (value) => (trades ? (value / trades).toFixed(2) : "n/a");
  return {
    interval: minutes + "m",
    rule,
    setups,
    trades,
    "gross hit %": average(100 * hits),
    "net hit %": average(100 * netHits),
    "mean gross bps": average(total),
    "mean net bps": average(total - trades * cost),
  };
}
console.log(
  assets.length,
  "verified spot archives,",
  day(start),
  "through",
  day(end - 1),
  "UTC. Gaps skipped:",
  gaps,
);
console.log("Entry at next open, exit after", hold, "bars. Example round-trip cost:", cost, "bps.");
console.log("No overlapping trades within each asset, interval and rule. Each trade has equal weight.");
for (const phase of ["earlier", "later"]) {
  if (mode !== "both" && mode !== phase) continue;
  console.log(
    phase,
    phase === "earlier" ? day(start) : day(split),
    "through",
    phase === "earlier" ? day(split - 1) : day(end - 1),
  );
  for (const interval of totals) {
    for (const [i, group] of interval[phase].entries()) {
      const summary = summarize(interval.minutes, rules[i], group.all);
      console.log(
        summary.interval,
        summary.rule,
        summary.trades,
        summary["gross hit %"] + "% direction",
        summary["net hit %"] + "% after costs",
        summary["mean net bps"] + " bps mean",
        "long/short",
        group.long.trades,
        group.short.trades,
      );
    }
  }
}
console.log(
  "Spot proxy only. Historical open interest, execution delay, funding and borrow costs are unavailable.",
);
console.log(
  "These correlated observations cannot establish future performance or live signal accuracy.",
);

// Explicit regeneration only. This file is imported by the Signal evidence table.
if (process.argv.includes("--write")) {
  assert.equal(mode, "both");
  assert.equal(cost, 10);
  const report = {
    markets: assets.length,
    hold,
    cost,
    start: day(start),
    split: day(split),
    end: day(end - 1),
    gaps,
    rows: totals.map(({ minutes, earlier, later }) => {
      const results = (groups) =>
        groups.map(({ all }, i) => ({
          rule: rules[i],
          count: all.trades,
          hits: all.hits,
          netHits: all.netHits,
          meanBps: all.trades ? Number((all.total / all.trades - cost).toFixed(2)) : null,
        }));
      return { minutes, earlier: results(earlier), later: results(later) };
    }),
  };
  await writeFile(
    new URL("../src/features/signalReplay.json", import.meta.url),
    JSON.stringify(report, null, 2) + "\n",
  );
}
