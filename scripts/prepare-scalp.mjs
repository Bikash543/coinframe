// Offline only. Download free monthly files, never a historical API or account keys.
// Only anonymized, compact trade outcomes are used by the app. The raw files stay in .qa.
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fetchMonth } from "../src/features/binanceArchive.ts";
import { readCandles } from "../src/features/archiveCandles.ts";
import bundled from "../src/lib/archives.json" with { type: "json" };
import assets from "../src/lib/assets.json" with { type: "json" };

export const cache = ".qa/scalp-history";
export const months = ["2026-09", "2026-10", "2026-11"];
export const symbols = [
  ...Object.keys(bundled),
  ..."ZEC WBTC WBETH HBAR TAO JST QNT XAUT PAXG ALGO ENA ICP ETC HYPE ASTER ARB WLD OKB VVV KAS MNT INJ CAKE RENDER ONDO MORPHO DASH VET".split(
    " ",
  ),
];
export function from(symbol) {
  return symbol === "HYPE" ? "2026-10" : months[0];
}
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const source = (symbol) => assets.find((x) => x.symbol === symbol).venue;
export const key = (symbol, month) =>
  cache + "/" + source(symbol) + "-" + symbol + "-" + month + ".json.gz";

async function gateMonth(symbol, month) {
  const period = month.replace("-", "");
  const url =
    "https://download.gatedata.org/spot/deals/" + period + "/" + symbol + "_USDT-" + period + ".csv.gz";
  const response = await fetch(url, { signal: AbortSignal.timeout(75000), redirect: "error" });
  if (!response.ok || !response.body) throw Error("Archive returned " + response.status);
  const parts = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.byteLength;
    if (bytes > 48 * 1024 * 1024) throw Error("Oversized file");
    parts.push(part);
  }
  const text = gunzipSync(Buffer.concat(parts), { maxOutputLength: 224 * 1024 * 1024 }).toString("utf8");
  const start = Date.parse(month + "-01T00:00:00Z") / 1000;
  const end = new Date(start * 1000);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const bars = new Map();
  let offset = 0;
  while (offset < text.length) {
    const nl = text.indexOf("\n", offset);
    const row = text.slice(offset, nl === -1 ? text.length : nl).trim();
    offset = nl === -1 ? text.length : nl + 1;
    if (!row) continue;
    const [stamp, id, price, qty, side, ...rest] = row.split(",").map(Number);
    if (
      !(
        stamp >= start &&
        stamp < end.getTime() / 1000 &&
        price > 0 &&
        qty > 0 &&
        Number.isFinite(qty + price) &&
        Number.isSafeInteger(id) &&
        (side === 1 || side === 2) &&
        !rest.length
      )
    )
      throw Error("Invalid trade at byte " + offset);
    const time = Math.floor(stamp / 300) * 300;
    let bar = bars.get(time);
    if (!bar) {
      bar = {
        time,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: 0,
        first: stamp,
        last: stamp,
        firstId: id,
        lastId: id,
      };
      bars.set(time, bar);
    }
    if (stamp < bar.first || (stamp === bar.first && id < bar.firstId)) {
      bar.open = price;
      bar.first = stamp;
      bar.firstId = id;
    }
    if (stamp > bar.last || (stamp === bar.last && id > bar.lastId)) {
      bar.close = price;
      bar.last = stamp;
      bar.lastId = id;
    }
    bar.high = Math.max(bar.high, price);
    bar.low = Math.min(bar.low, price);
    bar.volume += qty;
  }
  // Empty intervals are gaps, never fabricated flat candles.
  const rows = [...bars.values()]
    .sort((a, b) => a.time - b.time)
    .map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume }));
  if (
    rows.length < 500 ||
    rows[0].time > start + 86400 ||
    rows.at(-1).time < end.getTime() / 1000 - 86400
  )
    throw Error("Short Gate archive");
  return rows;
}

async function localBars(symbol) {
  const raw = await readFile("history/" + symbol + "USDT-5m.csv.gz");
  if (digest(raw) !== bundled[symbol].sha256) throw Error("Bundled hash mismatch for " + symbol);
  return readCandles(gunzipSync(raw).toString("utf8"));
}

async function prepare(symbol) {
  const local = bundled[symbol] ? await localBars(symbol) : null;
  for (const month of months) {
    if (month < from(symbol)) continue;
    const path = key(symbol, month);
    if (
      !process.argv.includes("--refresh") &&
      (await readFile(path).then(
        () => true,
        () => false,
      ))
    )
      continue;
    let rows;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (local)
          rows = local.filter((b) => new Date(b.time * 1000).toISOString().slice(0, 7) === month);
        else if (source(symbol) === "Gate") rows = await gateMonth(symbol, month);
        else rows = await fetchMonth(symbol, month, 30000);
        if (!rows.length) throw Error("Empty data");
        await writeFile(path, gzipSync(JSON.stringify(rows)));
        console.log(symbol, month, rows.length);
        break;
      } catch (e) {
        console.warn(symbol, month, e.message);
        if (attempt === 3) {
          process.exitCode = 1;
          break;
        }
        await delay(attempt * 1200);
      }
    }
    if (!local) await delay(200);
  }
}

if (import.meta.main) {
  await mkdir(cache, { recursive: true });
  const queue = [...symbols];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) await prepare(queue.shift());
    }),
  );
}
