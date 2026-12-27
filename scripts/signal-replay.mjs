// Run locally with node scripts/signal-replay.mjs 10 both [--write].
// No orders, exchange requests, account access or fitting on future returns.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { readCandles } from "../src/features/archiveCandles.ts";
import { addTrade, delay, group, hold, intervals, replaySegment, roundTrips, rules } from "./replay-core.mjs";

const cost = Number(process.argv[2] ?? 10);
assert.ok(Number.isFinite(cost) && cost >= 0, "Provide a nonnegative round-trip cost in bps.");
if (!roundTrips.includes(cost)) roundTrips.push(cost);
const manifest = JSON.parse(await readFile(new URL("../src/lib/archives.json", import.meta.url), "utf8"));
const assets = Object.entries(manifest);
const end = Math.min(...assets.map(([, info]) => Date.parse(info.end) / 1000 + 86400));
const cutoff = new Date(end * 1000);
assert.equal(cutoff.getUTCDate(), 1, "Expected archives ending on a complete month.");
const split = cutoff.setUTCMonth(cutoff.getUTCMonth() - 3) / 1000;
const start = cutoff.setUTCMonth(cutoff.getUTCMonth() - 9) / 1000;
const mode = process.argv[3] ?? "both";
assert.ok(["earlier", "later", "both"].includes(mode));
const day = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const ledger = () => Object.fromEntries(intervals.map((n) => [n, { earlier: group(), later: group() }]));
const totals = ledger();
const detail = [];

// Each segment needs to warm up on its own candles.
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

const rounded = (n) => n === null ? null : Number(n.toFixed(6));
function compact({ count, gross, worst, best, wins }) {
  return { count, gross: rounded(gross), worst: rounded(worst), best: rounded(best), wins };
}
const periods = ["earlier", "later"];
let gaps = 0;
for (const [symbol, info] of assets) {
  assert.match(symbol, /^[A-Z0-9]{1,20}$/);
  const compressed = await readFile(new URL("../history/" + symbol + "USDT-5m.csv.gz", import.meta.url));
  assert.equal(createHash("sha256").update(compressed).digest("hex"), info.sha256, symbol);
  const csv = gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8");
  const local = ledger();
  let count = 0;
  for (const source of segments(csv)) {
    count++;
    replaySegment(source, { start, split, end }, (trade) => {
      const { minutes, period } = trade;
      addTrade(totals[minutes][period], trade);
      addTrade(local[minutes][period], trade);
    });
  }
  for (const minutes of intervals) {
    for (const period of periods) {
      for (const [i, value] of local[minutes][period].entries()) {
        detail.push({ symbol, minutes, period, rule: rules[i], long: compact(value.long), short: compact(value.short) });
      }
    }
  }
  gaps += count - 1;
}

function results(groups) {
  return groups.map(({ all: item }, i) => ({
    rule: rules[i],
    count: item.count,
    hits: item.hits,
    netHits: item.wins[roundTrips.indexOf(cost)],
    meanBps: item.count ? Number((item.gross/item.count - cost).toFixed(2)) : null,
  }));
}
const rows = intervals.map((minutes) => ({
  minutes, earlier: results(totals[minutes].earlier), later: results(totals[minutes].later),
}));
console.log(assets.length, "verified spot archives,", day(start), "through", day(end - 1), "UTC. Gaps skipped:", gaps);
console.log("Skip one open bar, then hold", hold, "full bars. Round trip:", cost, "bps.");
console.log("No overlapping trades within each asset, interval and rule. Each trade has equal weight.");
for (const phase of periods) {
  if (mode !== "both" && mode !== phase) continue;
  console.log(phase, phase === "earlier" ? day(start) : day(split), "through", phase === "earlier" ? day(split - 1) : day(end - 1));
  for (const row of rows) {
    for (const stat of row[phase]) {
      const pct = (v) => stat.count ? (100 * v / stat.count).toFixed(2) + "%" : "—";
      console.log(row.minutes + "m", stat.rule, stat.count, pct(stat.hits), "direction", pct(stat.netHits), "after costs,", stat.meanBps, "bps mean");
    }
  }
}
console.log("Spot proxy only. No historical open interest, funding, borrow costs or slippage.");
console.log("Correlated historical observations cannot establish live accuracy or future performance.");
if (process.argv.includes("--write")) {
  assert.equal(mode, "both");
  assert.equal(cost, 10);
  const report = {
    markets: assets.length, hold, delay, cost, start: day(start), split: day(split), end: day(end - 1), gaps, rows,
  };
  const write = (name, data, indent) =>
    writeFile(new URL("../src/features/" + name, import.meta.url), JSON.stringify(data, null, indent) + "\n");
  await write("signalReplay.json", report, 2);
  // Keep detailed analysis offline so the live dashboard only loads its summary.
  await write("signalBreakdown.json", { costs: roundTrips, detail });
}
