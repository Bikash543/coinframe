// node scripts/prepare-scalp.mjs && node scripts/build-scalp.mjs
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { source, symbols, from, key, months, digest } from "./prepare-scalp.mjs";
import { validBar, makeEvidence, replayScalps, SCALP_MODEL, RATIOS } from "../src/lib/scalp.ts";

const report = {},
  three = {};
let total = 0;
await mkdir("history/scalp", { recursive: true });
for (const symbol of symbols) {
  const inputs = {};
  const bars = [];
  for (const month of months) {
    if (month < from(symbol)) continue;
    const csv = gunzipSync(await readFile(key(symbol, month)));
    inputs[month] = digest(csv);
    const data = JSON.parse(csv.toString());
    for (const bar of data) {
      if (
        !validBar(bar) ||
        (bars.length && bars.at(-1).time >= bar.time) ||
        new Date(bar.time * 1000).toISOString().slice(0, 7) !== month
      )
        throw Error("Bad archive " + symbol);
      bars.push(bar);
    }
  }
  for (const ratio of RATIOS) {
    const trades = replayScalps(bars, ratio);
    const compressed = gzipSync(JSON.stringify(trades), { level: 9 });
    const study = makeEvidence(bars, source(symbol), trades, ratio);
    if (symbol === "BTC" && ratio === 2) {
      // The landing page is a compact player. Use the latest completed
      // setup of at most 12 bars, independent of whether it won or lost.
      const trial = trades.findLast((t) => t[7] !== "Unresolved" && t[9] <= 12);
      if (!trial) throw new Error("No BTC replay sample");
      const at = bars.findIndex((b) => b.time === trial[0]);
      const candles = bars.slice(at - 14, at + trial[9]).map((b) => [b.open, b.high, b.low, b.close]);
      await writeFile(
        "src/features/scalpSample.json",
        JSON.stringify({ trial, candles, source: study.source }) + "\n",
      );
    }
    (ratio === 2 ? report : three)[symbol] = { ...study, inputs, sha256: digest(compressed) };
    await writeFile("history/scalp/" + symbol + (ratio === 3 ? "-3r" : "") + ".json.gz", compressed);
    console.log(
      symbol,
      study.bars,
      trades.length,
      Object.values(study.sets)
        .map((s) => s.count)
        .join("/"),
    );
    if (ratio === 2) total += trades.length;
  }
}
await writeFile(
  "src/lib/scalpEvidence.json",
  JSON.stringify({ model: SCALP_MODEL, report, three }, null, 1) + "\n",
);
console.log("Backtested", total, "setups per ratio across", symbols.length, "archives.");
