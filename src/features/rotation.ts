import type { Ticker } from "@/lib/market";

export type RotationRow = Ticker & { rank: number; spread: number };
export type RotationGroup = {
  id: "all" | "top" | "middle" | "rest" | "watch";
  label: string;
  rows: RotationRow[];
  ahead: number;
  behind: number;
  tied: number;
  median: number | null;
  spread: number | null;
  turnover: number;
};
export type RotationSummary = { btc: Ticker; groups: RotationGroup[] };

function group(
  id: RotationGroup["id"],
  label: string,
  rows: RotationRow[],
  benchmark: number,
): RotationGroup {
  let ahead = 0;
  let behind = 0;
  let turnover = 0;
  for (const row of rows) {
    if (row.spread > 0) ahead++;
    if (row.spread < 0) behind++;
    turnover += row.volume;
  }

  const changes = rows.map((row) => row.change).sort((a, b) => a - b);
  const mid = Math.floor(changes.length / 2);
  let median = null;
  if (changes.length) {
    median = changes.length % 2 ? changes[mid] : changes[mid - 1] / 2 + changes[mid] / 2;
  }
  if (median !== null && changes.length % 2 === 0) {
    const tolerance = Number.EPSILON * Math.max(Math.abs(benchmark), Math.abs(changes[mid-1]), Math.abs(changes[mid]));
    if (Math.abs(median - benchmark) <= tolerance) median = benchmark;
  }
  return {
    id,
    label,
    rows,
    ahead,
    behind,
    tied: rows.length - ahead - behind,
    median,
    // Subtracting the same BTC move preserves the order of all peer changes.
    spread: median === null ? null : median - benchmark,
    turnover,
  };
}

// The caller supplies one fresh 24h quote per symbol. Rank the eligible
// peers once so that watchlist rows retain their market-wide volume ranks.
export function rotationSummary(quotes: Ticker[], stars: string[]): RotationSummary | null {
  const eligible = quotes.filter(
    ({ volume, change }) =>
      Number.isFinite(volume) && volume > 0 && Number.isFinite(change) && change > -100,
  );
  const btc = eligible.find((quote) => quote.symbol === "BTC");
  if (!btc) return null;

  const rows = eligible
    .filter((quote) => quote.symbol !== "BTC")
    .sort((a, b) => b.volume - a.volume || a.symbol.localeCompare(b.symbol, "en"))
    .map((quote, index) => ({ ...quote, rank: index + 1, spread: quote.change - btc.change }));
  const watched = new Set(stars);
  const watchlist = rows.filter((row) => watched.has(row.symbol));
  return {
    btc,
    groups: [
      group("all", "All peers", rows, btc.change),
      group("top", "1–20", rows.slice(0, 20), btc.change),
      group("middle", "21–100", rows.slice(20, 100), btc.change),
      group("rest", "101+", rows.slice(100), btc.change),
      group("watch", "Watchlist", watchlist, btc.change),
    ],
  };
}

export function spreadText(n: number | null) {
  if (n === null || !Number.isFinite(n)) return "—";
  if (!n) return "0.00 pp";
  return (n > 0 ? "+" : "−") + (Math.abs(n) < 0.005 ? "<0.01" : Math.abs(n).toFixed(2)) + " pp";
}
