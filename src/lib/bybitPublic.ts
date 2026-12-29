import {
  INTERVALS,
  isRow,
  listed,
  marketNumber,
  marketSnapshotTime,
  parseCandle,
  sourceTicker,
  validSpot,
  type Candle,
  type Ticker,
} from "./market.ts";
import { bybitApiError, bybitResponseError, bybitRetryAt } from "./bybitAccess.ts";
import { bybitSamples, directPairs, interestDigest } from "./interest.ts";
export { bybitRetryAt } from "./bybitAccess.ts";

// Bybit's documented, public V5 mainnet host. Ask from the viewer's browser
// so the exchange can apply its own availability policy to the request.
// Never forward cookies, account data, referrers or user-controlled paths.
const api = "https://api.bytick.com/v5/market/";

async function read(path: string, signal: AbortSignal) {
  const started = Date.now();
  if (signal.aborted || started < bybitRetryAt()) return;
  try {
    const res = await fetch(api + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      cache: "no-store",
    });
    if (signal.aborted) return;
    if (!res.ok) {
      bybitResponseError(res.status, res.headers.get("Retry-After"));
      void res.body?.cancel().catch(() => {});
      return;
    }
    const body: unknown = await res.json();
    if (signal.aborted || !isRow(body)) return;
    if (body.retCode !== 0) {
      bybitApiError(body.retCode);
      return;
    }
    const time = marketNumber(body.time);
    const now = Date.now();
    const asOf = Math.min(time, marketSnapshotTime(res.headers) ?? time);
    if (!Number.isSafeInteger(time) || time <= 0 || time > now + 5000 || now - asOf > 15000) return;
    return { body, started, asOf };
  } catch {
    // A temporary transport error must not poison unrelated exchanges.
    return;
  }
}

export async function bybitClock(signal: AbortSignal) {
  const time = await read("time", signal);
  if (!time || !isRow(time.body.result)) return;
  const stamp = marketNumber(time.body.time);
  if (marketNumber(time.body.result.timeSecond) === Math.floor(stamp / 1000)) return stamp;
}

export async function bybitTickers(signal: AbortSignal) {
  const snapshot = await read("tickers?category=spot", signal);
  const rows = new Map<string, Ticker>();
  if (!snapshot) return [];
  const result = snapshot.body.result;
  if (!isRow(result) || result.category !== "spot" || !Array.isArray(result.list)) return [];
  const now = Date.now();
  for (const raw of result.list) {
    const quote = sourceTicker("Bybit", raw, snapshot.asOf);
    if (quote && validSpot(quote, "Bybit", now)) rows.set(quote.symbol, quote);
  }
  return [...rows.values()];
}

export async function bybitCandles(symbol: string, minutes: number, limit: number, signal: AbortSignal) {
  if (!listed(symbol, "Bybit") || !INTERVALS.has(minutes) || ![4, 120, 720].includes(limit)) return;
  const pair = symbol + "USDT";
  const interval = minutes === 1440 ? "D" : minutes;
  const snapshot = await read(
    "kline?category=spot&symbol=" + pair + "&interval=" + interval + "&limit=" + limit,
    signal,
  );
  if (!snapshot) return;
  const result = snapshot.body.result;
  if (
    !isRow(result) ||
    result.category !== "spot" ||
    result.symbol !== pair ||
    !Array.isArray(result.list) ||
    !result.list.length ||
    result.list.length > limit
  )
    return;
  const span = minutes * 60000;
  const current = Math.floor(Date.now() / span) * span;
  const closedThrough = Math.min(snapshot.started, snapshot.asOf);
  const bars: Candle[] = [];
  // Bybit returns newest first. Confirm the full interval sequence, including
  // the still-open tail, before allowing this venue to replace another chart.
  for (const [i, raw] of result.list.entries()) {
    const bar = parseCandle(raw);
    const expected = current - i * span;
    if (!bar || bar.time * 1000 !== expected || !(marketNumber(raw[6]) >= 0)) return;
    bars.push({ ...bar, closed: expected + span <= closedThrough });
  }
  return bars.reverse();
}

export async function bybitInterest(symbol: string, signal: AbortSignal) {
  if (!directPairs.has(symbol) || !listed(symbol, "Bybit")) return null;
  const pair = symbol + "USDT";
  const result = await read(
    "open-interest?category=linear&symbol=" + pair + "&intervalTime=5min&limit=30",
    signal,
  );
  if (!result) return null;
  const samples = bybitSamples(result.body, pair, result.started, result.asOf);
  return interestDigest(samples, pair, "Bybit", symbol, "https://www.bybit.com/trade/usdt/" + pair);
}
