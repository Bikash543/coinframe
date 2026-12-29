// Only legacy, explicitly requested public Bybit snapshots. The live board
// reads Bybit from the browser. Other routes continue to the Next.js cache.
import { bybitCandles, bybitRetryAt, bybitTickers } from "../../src/lib/bybitPublic.ts";
import { INTERVALS, SYMBOLS, listed, venue } from "../../src/lib/market.ts";

// The exchange also enforces its own current availability at the edge.
// Never relay requests through another region after a denial.
const excluded = new Set(["US", "CN", "HK", "SG", "CA", "KP", "CU", "IR", "UZ", "SD", "SY"]);
function available(geo) {
  const code = geo?.country?.code;
  if (!code || excluded.has(code)) return false;
  if (code === "UA")
    return !!geo.subdivision?.code && !["14", "23", "44", "43", "40", "65"].includes(geo.subdivision.code);
  return code !== "AE" || (!!geo.subdivision?.code && geo.subdivision.code !== "DU");
}

const headers = {
  "Cache-Control": "no-store",
  "Netlify-Vary": "query",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export default async function bybitMarket(request, context) {
  const params = new URL(request.url).searchParams;
  if (request.method !== "GET" || params.get("source") !== "Bybit") return;
  const kind = params.get("kind") ?? "tickers";
  const symbol = params.get("symbol") ?? "BTC";
  const minutes = Number(params.get("interval") ?? 60);
  const subset = params.get("subset");
  const limit = params.get("limit");
  if (
    !SYMBOLS.includes(symbol) ||
    !INTERVALS.has(minutes) ||
    !["featured", "tickers", "candles"].includes(kind) ||
    (subset !== null && (kind !== "tickers" || subset !== "primary")) ||
    (kind === "candles" && (!listed(symbol, "Bybit") || ![null, "4", "120"].includes(limit)))
  ) {
    return Response.json({ error: "Unsupported spot feed" }, { status: 400, headers });
  }
  if (!available(context.geo) || /^(us-|cn-)/i.test(context.server?.region ?? "")) {
    return Response.json({ error: "Bybit is unavailable in this location." }, { status: 403, headers });
  }
  if (kind === "candles") {
    const candles = await bybitCandles(
      symbol,
      minutes,
      limit === null ? 720 : Number(limit),
      request.signal,
    );
    if (candles?.length)
      return Response.json({ candles, symbol, interval: minutes, source: "Bybit" }, { headers });
  } else {
    let tickers = await bybitTickers(request.signal);
    if (kind === "featured")
      tickers = tickers.filter((q) => ["BTC", "ETH", "SOL", "XRP"].includes(q.symbol));
    if (subset === "primary") tickers = tickers.filter((q) => venue(q.symbol) === "Gate");
    if (tickers.length) return Response.json({ tickers }, { headers });
  }
  const retry = Math.max(5, Math.ceil((bybitRetryAt() - Date.now()) / 1000));
  return Response.json(
    { error: "Bybit has no fresh public data for this request." },
    {
      status: 503,
      headers: { ...headers, "Retry-After": String(retry) },
    },
  );
}
export const config = { path: "/api/markets", method: "GET" };
