import { exchangeGet } from "../../../lib/exchangeHttp.mjs";
import { SYMBOLS, venue } from "@/lib/market";
import { depthSnapshot, type DepthBook } from "@/lib/depth";

// The fixed market allowlist bounds the cache. Concurrent fallbacks for the same
// pair share one in-flight request, including while the exchange is slow.
const cache = new Map<string, { expires: number; task: Promise<DepthBook> }>();
const cooldown = { Binance: 0, Gate: 0 };

async function snapshot(symbol: string) {
  const source = venue(symbol);
  if (cooldown[source] > Date.now()) throw Error("Exchange cooldown");
  const url =
    source === "Binance"
      ? "https://data-api.binance.vision/api/v3/depth?symbol=" + symbol + "USDT&limit=20"
      : "https://api.gateio.ws/api/v4/spot/order_book?currency_pair=" +
        symbol +
        "_USDT&limit=20&with_id=true";
  const response = await exchangeGet(url, 5500);
  if (response.status === 429 || response.status === 418) {
    const wait = Number(response.headers.get("Retry-After")) || 60;
    cooldown[source] = Date.now() + Math.max(5, wait) * 1000;
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Error("Exchange unavailable");
  }
  const data: unknown = await response.json();
  const now = Date.now();
  const asOf = Date.parse(response.headers.get("date") ?? "") || now;
  const book = depthSnapshot(source, symbol, data, asOf, now);
  if (!book) throw Error("Invalid exchange snapshot");
  return book;
}

export async function GET(request: Request) {
  const symbol = new URL(request.url).searchParams.get("symbol");
  if (!symbol || !SYMBOLS.includes(symbol)) {
    return Response.json({ error: "Unsupported market" }, { status: 400 });
  }
  let item = cache.get(symbol);
  if (!item || item.expires <= Date.now()) {
    item = { expires: Infinity, task: snapshot(symbol) };
    cache.set(symbol, item);
  }
  try {
    const book = await item.task;
    if (item.expires === Infinity) item.expires = Date.now() + 1500;
    return Response.json(book, { headers: { "Cache-Control": "public, max-age=0, s-maxage=1" } });
  } catch {
    cache.delete(symbol);
    return Response.json(
      { error: "Order book temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
