import assets from "./assets.json" with { type: "json" };
import { bybitSpot, gateBackup, movedToGate } from "./spotCatalog.mjs";

export type Candle = {
  time: number; // UNIX seconds, at the beginning of the interval
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base units
  streamAsOf?: number; // Exchange event time in ms for a streamed OHLCV update.
  closed?: boolean; // Exchange snapshots can include provisional bars. Archives omit this field.
};

export const SPOT_SOURCES = ["Binance", "Bybit", "Gate"] as const;
export type SpotSource = (typeof SPOT_SOURCES)[number];
export type Ticker = {
  snapshotOnly?: true; // Rolling statistics, never a trade or an executable price.
  source?: SpotSource; // Display quotes can use a different venue from the execution feed.
  symbol: string;
  price: number;
  change: number; // rolling 24h, in percentage points
  volume: number; // rolling 24h quote volume in USDT
  high: number;
  low: number;
  asOf: number; // Latest price, UNIX milliseconds at the exchange
  statsAsOf?: number; // The latest 24h update can precede a trade print.
};

export type Trade = {
  id: string;
  symbol: string;
  price: number;
  qty: number;
  side: "buy" | "sell";
  time: number; // UNIX milliseconds
};

export const TRACKED: string[] = [
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "DOGE",
  "ADA",
  "LINK",
  "AVAX",
  "SUI",
  "DOT",
  "LTC",
  "BCH",
  "XLM",
  "UNI",
  "AAVE",
  "NEAR",
  "TRX",
  "ATOM",
  "PEPE",
  "SHIB",
];

export const SYMBOLS: string[] = assets.map((row) => row.symbol);
const venues = new Map(assets.map((row) => [row.symbol, row.venue]));
export function venue(symbol: string): "Binance" | "Gate" {
  // assets.json also indexes downloadable Binance archive history. Keep that
  // independent from the current spot venue when a pair stops trading.
  return movedToGate.has(symbol) || venues.get(symbol) === "Gate" ? "Gate" : "Binance";
}
export function listed(symbol: string, source: SpotSource) {
  if (!venues.has(symbol)) return false;
  if (source === "Bybit") return bybitSpot.has(symbol);
  return venue(symbol) === source || (source === "Gate" && gateBackup.has(symbol));
}

export function spotSource(value: unknown): value is SpotSource {
  return SPOT_SOURCES.some((source) => source === value);
}

export const INTERVALS = new Map([
  [5, "5m"],
  [15, "15m"],
  [60, "1h"],
  [240, "4h"],
  [1440, "1d"],
]);

type Row = Record<string, unknown>;

export function isRow(input: unknown): input is Row {
  return typeof input === "object" && !!input && !Array.isArray(input);
}

// Both venues send JSON numbers and decimal strings. Number alone also accepts
// booleans, blank strings and arrays, silently turning missing volume into zero.
export function marketNumber(input: unknown) {
  if (typeof input === "number") return Number.isFinite(input) ? input : NaN;
  if (typeof input !== "string" || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(input)) return NaN;
  const value = Number(input);
  // Underflow can also turn a nonzero quantity into a zero-volume candle.
  if (value === 0 && /[1-9]/.test(input.split(/e/i, 1)[0])) return NaN;
  return Number.isFinite(value) ? value : NaN;
}

// A newer response date must not override an older representation timestamp.
// Check HTTP dates independently. Date.parse alone accepts even a bare year.
export function marketSnapshotTime(headers: Headers) {
  let earliest = Infinity;
  for (const key of ["last-modified", "date"]) {
    const raw = headers.get(key);
    if (!raw) continue;
    const time = Date.parse(raw);
    if (Number.isFinite(time) && new Date(time).toUTCString() === raw)
      earliest = Math.min(earliest, time);
  }
  // Gate also supplies the response time in Unix microseconds.
  const out = headers.get("x-out-time");
  if (out && /^[1-9]\d{15}$/.test(out)) earliest = Math.min(earliest, Math.floor(Number(out) / 1000));
  // Allow small clock differences, but never infer an observation from receipt.
  return earliest <= Date.now() + 5000 ? earliest : null;
}

export function baseAsset(pair: unknown) {
  if (typeof pair !== "string" || !pair.endsWith("USDT")) return "";
  const symbol = pair.slice(0, -4);
  return venues.has(symbol) ? symbol : "";
}

// The public REST and websocket feeds use different field names.
export function parseTicker(item: unknown): Ticker | null {
  if (!isRow(item)) return null;
  const symbol = baseAsset(item.symbol ?? item.s);
  const price = marketNumber(item.lastPrice ?? item.c);
  const open = marketNumber(item.openPrice ?? item.o);
  const change = marketNumber(item.priceChangePercent ?? item.P ?? (open > 0 ? (price / open - 1) * 100 : NaN));
  const volume = marketNumber(item.quoteVolume ?? item.q);
  const high = marketNumber(item.highPrice ?? item.h);
  const low = marketNumber(item.lowPrice ?? item.l);
  const asOf = marketNumber(item.closeTime ?? item.C ?? item.E);
  if (
    !symbol ||
    ![price, change, volume, high, low, asOf].every(Number.isFinite) ||
    price <= 0 ||
    low <= 0 ||
    high < low ||
    volume < 0 ||
    change < -100 ||
    !Number.isSafeInteger(asOf) ||
    asOf <= 0
  )
    return null;
  return { symbol, price, change, volume, high, low, asOf };
}

export function parseTrade(symbol: string, item: unknown): Trade | null {
  if (!symbol || !isRow(item) || typeof item.m !== "boolean" || !Number.isSafeInteger(item.a))
    return null;
  const price = marketNumber(item.p);
  const qty = marketNumber(item.q);
  const time = marketNumber(item.T);
  if (![price, qty, time].every((value) => Number.isFinite(value) && value > 0)) return null;
  // m=true means the buyer was the maker, so the seller was the aggressor.
  return { id: symbol + "-" + item.a, symbol, price, qty, time, side: item.m ? "sell" : "buy" };
}

export function parseCandle(row: unknown): Candle | null {
  if (!Array.isArray(row) || row.length < 6) return null;
  const [ms, open, high, low, close, volume] = row.slice(0, 6).map(marketNumber);
  if (
    !Number.isSafeInteger(ms) ||
    ![open, high, low, close, volume].every(Number.isFinite) ||
    ms <= 0 ||
    low <= 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close) ||
    volume < 0
  )
    return null;
  return { time: ms / 1000, open, high, low, close, volume };
}

export function gateTrade(symbol: string, item: unknown): Trade | null {
  if (
    !isRow(item) ||
    item.currency_pair !== symbol + "_USDT" ||
    (item.side !== "buy" && item.side !== "sell") ||
    !/^\d+$/.test(String(item.id))
  )
    return null;
  const price = marketNumber(item.price);
  const qty = marketNumber(item.amount);
  const time = Math.floor(marketNumber(item.create_time_ms ?? marketNumber(item.create_time) * 1000));
  if (![price, qty, time].every((n) => Number.isFinite(n) && n > 0)) return null;
  return { id: symbol + "-" + item.id, symbol, price, qty, time, side: item.side };
}

/** REST and socket snapshots use the same field names for Bybit and Gate.
 * Keep each venue's price, 24h statistics, and timestamp together. */
export function sourceTicker(source: SpotSource, row: unknown, at: number): Ticker | null {
  if (!isRow(row)) return null;
  let ticker: Ticker | null;
  if (source === "Binance") ticker = parseTicker(row);
  else if (source === "Gate") {
    if (typeof row.currency_pair !== "string" || !row.currency_pair.endsWith("_USDT")) return null;
    ticker = parseTicker({
      symbol: row.currency_pair.slice(0, -5) + "USDT",
      lastPrice: row.last, quoteVolume: row.quote_volume,
      priceChangePercent: row.change_percentage,
      highPrice: row.high_24h, lowPrice: row.low_24h, closeTime: at,
    });
  } else {
    const ratio = marketNumber(row.price24hPcnt);
    const prior = marketNumber(row.prevPrice24h);
    ticker = parseTicker({
      symbol: row.symbol,
      lastPrice: row.lastPrice, quoteVolume: row.turnover24h,
      priceChangePercent: Number.isFinite(ratio) ? ratio * 100 :
        row.price24hPcnt === undefined && prior > 0 ? (marketNumber(row.lastPrice) / prior - 1) * 100 : NaN,
      highPrice: row.highPrice24h, lowPrice: row.lowPrice24h, closeTime: at,
    });
  }
  if (!ticker || !listed(ticker.symbol, source)) return null;
  return { ...ticker, source };
}

// Reject malformed, ambiguous, or future-dated REST/stream updates at the same boundary.
// A trade can move beyond the last 24h range before new statistics arrive.
export function validSpot(t: Ticker, source: SpotSource, now: number) {
  return !!t && (t.source === undefined || t.source === source) && listed(t.symbol, source) &&
    (t.statsAsOf === undefined || (Number.isSafeInteger(t.statsAsOf) && t.statsAsOf > 0 &&
      t.statsAsOf <= t.asOf && now - t.statsAsOf <= 90000)) &&
    Number.isSafeInteger(t.asOf) && t.asOf > 0 && t.asOf <= now + 5000 && now - t.asOf <= 90000 &&
    [t.price,t.volume,t.change,t.high,t.low].every(Number.isFinite) &&
    t.low > 0 && t.price > 0 && t.high >= t.low && t.change >= -100 && t.volume >= 0;
}

// Prefer a healthy Binance feed even when a backup message arrived a few
// milliseconds later. Switch on age, never on individual arrival order.
export function preferredSpot(now: number, binance?: Ticker, bybit?: Ticker, gate?: Ticker) {
  const rows = [binance, bybit, gate];
  const anchor = binance ?? (gate && venue(gate.symbol)==="Gate" ? gate : undefined);
  const symbol = (anchor ?? bybit ?? gate)?.symbol;
  let newest: Ticker | undefined;
  for (const row of rows) {
    if (!row || row.symbol !== symbol) continue;
    const time = Math.min(row.asOf, row.statsAsOf ?? row.asOf);
    if (time > now + 5000 || now - time > 90000) continue;
    // Reject a sudden unit/identity mismatch relative to a recent primary quote.
    if (anchor && row !== anchor && now - anchor.asOf < 60000 &&
       Math.abs(row.price / anchor.price - 1) > 0.05) continue;
    if (now - time <= 15000) return row;
    if (!newest || time > (newest.statsAsOf ?? newest.asOf)) newest = row;
  }
  return newest;
}
