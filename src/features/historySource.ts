import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import bundled from "@/lib/archives.json";
import type { Candle } from "@/lib/market";
import { archives, type HistorySymbol } from "./historyCatalog";
import { candleCache, historyMonths, HistoryError } from "./historyStorage";
import { readCandles } from "./archiveCandles";
import { fetchMonth } from "./binanceArchive";

export { HistoryError };
const unpack = promisify(gunzip);
const local = candleCache(2, 2, 6 * 3600_000);
const monthly = candleCache(24, 6, 6 * 3600_000);

export async function loadArchive(symbol: string, start: number, end: number, minutes: number, prior=2500) {
  if (!/^[A-Z0-9]{1,20}$/.test(symbol) || !Object.hasOwn(archives, symbol))
    throw new HistoryError("Choose a supported history market.");
  if (Object.hasOwn(bundled, symbol)) {
    const { sha256 } = bundled[symbol as keyof typeof bundled];
    return local(sha256, async () => {
      const data = await readFile(path.join(process.cwd(), "history", symbol + "USDT-5m.csv.gz"));
      if (createHash("sha256").update(data).digest("hex") !== sha256)
        throw new HistoryError("This archive failed verification. Try a different market.");
      const csv = await unpack(data, { maxOutputLength: 32 * 1024 * 1024 });
      return readCandles(csv.toString("utf8"));
    });
  }

  // The caller has already verified the account and authorized the requested date range.
  const months = historyMonths(archives[symbol as HistorySymbol], start, end, minutes, prior);
  const rows: Candle[] = [];
  const deadline = Date.now() + 24000;
  for (let i = 0; i < months.length; i += 3) {
    const group = await Promise.all(months.slice(i, i + 3).map(async (month) => {
      const timeLeft = deadline - Date.now();
      if (timeLeft <= 0) throw new HistoryError("The download timed out. Retry or choose a shorter period.");
      try {
        return await monthly(symbol + "-" + month, () => fetchMonth(symbol, month, Math.min(timeLeft, 12000)));
      } catch (error) {
        if (error instanceof HistoryError) throw error;
        throw new HistoryError("Could not verify " + symbol + " for " + month +
          ". Retry, change the dates, or choose a bundled market.");
      }
    }));
    for (const chunk of group) rows.push(...chunk);
  }
  return rows;
}
