import {
  parseContractStats,
  parseFunding,
  parseFundingHistory,
  type DerivativesSnapshot,
} from "@/lib/derivatives";
import { SYMBOLS, TRACKED } from "@/lib/market";
import { derivativeOverview, maxBiasAge } from "@/lib/derivativeBias";
import { matchContract } from "@/lib/signalSources";

const base = "https://api.gateio.ws/api/v4/futures/usdt/";
const starts: number[] = [];
let cooldown = 0;

async function read(path: string) {
  const now = Date.now();
  // Leave room for other Gate readers on this server under the public IP limit.
  while (starts.length && starts[0] <= now - 10_000) starts.shift();
  if (now < cooldown || starts.length >= 90) return null;
  starts.push(now);
  const response = await fetch(base + path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (response.status === 429 || response.status === 418) {
    const retry = response.headers.get("retry-after");
    const delay = Number(retry) * 1000 || Date.parse(retry ?? "") - Date.now() || 60_000;
    cooldown = Math.max(cooldown, Date.now() + Math.max(5000, delay));
  }
  if (!response.ok) return null;
  const asOf = Date.parse(response.headers.get("date") ?? "");
  const body: unknown = await response.json();
  return { body, asOf };
}

// Cache parsed results and share in-flight work per matched contract. Failures
// in one resource leave the other two available and can retry on the next poll.
function shared<T>(ttl: number, load: (contract: string) => Promise<T | null>) {
  const entries = new Map<string, { until: number; data: Promise<T | null> }>();
  return (contract: string) => {
    const now = Date.now();
    const prior = entries.get(contract);
    if (prior && prior.until > now) return prior.data;
    const entry = { until: now + ttl, data: load(contract).catch(() => null) };
    entries.set(contract, entry);
    entry.data.then((result) => {
      if (result === null) entry.until = Math.min(entry.until, Date.now() + 15_000);
    });
    return entry.data;
  };
}

const getStats = shared(15_000, async (contract) => {
  const result = await read("contract_stats?contract=" + contract + "&interval=1m&limit=300");
  return result && parseContractStats(result.body, Date.now());
});

const getFunding = shared(15_000, async (contract) => {
  const result = await read("contracts/" + contract);
  return result && parseFunding(result.body, contract, result.asOf, Date.now());
});

const getHistory = shared(300_000, async (contract) => {
  const result = await read("funding_rate?contract=" + contract + "&limit=30");
  const history = result && parseFundingHistory(result.body, Date.now());
  return history?.length ? history : null;
});

// Share one sample across viewers and all three windows. Reuse any single-coin
// request already running, and allow a slow contract to drop out of this sample.
const getOverview = shared(30_000, async () => {
  const data: { symbol: string; points: DerivativesSnapshot["points"] }[] = [];
  const deadline = AbortSignal.timeout(12500);
  let cursor = 0;
  async function collect() {
    while (cursor < TRACKED.length && !deadline.aborted) {
      const symbol = TRACKED[cursor++];
      const contract = await matchContract(symbol).catch(() => null);
      if (!contract || deadline.aborted) continue;
      const points = await getStats(contract);
      if (points?.length && !deadline.aborted) data.push({ symbol, points });
    }
  }
  await Promise.race([
    Promise.all(Array.from({ length: 6 }, collect)),
    new Promise<void>((done) => deadline.addEventListener("abort", () => done(), { once: true })),
  ]);
  if (!data.length) return null;
  return derivativeOverview(data, TRACKED, Date.now());
});

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.get("view") === "overall") {
    const overview = await getOverview("core");
    if (!overview)
      return Response.json(
        { error: "No recent derivatives data." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    const now = Date.now();
    const windows = overview.windows.map((w) =>
      now - w.through <= maxBiasAge ? w : { ...w, stats: null },
    );
    return Response.json({ ...overview, windows }, { headers: { "Cache-Control": "no-store" } });
  }
  const symbol = (params.get("symbol") ?? "BTC").toUpperCase();
  if (!SYMBOLS.includes(symbol)) {
    return Response.json({ error: "Unknown market symbol" }, { status: 400 });
  }
  const contract = await matchContract(symbol).catch(() => null);
  const snapshot: DerivativesSnapshot = {
    symbol,
    contract,
    funding: null,
    points: [],
    fundingHistory: [],
  };
  if (contract) {
    const quoteOnly = params.get("view") === "funding";
    const [funding, points, history] = await Promise.all([
      getFunding(contract),
      quoteOnly ? null : getStats(contract),
      quoteOnly ? null : getHistory(contract),
    ]);
    const now = Date.now();
    // Never carry a cached estimate past settlement or show stale minutes as live.
    if (funding && funding.next > now && now - funding.asOf <= 60_000) snapshot.funding = funding;
    if (points?.length && now - points[points.length - 1].time <= 300_000)
      snapshot.points = points.map(({ time, longs, shorts, ratio, topRatio, oi }) => ({
        time,
        longs,
        shorts,
        ratio,
        topRatio,
        oi,
      }));
    snapshot.fundingHistory = history ?? [];
  }
  return Response.json(snapshot, { headers: { "Cache-Control": "no-store" } });
}
