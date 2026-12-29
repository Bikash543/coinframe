import { bybitCandles } from "./bybitPublic";
import {
  INTERVALS,
  isRow,
  listed,
  marketNumber,
  parseCandle,
  sourceTicker,
  validSpot,
  venue,
  type SpotSource,
  type Candle,
  type Ticker,
} from "./market";

// Read only public spot data for the dashboard and selected market. No API keys,
// cookies or account data leave the browser. Respect one shared cooldown.
let blockedUntil = 0;
async function read(path: string, signal: AbortSignal) {
  if (signal.aborted || Date.now() < blockedUntil) return null;
  const response = await fetch("https://data-api.binance.vision/api/v3/" + path, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  });
  if (!response.ok) {
    const after = response.headers.get("Retry-After");
    if (after || [403, 418, 429, 451].includes(response.status)) {
      const until = after && /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after ?? "");
      blockedUntil = Math.max(blockedUntil, Date.now() + 60000, Number.isFinite(until) ? until : 0);
    }
    return null;
  }
  const body: unknown = await response.json();
  return signal.aborted ? null : body;
}

// If a shared snapshot fails in transit, the public data API also carries
// exchange-timed 24h statistics. Do not manufacture times for quiet symbols.
export async function publicTickers(signal: AbortSignal) {
  const data = await read("ticker/24hr?type=MINI", signal);
  const now = Date.now();
  if (!Array.isArray(data)) return [];
  const rows: Ticker[] = [];
  for (const raw of data) {
    const row = sourceTicker("Binance", raw, now);
    if (row && validSpot(row, "Binance", now)) rows.push(row);
  }
  return rows;
}

// A CORS response need not expose the HTTP Date header. Require a complete,
// contiguous series with an exchange bar already OPEN in the requested UTC
// interval. Its existence confirms the preceding bars, never the last bar.
export async function publicCandles(
  symbol: string,
  minutes: number,
  limit: number,
  signal: AbortSignal,
): Promise<Candle[] | undefined> {
  const interval = INTERVALS.get(minutes);
  if (!interval || !listed(symbol, "Binance") || ![4, 120, 720].includes(limit)) return;
  const span = minutes * 60000;
  const current = Math.floor(Date.now() / span) * span;
  try {
    const body = await read("klines?symbol=" + symbol + "USDT&interval=" + interval + "&limit=" + limit, signal);
    if (!Array.isArray(body) || body.length !== limit || Math.floor(Date.now() / span) * span !== current) return;
    const candles: Candle[] = [];
    for (const [index, raw] of body.entries()) {
      const expected = current - (limit - 1 - index) * span;
      const bar = parseCandle(raw);
      if (!bar || bar.time * 1000 !== expected || marketNumber(raw[6]) !== expected + span - 1) return;
      candles.push({ ...bar, closed: expected < current });
    }
    return candles;
  } catch {
    return;
  }
}

// Keep the app API as the shared cache. If a transport failure or a server
// error drops a chart, try the same Binance market directly. A denied or
// throttled request must never be retried on a different host.
export async function requestCandles(
  path: string,
  source: SpotSource,
  symbol: string,
  minutes: number,
  limit: number,
  signal: AbortSignal,
) {
  // The viewer can reach public Bybit markets even when the shared server
  // is in a region where that feed is unavailable. Do not relay a denial.
  if (source === "Bybit") return bybitCandles(symbol, minutes, limit, signal);
  let recover = false;
  try {
    const response = await fetch("/api/markets?" + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(source === "Binance" ? 4300 : 5500)]),
      priority: "high",
    });
    if (response.ok) {
      const item: unknown = await response.json();
      if (isRow(item) && item.symbol === symbol && item.interval === minutes &&
          (item.source ?? venue(symbol)) === source && Array.isArray(item.candles) &&
          item.candles.length > 0) return item.candles as Candle[];
      return;
    }
    recover = response.status >= 500 && !response.headers.has("Retry-After");
  } catch {
    recover = !signal.aborted;
  }
  if (recover && source === "Binance") return publicCandles(symbol, minutes, limit, signal);
}

// A 24h ticker can predate the last market-wide update by minutes on an
// inactive pair. A rolling window reports the exchange's observation time.
// Keep this display snapshot out of the trade, alert and order streams.
export function quietPairSnapshot(receive: (row: Ticker) => void, signal: AbortSignal) {
  let active: AbortController | undefined;
  let pair = "";
  let next = 0;
  let cooldown = 0;
  let failures = 0;
  return async (symbol: string, needed: boolean) => {
    const now = Date.now();
    if (!needed || symbol !== pair) {
      active?.abort();
      active = undefined;
      pair = symbol;
      next = 0;
    }
    if (!needed || signal.aborted || active || now < Math.max(next, cooldown) || !listed(symbol, "Binance"))
      return;
    const controller = new AbortController();
    active = controller;
    try {
      const row = await read(
        "ticker?windowSize=1d&type=MINI&symbolStatus=TRADING&symbol=" + symbol + "USDT",
        AbortSignal.any([signal, controller.signal]),
      );
      if (signal.aborted || controller.signal.aborted) return;
      const at = Date.now();
      const quote = sourceTicker("Binance", row, at);
      if (
        !quote || quote.symbol !== symbol || !validSpot(quote, "Binance", at) ||
        at - quote.asOf > 10000 || quote.volume <= 0 ||
        quote.price < quote.low || quote.price > quote.high ||
        !isRow(row) || !Number.isSafeInteger(row.count) || Number(row.count) < 1 ||
        row.openTime !== Math.floor(quote.asOf / 60000) * 60000 - 86400000
      ) throw Error("Invalid rolling quote");
      failures = 0;
      next = at + 9000;
      receive({ ...quote, snapshotOnly: true });
    } catch {
      if (!signal.aborted && !controller.signal.aborted)
        cooldown = Math.max(cooldown, Date.now() + Math.min(60000, 5000 * 2 ** Math.min(4, failures++)));
    } finally {
      if (active === controller) active = undefined;
    }
  };
}
