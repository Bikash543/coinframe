import { SYMBOLS } from "@/lib/market";
import { dominance, openInterest } from "@/lib/signalSources";

export async function GET(request: Request) {
  const symbol = (new URL(request.url).searchParams.get("symbol") ?? "BTC").toUpperCase();
  if (!SYMBOLS.includes(symbol)) {
    return Response.json({ error: "Unknown market symbol" }, { status: 400 });
  }
  const [marketShare, oi] = await Promise.all([dominance(), openInterest(symbol)]);
  // Either provider can be temporarily unavailable or omit an instrument.
  // Null keeps an unavailable observation distinct from a real zero change.
  return Response.json(
    { symbol, dominance: marketShare, oi },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
}
