import {
  INTERVALS,
  SYMBOLS,
  gateTrade,
  isRow,
  parseCandle,
  parseTicker,
  parseTrade,
  venue,
  type Ticker,
} from "@/lib/market";

const sources = {
  Binance: "https://data-api.binance.vision/api/v3/",
  Gate: "https://api.gateio.ws/api/v4/spot/",
};
type Venue = keyof typeof sources;
type Snapshot = { rows: unknown[]; asOf: number; expires: number };
const cached = new Map<string, Snapshot>();
const inFlight = new Map<string, Promise<Snapshot>>();
const unavailableUntil = { Binance: 0, Gate: 0 };
const pairs = new Map(
  SYMBOLS.map((symbol) => [symbol + (venue(symbol) === "Gate" ? "_USDT" : "USDT"), symbol]),
);

// Coalesce requests per exchange and query. A rate limit at one venue must not
// pause the other. Bound the cache even when many different charts are visited.
async function read(source: Venue, path: string, ttl: number, barLength = 0): Promise<Snapshot> {
  const url = sources[source] + path;
  const previous = cached.get(url);
  if (previous && previous.expires > Date.now()) return previous;
  if (Date.now() < unavailableUntil[source]) throw new Error("Wait for exchange cooldown");
  const pending = inFlight.get(url);
  if (pending) return pending;
  const task = (async () => {
    const requestedAt = Date.now();
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(9000) });
    if (response.status === 429 || response.status === 418) {
      const wait = Number(response.headers.get("Retry-After")) || 60;
      unavailableUntil[source] = Date.now() + Math.max(5, wait) * 1000;
    }
    if (!response.ok) throw new Error("Market feed unavailable");
    // Gate's all-tickers snapshot has an exchange response timestamp, not a
    // timestamp per trade. Store the snapshot time once, even across cache hits.
    const asOf =
      Math.floor(Number(response.headers.get("X-Out-Time")) / 1000) ||
      Date.parse(response.headers.get("Date") || "") ||
      Date.now();
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || !rows.length) throw new Error("Market data unavailable");
    const now = Date.now();
    let expires = now + ttl * 1000;
    if (barLength) {
      const last = rows.at(-1);
      if (Array.isArray(last)) {
        const start = Number(last[0]) * (source === "Gate" ? 1000 : 1);
        expires = Math.min(expires, start + barLength);
      }
    }
    // A request started before the close may finish after it. Keep that
    // snapshot provisional even if a later caller receives it from the cache.
    const snapshot = { rows, asOf: barLength ? Math.min(requestedAt, asOf) : asOf, expires };
    for (const [key, entry] of cached) {
      if (entry.expires <= now) cached.delete(key);
    }
    if (cached.size >= 160) cached.delete(cached.keys().next().value!);
    cached.set(url, snapshot);
    return snapshot;
  })();
  inFlight.set(url, task);
  try {
    return await task;
  } finally {
    inFlight.delete(url);
  }
}

async function venueTickers(source: Venue) {
  const { rows, asOf } = await read(source, source === "Gate" ? "tickers" : "ticker/24hr", 8);
  const result: Ticker[] = [];
  for (const row of rows) {
    if (!isRow(row)) continue;
    const pair = source === "Gate" ? row.currency_pair : row.symbol;
    if (typeof pair !== "string") continue;
    const symbol = pairs.get(pair);
    if (!symbol || venue(symbol) !== source) continue;
    const parsed = parseTicker(
      source === "Gate"
        ? {
            symbol: symbol + "USDT",
            lastPrice: row.last,
            priceChangePercent: row.change_percentage,
            quoteVolume: row.quote_volume,
            highPrice: row.high_24h,
            lowPrice: row.low_24h,
            closeTime: asOf,
          }
        : row,
    );
    if (parsed) result.push(parsed);
  }
  return result;
}

export async function tickers() {
  const batches = await Promise.all([
    venueTickers("Binance").catch(() => []),
    venueTickers("Gate").catch(() => []),
  ]);
  const bySymbol = new Map(batches.flat().map((row) => [row.symbol, row]));
  return SYMBOLS.map((s) => bySymbol.get(s)).filter((row) => row !== undefined);
}

export async function candles(symbol: string, minutes: number, limit = 720) {
  const interval = INTERVALS.get(minutes);
  if (!interval || !SYMBOLS.includes(symbol) || ![4, 24, 120, 720].includes(limit)) return [];
  const source = venue(symbol);
  const path =
    source === "Gate"
      ? "candlesticks?currency_pair=" + symbol + "_USDT"
      : "klines?symbol=" + symbol + "USDT";
  const { rows, asOf } = await read(
    source,
    path + "&interval=" + interval + "&limit=" + limit,
    limit === 24 ? 120 : 12,
    minutes * 60000,
  );
  return rows
    .map((row) => {
      if (!Array.isArray(row)) return null;
      // Gate lists seconds, quote volume, close, high, low, open, base volume, closed.
      const bar = parseCandle(
        source === "Gate" ? [Number(row[0]) * 1000, row[5], row[3], row[4], row[2], row[6]] : row,
      );
      if (!bar) return null;
      const end = bar.time * 1000 + minutes * 60000;
      // Binance reports the scheduled inclusive close time, even for a live bar.
      // Gate also needs to flag its window as complete. Keep live data for charts.
      const complete =
        source === "Gate" ? row[7] === "true" || row[7] === true : Number(row[6]) === end - 1;
      bar.closed = complete && asOf >= end;
      return bar;
    })
    .filter((c) => c !== null)
    .sort((a, b) => a.time - b.time);
}

export async function trades(symbol: string) {
  if (!SYMBOLS.includes(symbol)) return [];
  const source = venue(symbol);
  const path =
    source === "Gate"
      ? "trades?currency_pair=" + symbol + "_USDT&limit=300"
      : "aggTrades?symbol=" + symbol + "USDT&limit=300";
  const { rows } = await read(source, path, 15);
  return rows
    .map((item) => (source === "Gate" ? gateTrade(symbol, item) : parseTrade(symbol, item)))
    .filter((item) => item !== null)
    .sort((a, b) => b.time - a.time);
}

export function unavailable() {
  return Response.json(
    { error: "Public market data is unavailable. Please retry shortly." },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "15" } },
  );
}

// Request rolling opens in batches. Gate only exposes historical spot prices
// per pair, so limit concurrency and share the finished snapshot across viewers.
const hour = 3_600_000;
type Reference = { symbol: string; open: number; time: number };
async function referencePrices() {
  const start = Date.now();
  const from = Math.floor((start - 4 * hour) / 60000) * 60;
  const result: Reference[] = [];
  const binance = SYMBOLS.filter((s) => venue(s) === "Binance");
  const gate = SYMBOLS.filter((s) => venue(s) === "Gate");
  const pending: Promise<void>[] = [];
  for (let i = 0; i < binance.length; i += 100) {
    const batch = binance.slice(i, i + 100);
    const symbols = encodeURIComponent(JSON.stringify(batch.map((s) => s + "USDT")));
    pending.push(
      read("Binance", "ticker?windowSize=4h&type=MINI&symbols=" + symbols, 75).then(({ rows }) => {
        for (const row of rows) {
          if (!isRow(row) || typeof row.symbol !== "string") continue;
          const symbol = row.symbol.slice(0, -4);
          const time = Number(row.openTime),
            open = Number(row.openPrice);
          if (
            row.symbol === symbol + "USDT" &&
            batch.includes(symbol) &&
            Number.isFinite(open) &&
            open > 0 &&
            Math.abs(time - from * 1000) <= 60000
          )
            result.push({ symbol, open, time });
        }
      }),
    );
  }
  async function worker() {
    while (gate.length && Date.now() - start < 9500 && Date.now() >= unavailableUntil.Gate) {
      const symbol = gate.pop()!;
      const path =
        "candlesticks?currency_pair=" + symbol + "_USDT&interval=1m&from=" + from + "&to=" + (from + 60);
      const data = await read("Gate", path, 75).catch(() => null);
      if (!data) continue;
      const candle = data.rows.find((row) => Array.isArray(row) && Number(row[0]) === from);
      if (!Array.isArray(candle)) continue;
      const open = Number(candle[5]);
      if (Number.isFinite(open) && open > 0) result.push({ symbol, open, time: from * 1000 });
    }
  }
  await Promise.allSettled([...pending, ...Array.from({ length: 6 }, worker)]);
  return result;
}

let references: { expires: number; pending: Promise<Reference[]> } | undefined;
export function fourHourOpen() {
  if (!references || references.expires <= Date.now()) {
    references = { expires: Date.now() + 120000, pending: referencePrices() };
  }
  return references.pending;
}
