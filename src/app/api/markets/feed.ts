import { bybitApiError, bybitResponseError, bybitRetryAt } from "../../../lib/bybitAccess.ts";
import { bybitRegionAvailable, exchangeGet } from "../../../lib/exchangeHttp.mjs";
import { priorityFeed } from "../../../lib/priorityFeed.mjs";
import {
  INTERVALS,
  SYMBOLS,
  isRow,
  listed,
  marketNumber,
  marketSnapshotTime,
  parseCandle,
  preferredSpot,
  sourceTicker,
  validSpot,
  venue,
  type SpotSource,
  type Ticker,
} from "@/lib/market";

const featuredSymbols = ["BTC", "ETH", "SOL", "XRP"];
const mini = "ticker/24hr?type=MINI";
const filtered = (symbols: string[]) =>
  mini + "&symbols=" + encodeURIComponent(JSON.stringify(symbols.map((s) => s + "USDT")));
const boardTickers = filtered(SYMBOLS.filter((s) => venue(s) === "Binance"));
const featuredTickers = filtered(featuredSymbols);
let filterRetryAt = 0;
const sources = {
  Binance: ["https://data-api.binance.vision/api/v3/", "https://api.binance.com/api/v3/"],
  Bybit: ["https://api.bytick.com/v5/market/", "https://api.bybit.com/v5/market/"],
  Gate: ["https://api.gateio.ws/api/v4/spot/"],
};
type Snapshot = { rows: unknown[]; asOf: number; expires: number };
const cached = new Map<string, Snapshot>();
const inFlight = new Map<string, Promise<Snapshot>>();
const unavailableUntil = { Binance: 0, Bybit: 0, Gate: 0 };
const failedOrigins = new Map<string, number>();

// Only try a second documented host on a transport error or 5xx. Throttles
// and provider access errors stop this whole venue, including its other host.
async function request(source: SpotSource, path: string): Promise<Response> {
  const hosts = sources[source];
  for (const host of hosts) {
    if (source === "Bybit" && (!bybitRegionAvailable() || bybitRetryAt() > Date.now())) break;
    if (Date.now() < unavailableUntil[source]) break;
    if (Date.now() < (failedOrigins.get(host) ?? 0)) continue;
    let response: Response;
    try {
      response = await exchangeGet(host + path, hosts.length > 1 ? 3500 : 5500);
    } catch {
      failedOrigins.set(host, Date.now() + 10000);
      continue;
    }
    if (response.ok) return response;
    void response.body?.cancel().catch(() => {});
    const after = response.headers.get("Retry-After");
    if (after || [418, 429, 403, 451].includes(response.status)) {
      if (source === "Bybit") {
        bybitResponseError(response.status, after);
        break;
      }
      const time =
        after && /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after ?? "") - Date.now();
      unavailableUntil[source] = Date.now() + Math.max(5000, Number.isFinite(time) ? time : 60000);
      break;
    }
    // A delisted symbol or URL length limit can invalidate the entire list.
    // Retry the unfiltered MINI endpoint, never a 403, 429 or other throttle.
    if (
      source === "Binance" &&
      (path === boardTickers || path === featuredTickers) &&
      (response.status === 400 || response.status === 414)
    ) {
      filterRetryAt = Date.now() + 5 * 60000;
      return await request("Binance", mini);
    }
    if (response.status < 500) break;
    failedOrigins.set(host, Date.now() + 5000);
  }
  throw new Error("Market feed unavailable");
}

// Coalesce requests per exchange and query. Keep the same timestamp across
// cache hits. A response from one venue never populates another venue's cache.
async function read(source: SpotSource, path: string, ttl: number, barLength = 0, force = false): Promise<Snapshot> {
  const url = sources[source][0] + path;
  const previous = cached.get(url);
  if (!force && previous && previous.expires > Date.now()) return previous;
  const pending = inFlight.get(url);
  if (pending) return pending;
  if (Date.now() < unavailableUntil[source]) throw new Error("Wait for exchange cooldown");
  const task = (async () => {
    const requestedAt = Date.now();
    const response = await request(source, path);
    const body: unknown = await response.json();
    let stamp = marketSnapshotTime(response.headers);
    let rows: unknown = body;
    if (source === "Bybit") {
      if (isRow(body) && body.retCode !== 0) bybitApiError(body.retCode);
      if (
        !isRow(body) ||
        body.retCode !== 0 ||
        !isRow(body.result) ||
        body.result.category !== "spot" ||
        (barLength && new URLSearchParams(path.split("?")[1]).get("symbol") !== body.result.symbol)
      )
        throw new Error("Unexpected spot response");
      const at = marketNumber(body.time);
      if (!Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 5000)
        throw new Error("Missing Bybit timestamp");
      stamp = Math.min(at, stamp ?? at);
      rows = body.result.list;
      if (barLength && Array.isArray(rows)) rows = rows.slice().reverse();
    }
    // A candle needs both the request and the exchange snapshot to postdate
    // its close. Without a provider timestamp, keep every bar provisional.
    const asOf = barLength ? Math.min(requestedAt, stamp ?? 0) : (stamp ?? 0);
    if (!Array.isArray(rows) || !rows.length) throw new Error("Market data unavailable");
    const now = Date.now();
    let expires = now + ttl * 1000;
    if (barLength) {
      const last = rows.at(-1);
      if (Array.isArray(last)) {
        const start = marketNumber(last[0]) * (source === "Gate" ? 1000 : 1);
        if (Number.isSafeInteger(start) && start > 0) expires = Math.min(expires, start + barLength);
      }
    }
    const snapshot = { rows, asOf, expires };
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

const tickerPaths = { Binance: boardTickers, Bybit: "tickers?category=spot", Gate: "tickers" };
async function venueTickers(source: SpotSource, featured = false) {
  let path = tickerPaths[source];
  if (source === "Binance") {
    if (Date.now() < filterRetryAt) path = mini;
    else if (featured) {
      const cachedBoard = cached.get(sources.Binance[0] + boardTickers);
      if (!cachedBoard || cachedBoard.expires <= Date.now()) path = featuredTickers;
    }
  }
  const { rows, asOf } = await read(source, path, 4);
  const result = new Map<string, Ticker>();
  const now = Date.now();
  for (const row of rows) {
    const quote = sourceTicker(source, row, asOf);
    if (quote && validSpot(quote, source, now) && quote.asOf > (result.get(quote.symbol)?.asOf ?? 0))
      result.set(quote.symbol, quote);
  }
  return result;
}

export async function tickers(source?: SpotSource, primaryOnly = false, featured = false) {
  if (source) {
    const rows = await venueTickers(source);
    return [...rows.values()].filter(
      (q) => !primaryOnly || venue(q.symbol) === (source === "Bybit" ? "Gate" : source),
    );
  }
  if (featured) {
    const picked = await priorityFeed(
      (["Binance", "Bybit", "Gate"] as const).map((source) => () => venueTickers(source, true)),
      (groups) => {
        const wanted = new Map<string, Ticker>();
        for (const group of groups)
          for (const symbol of featuredSymbols) {
            const row = group?.get(symbol);
            if (!wanted.has(symbol) && row && Date.now() - row.asOf <= 15000) wanted.set(symbol, row);
          }
        return wanted.size ? wanted : null;
      },
      (rows) => rows.size === featuredSymbols.length,
      600,
      4900,
    );
    return picked ? [...picked.values()] : [];
  }
  const [binance, bybit, gate] = await Promise.all(
    (["Binance", "Bybit", "Gate"] as const).map((s) => venueTickers(s).catch(() => null)),
  );
  const now = Date.now();
  return SYMBOLS.map((s) => preferredSpot(now, binance?.get(s), bybit?.get(s), gate?.get(s))).filter(
    (t) => t !== undefined,
  );
}

export async function candles(
  symbol: string,
  minutes: number,
  limit = 720,
  source: SpotSource = venue(symbol),
  observation?: { maxAgeMs: number; fresh: boolean },
) {
  const interval = INTERVALS.get(minutes);
  if (!interval || !listed(symbol, source) || ![4, 24, 25, 120, 720].includes(limit)) return [];
  const path =
    source === "Bybit"
      ? "kline?category=spot&symbol=" + symbol + "USDT"
      : source === "Gate"
        ? "candlesticks?currency_pair=" + symbol + "_USDT"
        : "klines?symbol=" + symbol + "USDT";
  const period = source === "Bybit" ? (minutes === 1440 ? "D" : String(minutes)) : interval;
  const prefix = path + "&interval=" + period + "&limit=";
  // A warm longer chart covers shorter requests until its own expiry. Avoid
  // reusing long-lived sparkline caches for time-sensitive current bars.
  let full: Snapshot | undefined;
  for (const larger of [120, 720]) {
    if (observation?.fresh || larger <= limit) continue;
    const key = sources[source][0] + prefix + larger;
    // A low-priority sparkline can share a chart already on the wire.
    // Never put a signal or a live 4-bar refresh behind a larger download.
    const sparkline = limit === 24 || limit === 25;
    const existing = cached.get(key);
    const entry =
      existing && existing.expires > Date.now()
        ? existing
        : sparkline
          ? await inFlight.get(key)?.catch(() => undefined)
          : undefined;
    if (entry && entry.expires > Date.now() && entry.rows.length >= limit) {
      full = entry;
      break;
    }
  }
  const { rows, asOf } =
    full ??
    (await read(source, prefix + limit, limit === 24 || limit === 25 ? 120 : 5, minutes * 60000, observation?.fresh));
  // A cache deadline only describes our request. An intermediary may return
  // an older snapshot, so check the exchange's own time before using its bar.
  if (observation && (!asOf || Date.now()-asOf > observation.maxAgeMs)) return [];
  return rows
    .slice(-limit)
    .map((row) => {
      if (!Array.isArray(row)) return null;
      // Gate lists seconds, quote volume, close, high, low, open, base volume, closed.
      const bar = parseCandle(
        source === "Gate" ? [marketNumber(row[0]) * 1000, row[5], row[3], row[4], row[2], row[6]] : row,
      );
      if (!bar) return null;
      const end = bar.time * 1000 + minutes * 60000;
      // Binance reports the scheduled inclusive close time, even for a live bar.
      // Gate also needs to flag its window as complete. Keep live data for charts.
      const complete =
        source === "Gate"
          ? row[7] === "true" || row[7] === true
          : source === "Bybit"
            ? marketNumber(row[6]) >= 0
            : marketNumber(row[6]) === end - 1;
      bar.closed = complete && asOf >= end;
      if (observation && !bar.closed) bar.streamAsOf = asOf;
      return bar;
    })
    .filter((c) => c !== null)
    .sort((a, b) => a.time - b.time);
}

export function unavailable(source?: SpotSource) {
  const until = source === "Bybit" ? bybitRetryAt() : source && unavailableUntil[source];
  const retry = until === undefined ? 15 : Math.ceil((until - Date.now()) / 1000);
  return Response.json(
    { error: "Public market data is unavailable. Please retry shortly." },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        ...(retry > 0 ? { "Retry-After": String(retry) } : {}),
      },
    },
  );
}

// Request rolling opens in batches. Gate only exposes historical spot prices
// per pair, so limit concurrency and share the finished snapshot across viewers.
const hour = 3_600_000;
type Reference = { symbol: string; open: number; time: number };
type ReferenceVenue = "Binance" | "Gate";

async function referencePrices(source: ReferenceVenue) {
  const start = Date.now();
  const from = Math.floor((start - 4 * hour) / 60000) * 60;
  const result: Reference[] = [];
  const pairs = SYMBOLS.filter((s) => venue(s) === source);
  if (source === "Binance") {
    const pending: Promise<void>[] = [];
    for (let i = 0; i < pairs.length; i += 100) {
      const batch = new Set(pairs.slice(i, i + 100));
      const symbols = encodeURIComponent(JSON.stringify([...batch].map((s) => s + "USDT")));
      pending.push(
        read("Binance", "ticker?windowSize=4h&type=MINI&symbols=" + symbols, 75).then(({ rows }) => {
          for (const row of rows) {
            if (!isRow(row) || typeof row.symbol !== "string") continue;
            const symbol = row.symbol.slice(0, -4);
            const time = marketNumber(row.openTime);
            const open = marketNumber(row.openPrice);
            if (
              row.symbol === symbol + "USDT" &&
              batch.has(symbol) &&
              Number.isFinite(open) &&
              open > 0 &&
              Number.isSafeInteger(time) &&
              Math.abs(time - from * 1000) <= 60000
            ) {
              result.push({ symbol, open, time });
              batch.delete(symbol);
            }
          }
        }),
      );
    }
    await Promise.allSettled(pending);
    return result;
  }
  async function worker() {
    while (pairs.length && Date.now() - start < 9500 && Date.now() >= unavailableUntil.Gate) {
      const symbol = pairs.pop()!;
      const path =
        "candlesticks?currency_pair=" + symbol + "_USDT&interval=1m&from=" + from + "&to=" + (from + 60);
      const data = await read("Gate", path, 75).catch(() => null);
      if (!data) continue;
      const candle = data.rows.find((row) => Array.isArray(row) && Number(row[0]) === from);
      if (!Array.isArray(candle)) continue;
      const open = marketNumber(candle[5]);
      if (Number.isFinite(open) && open > 0) result.push({ symbol, open, time: from * 1000 });
    }
  }
  await Promise.allSettled(Array.from({ length: 6 }, worker));
  return result;
}

const references = new Map<ReferenceVenue, { expires: number; task: Promise<Reference[]> }>();
export function fourHourOpen(source: ReferenceVenue) {
  const existing = references.get(source);
  if (existing && existing.expires > Date.now()) return existing.task;
  const task = referencePrices(source);
  const entry = { expires: Date.now() + 120000, task };
  references.set(source, entry);
  void task.then(
    (rows) => {
      // Retry an empty batch sooner without bypassing a venue cooldown.
      if (!rows.length) entry.expires = Date.now() + 15000;
    },
    () => references.delete(source),
  );
  return task;
}
