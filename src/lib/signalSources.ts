import { isRow, venue } from "./market";

const gate = "https://api.gateio.ws/api/v4/futures/usdt/";
const coinLore = "https://api.coinlore.net/api/v2/";
const minute = 60_000;
const periods = [5, 15, 60] as const;
type Period = (typeof periods)[number];
type Metric = Record<Period, number | null>;
type Observation = { asOf: number; value: number; valueUsd: number | null };

// Only known application symbols or the two catalog keys can enter these
// caches. Multiple viewers share the same pending request within the server.
function shared<T>(load: (key: string) => Promise<T | null>, ttl: number) {
  const cache = new Map<string, { until: number; result: Promise<T | null> }>();
  return (key: string) => {
    const now = Date.now();
    const prior = cache.get(key);
    if (prior && prior.until > now) return prior.result;
    const entry = { until: now + ttl, result: load(key).catch(() => null) };
    cache.set(key, entry);
    entry.result.then((data) => {
      if (data === null) entry.until = Math.min(entry.until, Date.now() + 30_000);
    });
    return entry.result;
  };
}

const cooldown = new Map<string, number>();
async function read(url: string) {
  const host = new URL(url).hostname;
  if ((cooldown.get(host) ?? 0) > Date.now()) throw Error("Provider cooldown");
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6500) });
  if (response.status === 429 || response.status === 418) {
    const delay = Number(response.headers.get("retry-after")) || 60;
    cooldown.set(host, Date.now() + Math.max(5, delay) * 1000);
  }
  if (!response.ok) throw Error("Provider unavailable");
  const body: unknown = await response.json();
  const updated = Date.parse(response.headers.get("last-modified") || response.headers.get("date") || "");
  return { body, updated };
}

function positive(input: unknown) {
  const value = Number(input);
  return Number.isFinite(value) && value > 0 ? value : null;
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
  const usdtAsOf = Date.parse(String(top.body.meta.synced_at));
  const asOf = Math.min(btcAsOf, usdtAsOf);
  if (
    !total ||
    !bitcoin ||
    !tetherCap ||
    !Number.isFinite(asOf) ||
    Math.abs(btcAsOf - usdtAsOf) > 10 * minute ||
    asOf > Date.now() + minute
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
  return contracts;
}, 5 * minute);

const getReferencePrices = shared(async () => {
  const { body } = await read("https://data-api.binance.vision/api/v3/ticker/price");
  if (!Array.isArray(body)) return null;
  const prices = new Map<string, number>();
  for (const item of body) {
    const price = positive(item?.price);
    if (price && typeof item?.symbol === "string") prices.set(item.symbol, price);
  }
  return prices;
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
const samples = shared(async (contract: string) => {
  const path = "contract_stats?contract=" + contract + "&interval=1m&limit=125";
  const { body } = await read(gate + path);
  if (!Array.isArray(body)) return null;
  const observations = new Map<number, Observation>();
  for (const row of body) {
    const value = positive(row?.open_interest);
    const asOf = Number(row?.time) * 1000 + minute;
    if (!value || !Number.isSafeInteger(asOf) || asOf % minute !== 0 || asOf > Date.now()) continue;
    observations.set(asOf, { asOf, value, valueUsd: positive(row.open_interest_usd) });
  }
  return observations.size ? observations : null;
}, 20_000);

export async function openInterest(symbol: string) {
  const contract = await matchContract(symbol);
  if (!contract) return null;
  const data = await samples(contract);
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
    change[period] = (next.value / prior.value - 1) * 100;
    closedAt[period] = end;
  }
  return {
    ...latest,
    unit: "contracts",
    contract,
    change,
    closedAt,
    source: "Gate",
    sourceUrl: "https://www.gate.com/futures/USDT/" + contract,
  };
}
