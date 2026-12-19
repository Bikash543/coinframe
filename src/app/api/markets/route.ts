import { publicFeedCache } from "@/lib/publicFeedCache";
import { INTERVALS, SYMBOLS, TRACKED } from "@/lib/market";
import { candles, tickers, trades, unavailable } from "./feed";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind") ?? "tickers";
  const symbol = params.get("symbol") ?? "BTC";
  const minutes = Number(params.get("interval") ?? 60);
  if (!SYMBOLS.includes(symbol) || !INTERVALS.has(minutes)) {
    return Response.json({ error: "Unsupported market or interval" }, { status: 400 });
  }

  try {
    if (kind === "tickers" || kind === "featured") {
      const rows = await tickers();
      if (!rows.length) return unavailable();
      if (kind === "featured") {
        return Response.json(
          { tickers: rows.filter((t) => ["BTC", "ETH", "SOL", "XRP"].includes(t.symbol)) },
          { headers: { "Cache-Control": "public, max-age=5, s-maxage=10" } },
        );
      }
      return Response.json({ tickers: rows }, { headers: publicFeedCache(3) });
    }
    if (kind === "candles") {
      const limit = params.get("limit");
      if (limit !== null && limit !== "120" && limit !== "4") {
        return Response.json({ error: "Unsupported candle limit" }, { status: 400 });
      }
      const rows = await candles(symbol, minutes, limit === null ? 720 : Number(limit));
      if (!rows.length) return unavailable();
      const close = rows[rows.length - 1].time * 1000 + minutes * 60000;
      return Response.json(
        { candles: rows, symbol, interval: minutes },
        { headers: publicFeedCache(5, close) },
      );
    }
    if (kind === "trades") {
      const group = params.get("group");
      if (group !== null && !/^[0-3]$/.test(group)) {
        return Response.json({ error: "Unsupported group" }, { status: 400 });
      }
      const start = Number(group) * 5;
      const pairs = group === null ? [symbol] : TRACKED.slice(start, start + 5);
      const rows = (await Promise.all(pairs.map((pair) => trades(pair).catch(() => []))))
        .flat()
        .sort((a, b) => b.time - a.time);
      return rows.length
        ? Response.json({ trades: rows }, { headers: publicFeedCache(3) })
        : unavailable();
    }
    return Response.json({ error: "Unsupported data type" }, { status: 400 });
  } catch {
    return unavailable();
  }
}
