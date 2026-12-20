import assets from "./assets.json";

export type Candle = {
  time: number; // UNIX seconds, at the beginning of the interval
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base units
  closed?: boolean; // Exchange snapshots can include provisional bars. Archives omit this field.
};

export type Ticker = {
  symbol: string;
  price: number;
  change: number; // rolling 24h, in percentage points
  volume: number; // rolling 24h quote volume in USDT
  high: number;
  low: number;
  asOf: number; // UNIX milliseconds at the exchange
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
  return venues.get(symbol) === "Gate" ? "Gate" : "Binance";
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

export function baseAsset(pair: unknown) {
  if (typeof pair !== "string" || !pair.endsWith("USDT")) return "";
  const symbol = pair.slice(0, -4);
  return venues.has(symbol) ? symbol : "";
}

// The public REST and websocket feeds use different field names.
export function parseTicker(item: unknown): Ticker | null {
  if (!isRow(item)) return null;
  const symbol = baseAsset(item.symbol ?? item.s);
  const price = Number(item.lastPrice ?? item.c);
  const change = Number(item.priceChangePercent ?? item.P ?? (price / Number(item.o) - 1) * 100);
  const volume = Number(item.quoteVolume ?? item.q);
  const high = Number(item.highPrice ?? item.h);
  const low = Number(item.lowPrice ?? item.l);
  const asOf = Number(item.closeTime ?? item.C ?? item.E);
  if (
    !symbol ||
    ![price, change, volume, high, low, asOf].every(Number.isFinite) ||
    price <= 0 ||
    low <= 0 ||
    high < low ||
    volume < 0 ||
    asOf <= 0
  )
    return null;
  return { symbol, price, change, volume, high, low, asOf };
}

export function parseTrade(symbol: string, item: unknown): Trade | null {
  if (!symbol || !isRow(item) || typeof item.m !== "boolean" || !Number.isSafeInteger(item.a))
    return null;
  const price = Number(item.p);
  const qty = Number(item.q);
  const time = Number(item.T);
  if (![price, qty, time].every((value) => Number.isFinite(value) && value > 0)) return null;
  // m=true means the buyer was the maker, so the seller was the aggressor.
  return { id: symbol + "-" + item.a, symbol, price, qty, time, side: item.m ? "sell" : "buy" };
}

export function parseCandle(row: unknown): Candle | null {
  if (!Array.isArray(row)) return null;
  const [ms, open, high, low, close, volume] = row.slice(0, 6).map(Number);
  if (
    row.length < 6 ||
    ![ms, open, high, low, close, volume].every(Number.isFinite) ||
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
  const price = Number(item.price);
  const qty = Number(item.amount);
  const time = Math.floor(Number(item.create_time_ms ?? Number(item.create_time) * 1000));
  if (![price, qty, time].every((n) => Number.isFinite(n) && n > 0)) return null;
  return { id: symbol + "-" + item.id, symbol, price, qty, time, side: item.side };
}
