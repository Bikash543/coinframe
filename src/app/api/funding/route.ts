import { exchangeGet } from "../../../lib/exchangeHttp.mjs";
import { isRow, SYMBOLS, venue } from "@/lib/market";
import { publicFeedCache } from "@/lib/publicFeedCache";

const root = "https://fapi.binance.com/fapi/v1/";
const minute = 60_000;
const maxInterval = 8 * 60 * minute;
const limit = 100;
// Coinframe quantities are in spot units. These particular USD-M contracts
// quote 1,000 units. Spot bases already named 1000... need no conversion.
const thousands = new Set(["SHIB", "PEPE", "BONK", "FLOKI", "XEC", "LUNC"]);
const unsupported = new Error("No matching USDT perpetual");
const unavailable = new Error("Funding temporarily unavailable");
type Settlement = { time: number; rate: number; markPrice: number };
type Snapshot = {
  symbol: string;
  asOf: number;
  rate: number;
  nextFundingTime: number;
  history: Settlement[];
};

let cooldown = 0;
const requests: number[] = [];
const histories: number[] = [];
function take(starts: number[], now: number, period: number, capacity: number) {
  while (starts.length && starts[0] <= now - period) starts.shift();
  if (starts.length >= capacity) throw unavailable;
  starts.push(now);
}

async function read(contract: string, history = false): Promise<unknown> {
  const now = Date.now();
  if (now < cooldown) throw unavailable;
  // Reserve headroom under Binance's 500 history requests per five minutes per IP.
  if (history) take(histories, now, 5 * minute, 450);
  take(requests, now, minute, 900);
  const path = history
    ? "fundingRate?symbol=" + contract + "&limit=" + limit
    : "premiumIndex?symbol=" + contract;
  const response = await exchangeGet(root + path, 5000);
  if (
    response.status === 429 ||
    response.status === 418 ||
    response.status === 403 ||
    response.status === 451
  ) {
    const retry = response.headers.get("retry-after");
    const delay =
      Number(retry) * 1000 ||
      Date.parse(retry ?? "") - Date.now() ||
      (response.status === 429 ? minute : 5 * minute);
    cooldown = Math.max(cooldown, Date.now() + Math.max(5000, delay));
  }
  if (response.status === 400 && (await response.json())?.code === -1121) throw unsupported;
  if (!response.ok) {
    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
    throw unavailable;
  }
  return response.json();
}

function decimal(raw: unknown) {
  if (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw)))
    throw unavailable;
  return Number(raw);
}
function fraction(raw: unknown) {
  const value = decimal(raw);
  if (Math.abs(value) >= 1) throw unavailable;
  return value;
}
function timestamp(raw: unknown) {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw <= 0) throw unavailable;
  return raw;
}

function settlements(data: unknown, contract: string, units: number, now: number) {
  if (!Array.isArray(data) || data.length > 200) throw unavailable;
  const rows: Settlement[] = [];
  for (const item of data.slice(-limit)) {
    if (
      !isRow(item) ||
      item.symbol !== contract ||
      (item.rateType !== undefined && item.rateType !== "Regular")
    )
      throw unavailable;
    const time = timestamp(item.fundingTime);
    const rate = fraction(item.fundingRate);
    const markPrice = decimal(item.markPrice) / units;
    const prior = rows.at(-1);
    // Never substitute today's mark for a missing settlement or skip a bad row.
    if (
      markPrice <= 0 ||
      time > now ||
      now - time > 35 * 24 * 60 * minute ||
      (prior && (time <= prior.time || time - prior.time > maxInterval + 5000))
    )
      throw unavailable;
    rows.push({ time, rate, markPrice });
  }
  return rows;
}

const settled = new Map<string, { until: number; next: number; history: Settlement[] }>();
async function load(symbol: string): Promise<Snapshot> {
  const units = thousands.has(symbol) ? 1000 : 1;
  const contract = (units === 1000 ? "1000" : "") + symbol + "USDT";
  const body = await read(contract);
  if (!isRow(body) || body.symbol !== contract || decimal(body.markPrice) <= 0) throw unavailable;
  const asOf = timestamp(body.time);
  const rate = fraction(body.lastFundingRate);
  const nextFundingTime = timestamp(body.nextFundingTime);
  const now = Date.now();
  if (
    asOf > now + 5000 ||
    now - asOf > minute ||
    nextFundingTime <= Math.max(asOf, now) ||
    nextFundingTime - asOf > maxInterval + 5000
  )
    throw unavailable;

  const prior = settled.get(symbol);
  const reuse = prior && prior.until > now && prior.next === nextFundingTime;
  const history = reuse
    ? prior.history
    : settlements(await read(contract, true), contract, units, Date.now());
  const latest = history.at(-1);
  // A schedule can roll over before the new settlement has been published.
  // Retry rather than caching the old list under the new funding time.
  if (
    !latest ||
    latest.time >= nextFundingTime ||
    nextFundingTime - latest.time > maxInterval + 5000 ||
    (prior && prior.next <= now && latest.time < prior.next)
  )
    throw unavailable;
  if (!reuse)
    settled.set(symbol, {
      until: Math.min(nextFundingTime, now + 5 * minute),
      next: nextFundingTime,
      history,
    });
  return { symbol, asOf, rate, nextFundingTime, history };
}

const cache = new Map<string, { until: number; task: Promise<Snapshot> }>();
function snapshot(symbol: string) {
  const prior = cache.get(symbol);
  if (prior && prior.until > Date.now()) return prior.task;
  const entry = { until: Infinity, task: load(symbol) };
  cache.set(symbol, entry);
  entry.task.then(
    (data) => {
      entry.until = Math.min(Date.now() + 20_000, data.asOf + minute, data.nextFundingTime);
    },
    (error) => {
      entry.until = Date.now() + (error === unsupported ? 10 * minute : 5000);
    },
  );
  return entry.task;
}

function fail(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol")?.toUpperCase();
  if (!symbol || params.size !== 1 || !SYMBOLS.includes(symbol))
    return fail("Unknown market symbol", 400);
  // A ticker on another exchange can identify an unrelated asset.
  if (venue(symbol) !== "Binance") return fail(unsupported.message, 404);
  try {
    const data = await snapshot(symbol);
    const deadline = Math.min(data.nextFundingTime, data.asOf + minute);
    if (deadline <= Date.now()) throw unavailable;
    return Response.json(data, { headers: publicFeedCache(10, deadline) });
  } catch (error) {
    return error === unsupported ? fail(unsupported.message, 404) : fail(unavailable.message, 503);
  }
}
