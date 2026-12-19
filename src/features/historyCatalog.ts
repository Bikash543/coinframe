import bundled from "@/lib/archives.json";
import indexed from "@/lib/historyIndex.json";

// Bundled ranges win if the downloaded snapshot and public listing differ.
export const archives = { ...indexed, ...bundled };
export type HistorySymbol = keyof typeof archives;
export const localMarkets = Object.keys(bundled) as HistorySymbol[];
export const remoteMarkets = (Object.keys(indexed) as HistorySymbol[])
  .filter((symbol) => !Object.hasOwn(bundled, symbol))
  .sort();
export function isLocalMarket(symbol: HistorySymbol) {
  return Object.hasOwn(bundled, symbol);
}
