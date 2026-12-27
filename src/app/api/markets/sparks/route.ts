import { SYMBOLS } from "@/lib/market";
import { publicFeedCache } from "@/lib/publicFeedCache";
import { candles, unavailable } from "../feed";

const hour = 3_600_000;

export async function GET() {
  const symbols = SYMBOLS.slice(0, 4);
  // The last candle can still be trading. Fetch one extra for a full day of closes.
  const batches = await Promise.all(symbols.map((symbol) => candles(symbol, 60, 25).catch(() => [])));
  const endTime = Math.floor(Date.now() / hour) * hour;
  const startTime = endTime - 24 * hour;
  const sparks: Record<string, number[]> = {};
  const opens: Record<string, number> = {};
  for (const [index, rows] of batches.entries()) {
    const bars = rows.filter((bar) => bar.time * 1000 >= startTime && bar.time * 1000 < endTime);
    if (
      bars.length !== 24 ||
      !bars.every((bar, i) => bar.closed && bar.time * 1000 === startTime + i * hour)
    )
      continue;
    // Existing cards read the 24 closes. The strip also needs the starting price.
    const symbol = symbols[index];
    sparks[symbol] = bars.map((bar) => bar.close);
    opens[symbol] = bars[0].open;
  }
  if (!Object.keys(sparks).length) return unavailable();
  return Response.json({ sparks, opens, endTime }, { headers: publicFeedCache(30, endTime + hour) });
}
