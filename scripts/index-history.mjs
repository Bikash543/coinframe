// node scripts/index-history.mjs 2026-11
// Index downloadable ZIP files without contacting the trading API. Only complete months are offered.
import { readFile, rename, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { XMLParser } from "fast-xml-parser";

const file = new URL("../src/lib/historyIndex.json", import.meta.url);
const assets = JSON.parse(await readFile(new URL("../src/lib/assets.json", import.meta.url), "utf8"));
const end = process.argv[2];
if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(end ?? "") || end >= new Date().toISOString().slice(0, 7))
  throw Error("Specify the last complete UTC month, e.g. node scripts/index-history.mjs 2026-11");
const symbols = assets.filter(({ venue, symbol }) => venue === "Binance" && /^[A-Z0-9]{1,20}$/.test(symbol))
  .map(({ symbol }) => symbol);
const parser = new XMLParser({ processEntities: false, isArray: (name) => name === "Contents" });
const index = {};
const queue = [...symbols];
async function inspect(symbol) {
  const pair = symbol + "USDT";
  const prefix = "data/spot/monthly/klines/" + pair + "/5m/";
  const url = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?prefix=" + prefix;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: "error" });
      if (!response.ok) throw Error("HTTP " + response.status);
      const root = parser.parse(await response.text()).ListBucketResult;
      if (root.Prefix !== prefix || root.IsTruncated !== false) throw Error("Invalid listing");
      const files = new Set((root.Contents ?? []).map(({ Key }) => Key));
      const cursor = new Date(end + "-01T00:00:00Z");
      // A new listing's first month is usually incomplete. Skip it, even if a ZIP exists.
      for (let back = 0; back <= 12; back++) {
        const month = cursor.toISOString().slice(0, 7);
        const key = prefix + pair + "-5m-" + month + ".zip";
        if (!files.has(key) || !files.has(key + ".CHECKSUM")) break;
        if (back) {
          index[symbol] = {
            start: new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1)).toISOString().slice(0, 10),
            end: new Date(Date.UTC(+end.slice(0, 4), +end.slice(5), 0)).toISOString().slice(0, 10),
          };
        }
        cursor.setUTCMonth(cursor.getUTCMonth() - 1);
      }
      return;
    } catch (error) {
      if (attempt === 3) throw Error("Cannot index " + pair, { cause: error });
      await wait(attempt * 1000);
    }
  }
}
await Promise.all(Array.from({ length: 5 }, async () => {
  while (queue.length) {
    const symbol = queue.shift();
    await inspect(symbol);
    await wait(125);
  }
}));
if (!index.BTC || !index.ETH) throw Error("No complete BTC and ETH history found. Check the requested month.");
const sorted = Object.fromEntries(Object.keys(index).sort().map((key) => [key, index[key]]));
const temp = new URL(file.href + "." + process.pid + ".tmp");
await writeFile(temp, JSON.stringify(sorted, null, 2) + "\n");
await rename(temp, file);
console.log(Object.keys(index).length, "markets with archive and checksum files through", end);
