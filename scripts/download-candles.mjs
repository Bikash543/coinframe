// node scripts/download-candles.mjs SOLUSDT 2025-12 2026-11
// node scripts/download-candles.mjs core 2025-12 2026-11
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { fetchMonth } from "../src/features/binanceArchive.ts";

const [pair, first, last] = process.argv.slice(2);
const assets = JSON.parse(await readFile(new URL("../src/lib/assets.json", import.meta.url), "utf8"));
const symbols = pair === "core" ? [...new Set([...assets.slice(0, 20).map((a) => a.symbol), "BNB"])]
  : [pair?.toUpperCase().match(/^([A-Z0-9]{1,20})USDT$/)?.[1]];
const month = /^20\d\d-(?:0[1-9]|1[0-2])$/;
if (
  !symbols.every((s) => assets.some(({ symbol, venue }) => s === symbol && venue === "Binance")) ||
  !month.test(first) || !month.test(last) || first > last || last >= new Date().toISOString().slice(0,7)
) throw Error("Use a listed Binance USDT pair or core, plus two complete UTC months.");
const dates = [];
const cursor = new Date(first + "-01T00:00:00Z");
while (cursor.toISOString().slice(0,7) <= last) {
  dates.push(cursor.toISOString().slice(0,7));
  cursor.setUTCMonth(cursor.getUTCMonth() + 1);
}
if (dates.length > 36) throw Error("Bundle at most 36 complete months per pair.");
const folder = new URL("../history/", import.meta.url);
const manifest = new URL("../src/lib/archives.json", import.meta.url);
const ranges = JSON.parse(await readFile(manifest, "utf8"));
if (!ranges || typeof ranges !== "object" || Array.isArray(ranges)) throw Error("Invalid archive manifest");

async function replaceFile(destination, contents) {
  const temp = new URL(destination.href + "." + process.pid + ".tmp");
  try {
    await writeFile(temp, contents);
    await rename(temp, destination);
  } finally {
    await unlink(temp).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function fetchWithRetry(symbol, month) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchMonth(symbol, month, 30000);
    } catch (error) {
      if (attempt === 3) throw Error("Cannot verify " + symbol + " for " + month, { cause: error });
      await wait(1000 * attempt);
    }
  }
}

await mkdir(folder, { recursive: true });
for (const symbol of symbols) {
  const output = new URL(symbol + "USDT-5m.csv.gz", folder);
  const rows = ["time,open,high,low,close,volume"];
  for (let i = 0; i < dates.length; i += 3) {
    const group = await Promise.all(dates.slice(i, i + 3).map((month) => fetchWithRetry(symbol, month)));
    for (const bars of group) {
      for (const { time, open, high, low, close, volume } of bars)
        rows.push([time, open, high, low, close, volume].join(","));
    }
  }
  const csv = Buffer.from(rows.join("\n") + "\n");
  const packed = gzipSync(csv, { level: 6 });
  if (!gunzipSync(packed).equals(csv)) throw Error("Compressed archive failed round-trip check");
  await replaceFile(output, packed);
  ranges[symbol] = {
    start: first + "-01",
    end: new Date(cursor.getTime() - 1).toISOString().slice(0, 10),
    sha256: createHash("sha256").update(packed).digest("hex"),
  };
  await replaceFile(manifest, JSON.stringify(ranges, null, 2) + "\n");
  console.log(symbol, rows.length - 1, "candles verified,", packed.length, "bytes");
}
