import { SYMBOLS } from "@/lib/market";
import { candles, unavailable } from "../feed";

export async function GET() {
  const sparks: Record<string, number[]> = {};
  await Promise.all(
    SYMBOLS.slice(0, 4).map(async (symbol) => {
      const data = await candles(symbol, 60, 24).catch(() => []);
      if (data.length) sparks[symbol] = data.map((candle) => candle.close);
    }),
  );
  if (!Object.keys(sparks).length) return unavailable();
  return Response.json({ sparks }, { headers: { "Cache-Control": "public, max-age=30" } });
}
