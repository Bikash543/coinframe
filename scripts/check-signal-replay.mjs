// Recheck the nine unchanged spot rules on Dec 1–24, after the main replay.
// Deep sweep on 1h was the only candidate selected for closer inspection.
// It must average above zero after 10 bps in both development periods AND
// here, with >=100 cases in each, before getting a "replicated" label.
// Do not use this sample to tune the rules.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import { readCandles } from "../src/features/archiveCandles.ts";
import { fetchDay } from "../src/features/binanceArchive.ts";
import { addTrade, group, intervals, replaySegment, roundTrips, rules } from "./replay-core.mjs";

const path = (file) => new URL("../" + file, import.meta.url);
const json = async (file) => JSON.parse(await readFile(path(file), "utf8"));
const hashes = await json("scripts/forward-hashes.json");
const manifest = await json("src/lib/archives.json");
const report = await json("src/features/signalReplay.json");
const first = "2026-12-01", last = "2026-12-24";
const start = Date.parse(first) / 1000;
const end = Date.parse(last) / 1000 + 86400;
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
assert.equal(Date.parse(report.end)/1000 + 86400, start);
assert.equal(Object.keys(hashes).length, report.markets);
assert.equal(report.cost, 10);

async function readSample(symbol) {
  const directory = path(".qa/december/");
  const file = new URL(symbol + ".gz", directory);
  let bars;
  try {
    bars = readCandles(gunzipSync(await readFile(file), {maxOutputLength: 2**21}).toString());
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    assert(process.argv.includes("--download"), "Pass --download to get missing daily archives.");
    await mkdir(directory, {recursive:true});
    bars = [];
    for (let time=start;time<end;time+=86400) {
      const day = new Date(time*1000).toISOString().slice(0,10);
      bars.push(...await fetchDay(symbol, day, 20000));
      await wait(250);
    }
    assert.equal(digest(JSON.stringify(bars)), hashes[symbol]);
    const csv = ["time,open,high,low,close,volume", ...bars.map(b=>Object.values(b).join(","))].join("\n");
    await writeFile(file, gzipSync(csv));
  }
  assert.equal(digest(JSON.stringify(bars)), hashes[symbol]);
  assert.equal(bars[0].time,start);
  assert.equal(bars.at(-1).time,end-300);
  return bars;
}
const total = Object.fromEntries(intervals.map(n=>[n,group()]));
const detail=[];
let count=0;
for (const symbol of Object.keys(hashes)) {
  assert.match(symbol,/^[A-Z0-9]{1,20}$/);
  const archive = await readFile(path("history/"+symbol+"USDT-5m.csv.gz"));
  assert.equal(digest(archive),manifest[symbol].sha256);
  const source = gunzipSync(archive, {maxOutputLength:32*1024*1024}).toString().trimEnd().split(/\r?\n/);
  const warmup = readCandles([source[0],...source.slice(-1500)].join("\n"));
  assert.equal(warmup.at(-1).time,start-300);
  const sample = await readSample(symbol);
  count+=sample.length;
  const local = Object.fromEntries(intervals.map(n=>[n,group()]));
  replaySegment(warmup.concat(sample), {start,split:start,end}, t=>{
    addTrade(total[t.minutes],t);
    addTrade(local[t.minutes],t);
  });
  for(const minutes of intervals) for (const [i, r] of local[minutes].entries()) {
    detail.push({symbol,minutes,period:"check",rule:rules[i],long:compact(r.long),short:compact(r.short)});
  }
}
function compact({count,gross,wins,best,worst}) {
  const round=(n)=>n===null?null:Number(n.toFixed(6));
  return {count,gross:round(gross),wins,best:round(best),worst:round(worst)};
}
const rows = intervals.map(minutes=>({
  minutes, results: total[minutes].map(({all},i)=>({
    rule:rules[i], count:all.count, hits:all.hits, wins:all.wins,
    gross:Number(all.gross.toFixed(6)),
  }))
}));
const output = {first,last,markets:report.markets,candles:count,costs:roundTrips,rows};
console.log("Out-of-period check",count,"candles");
for (const {minutes,results} of rows) for (const r of results) {
  console.log(minutes,r.rule,r.count, r.count ? (r.hits/r.count*100).toFixed(2)+"%" : "-", r.count ? (r.gross/r.count-report.cost).toFixed(2)+" bps" : "-");
}
if (process.argv.includes("--write")) {
  await writeFile(path("src/features/signalFollowup.json"), JSON.stringify(output,null,2)+"\n");
  await writeFile(path("src/features/signalCheckData.json"),JSON.stringify(detail)+"\n");
}
