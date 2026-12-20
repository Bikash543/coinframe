// Run locally with node scripts/meter-replay.mjs. No orders or network requests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { gunzipSync } from "node:zlib";
import { aggregateCandles, readCandles } from "../src/features/archiveCandles.ts";

// Load the live basket definition rather than every asset in the archive manifest.
// Node needs the JSON import attribute and the Next.js alias used by the app.
const market = new URL("../src/lib/market.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/market") return next(market, context);
    if (context.parentURL === market && specifier === "./assets.json") {
      return { ...next(specifier, context), importAttributes: { type: "json" } };
    }
    return next(specifier, context);
  },
});
const { TRACKED } = await import(market);
const { coreMeter } = await import("../src/features/tradeMeter.ts");
hooks.deregister();

const fourHours = 4 * 3600;
const day = 6 * fourHours;
const manifest = JSON.parse(
  await readFile(new URL("../src/lib/archives.json", import.meta.url), "utf8"),
);
assert.equal(TRACKED.length, 20);
assert.equal(new Set(TRACKED).size, TRACKED.length);
for (const symbol of TRACKED) {
  assert.match(symbol, /^[A-Z0-9]{1,20}$/);
  assert.ok(Object.hasOwn(manifest, symbol), "Missing archive for " + symbol);
}
const start = Math.max(...TRACKED.map((s) => Date.parse(manifest[s].start) / 1000));
const end = Math.min(...TRACKED.map((s) => Date.parse(manifest[s].end) / 1000 + day));
assert.ok(end - start >= day + fourHours, "Insufficient common history");

// Only full UTC buckets survive aggregation. A gap anywhere in a bucket discards it.
async function load(symbol) {
  const compressed = await readFile(new URL("../history/" + symbol + "USDT-5m.csv.gz", import.meta.url));
  assert.equal(createHash("sha256").update(compressed).digest("hex"), manifest[symbol].sha256, symbol);
  const csv = gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8");
  const [header, ...rows] = csv.trimEnd().split(/\r?\n/);
  const bars = new Map();
  function collect(from, to) {
    const segment = readCandles([header, ...rows.slice(from, to)].join("\n"));
    for (const bar of aggregateCandles(segment, 240)) bars.set(bar.time, bar);
  }
  let previous = -Infinity;
  let from = 0;
  for (const [i, row] of rows.entries()) {
    const time = Number(row.slice(0, row.indexOf(",")));
    assert.ok(time > previous, symbol + " has duplicate or out-of-order timestamps");
    if (i && time - previous > 300) {
      collect(from, i);
      from = i;
    }
    previous = time;
  }
  collect(from, rows.length);
  return { symbol, bars };
}

const series = [];
for (const symbol of TRACKED) series.push(await load(symbol));

// At t, only use the six completed buckets in [t - 24h, t). Do not bridge gaps.
function inputsAt(t) {
  const moves = [];
  for (const { symbol, bars } of series) {
    for (let time = t - day; time < t; time += fourHours) {
      if (!bars.has(time)) return null;
    }
    const last = bars.get(t - fourHours);
    moves.push({
      symbol,
      four: (last.close / last.open - 1) * 100,
      day: (last.close / bars.get(t - day).open - 1) * 100,
    });
  }
  return moves;
}

// Only score a decision once every pair has a complete next 4h candle.
function outcomeAt(t) {
  let total = 0;
  for (const { bars } of series) {
    const bar = bars.get(t);
    if (!bar) return null;
    total += (bar.close / bar.open - 1) * 100;
  }
  return total / series.length;
}

const results = [];
for (let t = start + day; t + fourHours <= end; t += fourHours) {
  const moves = inputsAt(t);
  if (!moves) continue;
  const { side } = coreMeter(moves);
  assert.ok(["buy", "sell", "wait"].includes(side), "Unexpected meter state");
  const forward = outcomeAt(t);
  if (forward !== null) results.push({ t, side, forward });
}
assert.ok(results.length, "No complete 28-hour windows");
const utc = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const percent = (n, count) => (count ? ((n / count) * 100).toFixed(2) + "%" : "n/a");
const mean = (sum, count) => (count ? (sum / count).toFixed(4) + "%" : "n/a");

function summary(group, rows, directional) {
  const up = rows.filter((r) => r.forward > 0).length;
  const down = rows.filter((r) => r.forward < 0).length;
  const flat = rows.length - up - down;
  const signed = rows.map((r) => (r.side === "sell" ? -r.forward : r.forward));
  const hits = signed.filter((move) => move > 0).length;
  return {
    group,
    windows: rows.length,
    share: percent(rows.length, results.length),
    up,
    down,
    flat,
    hits: directional ? hits : "—",
    "hit rate": directional ? percent(hits, rows.length) : "—",
    "mean basket": mean(
      rows.reduce((sum, r) => sum + r.forward, 0),
      rows.length,
    ),
    "mean directional": directional
      ? mean(
          signed.reduce((a, b) => a + b, 0),
          rows.length,
        )
      : "—",
    "first UTC": rows.length ? utc(rows[0].t) : "—",
    "last UTC": rows.length ? utc(rows.at(-1).t) : "—",
  };
}

const baseline = summary("All eligible", results, false);
const possible = (end - start - day) / fourHours;
console.log(
  TRACKED.length,
  "verified spot archives. Common UTC range:",
  utc(start),
  "to",
  utc(end),
  "(exclusive).",
);
console.log(
  possible,
  "4h windows after warm-up;",
  possible - results.length,
  "excluded for missing data.",
);
console.log(
  "Equal-weight basket, next 4h open to close. Dates are decision times. Flat outcomes are not hits.",
);
console.table([
  baseline,
  summary(
    "Buy",
    results.filter((r) => r.side === "buy"),
    true,
  ),
  summary(
    "Sell",
    results.filter((r) => r.side === "sell"),
    true,
  ),
  summary(
    "Buy or sell",
    results.filter((r) => r.side !== "wait"),
    true,
  ),
  summary(
    "Wait",
    results.filter((r) => r.side === "wait"),
    false,
  ),
]);
console.log(
  "Unconditional baseline:",
  ["up", "down", "flat"].map((dir) => dir + " " + percent(baseline[dir], results.length)).join(", "),
);
console.log(
  "Only the core rule was replayed. The full 500-market confirmation is unavailable in these archives.",
);
console.log(
  "Non-overlapping outcomes share historical inputs. This does not establish future performance.",
);
