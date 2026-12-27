import type { Ticker } from "@/lib/market";

// The dashboard supplies one fresh quote per market. Count the full set
// before limiting the selected side to the six rows shown in the panel.
export function overviewMovers(tickers: Ticker[], up: boolean) {
  const rising: Ticker[] = [];
  const falling: Ticker[] = [];
  for (const quote of tickers) {
    if (quote.change > 0) rising.push(quote);
    if (quote.change < 0) falling.push(quote);
  }
  const rows = (up ? rising : falling)
    .sort(
      (a, b) =>
        Math.abs(b.change) - Math.abs(a.change) ||
        b.volume - a.volume ||
        a.symbol.localeCompare(b.symbol, "en"),
    )
    .slice(0, 6);
  let empty = "";
  if (!tickers.length) empty = "No recent prices available.";
  else if (!rising.length && !falling.length) empty = "All recent prices are unchanged over 24h.";
  else if (!rows.length)
    empty = up ? "No 24h gainers in these markets." : "No 24h losers in these markets.";
  return { rows, gainers: rising.length, losers: falling.length, empty };
}
