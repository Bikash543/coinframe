// Shared by the offline packer and the authenticated backtest server. Only fixed-host,
// complete Binance spot archive files are accepted. No exchange API or credentials.
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import type { Candle } from "@/lib/market";

const limit = 4 * 1024 * 1024;
export function archiveName(symbol: string, month: string) {
  if (!/^[A-Z0-9]{1,20}$/.test(symbol) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month))
    throw Error("Invalid archive key");
  return symbol + "USDT-5m-" + month;
}

function unpackCsv(name: string, zip: Buffer, checksum: string) {
  const [expected, filename] = checksum.trim().split(/\s+/);
  if (filename !== name + ".zip" || expected !== createHash("sha256").update(zip).digest("hex"))
    throw Error("Checksum mismatch for " + name);

  // Read just the expected single CSV from memory. No ZIP path is written to disk.
  if (zip.byteLength < 30 || zip.byteLength > limit) throw Error("Invalid ZIP size");
  const filenameEnd = 30 + zip.readUInt16LE(26);
  const start = filenameEnd + zip.readUInt16LE(28);
  const end = start + zip.readUInt32LE(18);
  if (
    zip.readUInt32LE(0) !== 0x04034b50 ||
    (zip.readUInt16LE(6) & 9) !== 0 ||
    zip.readUInt16LE(8) !== 8 ||
    zip.toString("utf8", 30, filenameEnd) !== name + ".csv" ||
    end > zip.length
  ) throw Error("Unexpected ZIP format");
  const csv = inflateRawSync(zip.subarray(start, end), { maxOutputLength: 8 * 1024 * 1024 });
  if (csv.length !== zip.readUInt32LE(22)) throw Error("Incorrect CSV size");
  return csv.toString("utf8");
}

export function unpackMonth(name: string, zip: Buffer, checksum: string): Candle[] {
  return parseMonth(name.slice(-7), unpackCsv(name, zip, checksum));
}

export function parseMonth(month: string, csv: string): Candle[] {
  const cursor = new Date(month + "-01T00:00:00Z");
  const start = cursor.getTime() / 1000;
  cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  return parseArchive("month " + month, csv, start, cursor.getTime() / 1000);
}

export function parseDay(day: string, csv: string): Candle[] {
  const start = Date.parse(day + "T00:00:00Z") / 1000;
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(start) || new Date(start * 1000).toISOString().slice(0, 10) !== day)
    throw Error("Invalid archive date");
  return parseArchive("day " + day, csv, start, start + 86400);
}

function parseArchive(period: string, csv: string, start: number, end: number): Candle[] {
  let nextTime = start;
  const rows = csv.trim().split(/\r?\n/);
  if (nextTime + rows.length * 300 !== end) throw Error("Incomplete " + period);
  const decimal = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  return rows.map((row, i) => {
    const fields = row.split(",");
    const raw = Number(fields[0]);
    // Binance spot timestamps changed from milliseconds to microseconds in 2025.
    const time = raw / (raw >= 1e15 ? 1e6 : 1e3);
    const values = fields.slice(1, 6).map((value) => decimal.test(value) ? Number(value) : NaN);
    const [open, high, low, close, volume] = values;
    if (
      !/^\d+$/.test(fields[0]) || time !== nextTime || fields.length !== 12 ||
      !values.every(Number.isFinite) || low <= 0 || low > Math.min(open, close) ||
      high < Math.max(open, close) || volume < 0
    ) throw Error("Invalid candle at " + period + " row " + (i + 1));
    nextTime += 300;
    return { time, open, high, low, close, volume };
  });
}

async function download(url: string, max: number, signal: AbortSignal) {
  const response = await fetch(url, { signal, redirect: "error", cache: "no-store" });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw Error("Archive unavailable (" + response.status + ")");
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts, bytes);
    bytes += value.byteLength;
    if (bytes > max) {
      await reader.cancel();
      throw Error("Archive too large");
    }
    parts.push(value);
  }
}

export async function fetchMonth(symbol: string, month: string, timeout = 12000) {
  const name = archiveName(symbol, month);
  const url = "https://data.binance.vision/data/spot/monthly/klines/" + symbol + "USDT/5m/" + name + ".zip";
  const signal = AbortSignal.timeout(timeout);
  const [zip, checksum] = await Promise.all([
    download(url, limit, signal),
    download(url + ".CHECKSUM", 512, signal),
  ]);
  return unpackMonth(name, zip, checksum.toString("ascii"));
}

// Offline verification only. A daily archive must cover all 288 UTC intervals.
export async function fetchDay(symbol: string, day: string, timeout = 12000) {
  if (!/^20\d\d-\d\d-(?:0[1-9]|[12]\d|3[01])$/.test(day)) throw Error("Invalid archive date");
  const name = archiveName(symbol, day.slice(0, 7)) + day.slice(-3);
  const url = "https://data.binance.vision/data/spot/daily/klines/" + symbol + "USDT/5m/" + name + ".zip";
  const signal = AbortSignal.timeout(timeout);
  const [zip, checksum] = await Promise.all([
    download(url, limit, signal),
    download(url + ".CHECKSUM", 512, signal),
  ]);
  return parseDay(day, unpackCsv(name, zip, checksum.toString("ascii")));
}
