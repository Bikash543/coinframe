import { publicFeedCache } from "@/lib/publicFeedCache";
import { INTERVALS, SYMBOLS, listed, spotSource, venue } from "@/lib/market";
import { candles, tickers, unavailable } from "./feed";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind") ?? "tickers";
  const symbol = params.get("symbol") ?? "BTC";
  const minutes = Number(params.get("interval") ?? 60);
  if (!SYMBOLS.includes(symbol) || !INTERVALS.has(minutes)) {
    return Response.json({ error: "Unsupported market or interval" }, { status: 400 });
  }

  const source = params.get("source");
  const subset = params.get("subset");
  if (
    (source !== null && (!spotSource(source) || !["tickers", "featured", "candles"].includes(kind))) ||
    (subset !== null && (subset !== "primary" || !source || kind !== "tickers")) ||
    (kind === "candles" && source && !listed(symbol, source))
  ) {
    return Response.json({ error: "Unsupported spot feed" }, { status: 400 });
  }
  try {
    if (kind === "tickers" || kind === "featured") {
      const rows = await tickers(source ?? undefined, subset === "primary", kind === "featured");
      if (!rows.length) return unavailable(source ?? undefined);
      if (kind === "featured") {
        const featured = rows.filter((t) => ["BTC", "ETH", "SOL", "XRP"].includes(t.symbol));
        if (!featured.length) return unavailable();
        return Response.json({ tickers: featured }, { headers: publicFeedCache(2) });
      }
      return Response.json({ tickers: rows }, { headers: publicFeedCache(2) });
    }
    if (kind === "candles") {
      const limit = params.get("limit");
      if (limit !== null && limit !== "120" && limit !== "4") {
        return Response.json({ error: "Unsupported candle limit" }, { status: 400 });
      }
      const rows = await candles(
        symbol,
        minutes,
        limit === null ? 720 : Number(limit),
        source ?? venue(symbol),
      );
      if (!rows.length) return unavailable(source ?? venue(symbol));
      const close = rows[rows.length - 1].time * 1000 + minutes * 60000;
      return Response.json(
        { candles: rows, symbol, interval: minutes, source: source ?? venue(symbol) },
        { headers: publicFeedCache(5, close) },
      );
    }
    return Response.json({ error: "Unsupported data type" }, { status: 400 });
  } catch {
    return unavailable(source ?? (kind === "candles" ? venue(symbol) : undefined));
  }
}
