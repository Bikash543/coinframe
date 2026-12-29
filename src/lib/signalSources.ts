import { exchangeGet } from "./exchangeHttp.mjs";
import {
  isRow,
  listed,
  marketNumber,
  marketSnapshotTime,
  TRACKED,
  venue,
  type SpotSource,
} from "./market";
import { priorityFeed } from "./priorityFeed.mjs";

const gate = "https://api.gateio.ws/api/v4/futures/usdt/";
const coinLore = "https://api.coinlore.net/api/v2/";
const minute = 60_000;
const windowSize = 5 * minute;
const periods = [5, 15, 60] as const;
type Period = (typeof periods)[number];
type Metric = Record<Period, number | null>;
type Observation = { asOf: number; value: number; valueUsd: number | null };

// Only known application symbols or the two catalog keys can enter these
// caches. Multiple viewers share the same pending request within the server.
function shared<T>(load: (key: string) => Promise<T | null>, ttl: number, boundary?: number) {
  const cache = new Map<string, { until: number; result: Promise<T | null> }>();
  return (key: string) => {
    const now = Date.now();
    const prior = cache.get(key);
    if (prior && prior.until > now) return prior.result;
    const deadline = boundary ? now - (now % boundary) + boundary : Infinity;
    const entry = { until: Math.min(now + ttl, deadline), result: load(key).catch(() => null) };
    cache.set(key, entry);
    entry.result.then((data) => {
      if (data === null) entry.until = Math.min(entry.until, Date.now() + 30_000);
      // The first response after a 5m close can still be the prior sample.
      // Let the next scheduled retry see a recent publication. Catalogs,
      // dominance and provider cooldowns retain their normal lifetimes.
      if (boundary && now % windowSize < 20_000) {
        entry.until = Math.min(entry.until, Date.now() + 5000);
      }
    });
    return entry.result;
  };
}

const cooldown = new Map<string, number>();
async function read(url: string) {
  const host = new URL(url).hostname;
  if ((cooldown.get(host) ?? 0) > Date.now()) throw Error("Provider cooldown");
  let response: Response;
  try {
    response = await exchangeGet(url, 5500);
  } catch {
    cooldown.set(host, Math.max(cooldown.get(host) ?? 0, Date.now() + 12000));
    throw Error("Provider unreachable");
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if ([429, 418, 403, 451].includes(response.status)) {
      const after = response.headers.get("retry-after");
      const ms =
        after && /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after ?? "") - Date.now();
      cooldown.set(
        host,
        Math.max(cooldown.get(host) ?? 0, Date.now() + Math.max(5000, Number.isFinite(ms) ? ms : 60000)),
      );
    }
    throw Error("Provider unavailable");
  }
  const body: unknown = await response.json();
  const updated = marketSnapshotTime(response.headers);
  return { body, updated };
}

function positive(input: unknown) {
  const value = marketNumber(input);
  return value > 0 ? value : null;
}

const getDominance = shared(async () => {
  const [global, top] = await Promise.all([
    read(coinLore + "global/"),
    read(coinLore + "tickers/?start=0&limit=20"),
  ]);
  if (
    !isRow(global.body) ||
    !isRow(global.body.data) ||
    !isRow(top.body) ||
    !Array.isArray(top.body.data) ||
    !isRow(top.body.meta)
  )
    return null;
  const total = positive(global.body.data.total_mcap);
  const bitcoin = positive(global.body.data.btc_d);
  const tether = top.body.data.find((t) => isRow(t) && t.symbol === "USDT" && String(t.id) === "518");
  const tetherCap = positive(tether?.market_cap_usd);
  const btcAsOf = global.updated;
  if (btcAsOf === null) return null;
  const usdtAsOf = Date.parse(String(top.body.meta.synced_at));
  const asOf = Math.min(btcAsOf, usdtAsOf);
  if (
    !total ||
    !bitcoin ||
    !tetherCap ||
    !Number.isFinite(asOf) ||
    Math.abs(btcAsOf - usdtAsOf) > 10 * minute ||
    Math.max(btcAsOf, usdtAsOf) > Date.now() + minute
  )
    return null;
  const usdt = (100 * tetherCap) / total;
  if (bitcoin + usdt > 100) return null;
  return {
    btc: bitcoin,
    usdt,
    asOf,
    btcAsOf,
    usdtAsOf,
    source: "CoinLore",
    sourceUrl: "https://www.coinlore.com/",
  };
}, 3 * minute);

export async function dominance() {
  const data = await getDominance("global");
  return data && Date.now() - data.asOf < 15 * minute ? data : null;
}

const getContracts = shared(async () => {
  const { body } = await read(gate + "contracts");
  if (!Array.isArray(body)) return null;
  const contracts = new Map<string, number>();
  for (const item of body) {
    const price = positive(item?.mark_price);
    if (
      price &&
      typeof item?.name === "string" &&
      item.status === "trading" &&
      !item.in_delisting &&
      !item.is_pre_market &&
      item.type === "direct" &&
      !item.contract_type
    )
      contracts.set(item.name, price);
  }
  return contracts.size ? contracts : null;
}, 5 * minute);

const getReferencePrices = shared(async () => {
  const { body } = await read("https://data-api.binance.vision/api/v3/ticker/price");
  if (!Array.isArray(body)) return null;
  const prices = new Map<string, number>();
  for (const item of body) {
    const price = positive(item?.price);
    if (price && typeof item?.symbol === "string") prices.set(item.symbol, price);
  }
  return prices.size ? prices : null;
}, 5 * minute);

export async function matchContract(symbol: string) {
  const checkSpot = venue(symbol) === "Binance";
  const [contracts, prices] = await Promise.all([
    getContracts("usdt"),
    checkSpot ? getReferencePrices("spot") : null,
  ]);
  if (!contracts) return null;
  const direct = symbol + "_USDT";
  if (!checkSpot) return contracts.has(direct) ? direct : null;
  const spot = prices?.get(symbol + "USDT");
  if (!spot) return null;
  // Do not assume two assets share an underlying merely because the names
  // collide. Only allow known denominations and check the quoted price scale.
  const aliases: Record<string, string> = { "1000CHEEMS": "CHEEMS_USDT", "1000SATS": "SATS_USDT" };
  const name = contracts.has(direct) ? direct : aliases[symbol];
  const multiplier = direct === name ? 1 : 1000;
  const mark = contracts.get(name);
  return mark && Math.abs((mark * multiplier) / spot - 1) < 0.3 ? name : null;
}

// Gate stamps each minute at its opening time. Compare the end of each UTC
// period with the previous boundary, never substitute a partial or nearby row.
const samples = shared(
  async (contract: string) => {
    const path = "contract_stats?contract=" + contract + "&interval=1m&limit=125";
    const requestedAt = Date.now();
    const { body, updated } = await read(gate + path);
    if (!Array.isArray(body) || updated === null) return null;
    // A response arriving after a close can still contain the provisional row.
    const cutoff = Math.min(requestedAt, updated);
    const observations = new Map<number, Observation>();
    const conflicts = new Set<number>();
    for (const row of body) {
      if (!isRow(row) || (row.contract !== undefined && row.contract !== contract)) continue;
      const value = positive(row.open_interest);
      const seconds = positive(row.time);
      if (!value || !seconds || !Number.isSafeInteger(seconds) || seconds % 60 !== 0) continue;
      const asOf = seconds * 1000 + minute;
      if (asOf > cutoff || conflicts.has(asOf)) continue;
      const prior = observations.get(asOf);
      if (prior && prior.value !== value) {
        // No revision timestamp to break a tie. Never pick a direction by row order.
        observations.delete(asOf);
        conflicts.add(asOf);
        continue;
      }
      const valueUsd = positive(row.open_interest_usd);
      // Preserve the contract count, but only publish a notional all rows agree on.
      if (!prior) observations.set(asOf, { asOf, value, valueUsd });
      else if (prior.valueUsd !== valueUsd) prior.valueUsd = null;
    }
    return observations.size ? observations : null;
  },
  20_000,
  minute,
);

export async function openInterest(symbol: string) {
  const contract = await matchContract(symbol);
  if (!contract) return null;
  return interestDigest(
    await samples(contract),
    contract,
    "Gate",
    "contracts",
    "https://www.gate.com/futures/USDT/" + contract,
  );
}

function interestDigest(
  data: Map<number, Observation> | null,
  contract: string,
  source: SpotSource,
  unit: string,
  sourceUrl: string,
) {
  if (!data) return null;
  const now = Date.now();
  const latest = data.get(Math.max(...data.keys()));
  if (!latest || now - latest.asOf > 10 * minute) return null;
  const change: Metric = { 5: null, 15: null, 60: null };
  const closedAt: Metric = { 5: null, 15: null, 60: null };
  for (const period of periods) {
    const span = period * minute;
    const end = Math.floor(now / span) * span;
    const next = data.get(end);
    const prior = data.get(end - span);
    if (!next || !prior) continue;
    const percent = (next.value / prior.value - 1) * 100;
    if (!Number.isFinite(percent)) continue;
    change[period] = percent;
    closedAt[period] = end;
  }
  return {
    ...latest,
    unit,
    contract,
    change,
    closedAt,
    source,
    sourceUrl,
  };
}

// Direct, unscaled perpetual contracts only. For ambiguous symbols, including
// exchange-specific 1000x denominations, keep the existing verified mapping.
const directPairs = new Set(
  TRACKED.filter((s) => s !== "SHIB" && s !== "PEPE" && venue(s) === "Binance"),
);

function openSamples(rows: unknown[], source: "Binance" | "Bybit", pair: string, cutoff: number) {
  const accepted = new Map<number, Observation>();
  const invalid = new Set<number>();
  // A Bybit linear response can include one-sided and two-sided counts. Never
  // compare the raw two-sided total to a single-sided reading across a change.
  for (const row of rows) {
    if (
      !isRow(row) ||
      (source === "Binance" ? row.symbol !== pair : row.symbol !== undefined && row.symbol !== pair)
    )
      continue;
    const asOf = marketNumber(row.timestamp);
    if (
      !Number.isSafeInteger(asOf) ||
      asOf <= 0 ||
      asOf % windowSize ||
      asOf > cutoff ||
      invalid.has(asOf)
    )
      continue;
    const raw = positive(source === "Binance" ? row.sumOpenInterest : row.openInterest);
    // Use a single field across all rows. A conflicting second measure
    // invalidates this timestamp and any duplicate of it.
    if (source === "Bybit" && row.singleOpenInterest !== undefined) {
      const single = positive(row.singleOpenInterest);
      if (!raw || !single || Math.abs(2 * single - raw) > raw * 1e-8) {
        invalid.add(asOf);
        accepted.delete(asOf);
        continue;
      }
    }
    const value = source === "Binance" ? raw : raw ? raw / 2 : null;
    if (!value || !Number.isFinite(value)) continue;
    const valueUsd = source === "Binance" ? positive(row.sumOpenInterestValue) : null;
    const old = accepted.get(asOf);
    if (old && old.value !== value) {
      invalid.add(asOf);
      accepted.delete(asOf);
    } else if (!old) accepted.set(asOf, { value, asOf, valueUsd });
    else if (old.valueUsd !== valueUsd) old.valueUsd = null;
  }
  return accepted.size ? accepted : null;
}

const binanceHistory = shared(
  async (symbol: string) => {
    const pair = symbol + "USDT";
    const before = Date.now();
    const { body, updated } = await read(
      "https://fapi.binance.com/futures/data/openInterestHist?symbol=" + pair + "&period=5m&limit=30",
    );
    if (!Array.isArray(body) || !updated) return null;
    return openSamples(body, "Binance", pair, Math.min(before, updated));
  },
  45000,
  windowSize,
);

const bybitHistory = shared(
  async (symbol: string) => {
    const pair = symbol + "USDT";
    const before = Date.now();
    const host = "api.bytick.com";
    const { body, updated } = await read(
      "https://" +
        host +
        "/v5/market/open-interest?category=linear&symbol=" +
        pair +
        "&intervalTime=5min&limit=30",
    );
    if (!isRow(body)) return null;
    if (body.retCode === 10006 || body.retCode === 10429) cooldown.set(host, Date.now() + 60000);
    if (
      body.retCode !== 0 ||
      !isRow(body.result) ||
      body.result.category !== "linear" ||
      body.result.symbol !== pair ||
      !Array.isArray(body.result.list)
    )
      return null;
    const server = marketNumber(body.time);
    if (!Number.isSafeInteger(server) || server <= 0 || server > Date.now() + 5000) return null;
    return openSamples(body.result.list, "Bybit", pair, Math.min(before, updated ?? server, server));
  },
  45000,
  windowSize,
);

type Reading = NonNullable<Awaited<ReturnType<typeof openInterest>>>;
function coverage(row: Reading, selected?: Period) {
  const now = Date.now();
  return (selected ? [selected] : periods).filter(
    (p) => row.closedAt[p] === Math.floor(now / (p * minute)) * p * minute,
  ).length;
}

const preferred = shared(
  async (key: string) => {
    const [symbol, minutes] = key.split("/");
    const selected = periods.find((p) => p === Number(minutes));
    const pair = symbol + "USDT";
    const loaders: Array<() => Promise<Reading | null>> = [
      async () =>
        interestDigest(
          await binanceHistory(symbol),
          pair,
          "Binance",
          symbol,
          "https://www.binance.com/en/futures/" + pair,
        ),
    ];
    if (listed(symbol, "Bybit"))
      loaders.push(async () =>
        interestDigest(
          await bybitHistory(symbol),
          pair,
          "Bybit",
          symbol,
          "https://www.bybit.com/trade/usdt/" + pair,
        ),
      );
    loaders.push(() => openInterest(symbol));
    // Choose one venue for every timeframe. A very slow primary cannot hold
    // a complete backup indefinitely. Equal coverage favors provider order.
    return priorityFeed(
      loaders,
      (rows) => {
        let best: Reading | null = null,
          score = -1;
        for (const row of rows) {
          if (!row) continue;
          const n = coverage(row, selected);
          if (n > score) {
            best = row;
            score = n;
          }
        }
        return best;
      },
      (row) => coverage(row, selected) === (selected ? 1 : periods.length),
      350,
      4400,
    );
  },
  30000,
  windowSize,
);

export async function preferredInterest(symbol: string, selected?: Period) {
  return directPairs.has(symbol) ? preferred(symbol + "/" + (selected ?? "all")) : openInterest(symbol);
}
