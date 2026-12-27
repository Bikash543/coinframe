import { exchangeGet } from "../../../lib/exchangeHttp.mjs";
import {
  parseContractStats,
  parseFunding,
  parseFundingHistory,
  type DerivativesSnapshot,
} from "@/lib/derivatives";
import { isRow, marketSnapshotTime, SYMBOLS, TRACKED } from "@/lib/market";
import { derivativeOverview, maxBiasAge } from "@/lib/derivativeBias";
import { matchContract } from "@/lib/signalSources";

const base = "https://api.gateio.ws/api/v4/futures/usdt/";
const minute = 60_000;
const nextMinute = (now: number) => now - (now % minute) + minute;
const starts: number[] = [];
let cooldown = 0;

async function read(path: string) {
  const now = Date.now();
  // Leave room for other Gate readers on this server under the public IP limit.
  while (starts.length && starts[0] <= now - 10_000) starts.shift();
  if (now < cooldown || starts.length >= 90) return null;
  starts.push(now);
  const response = await exchangeGet(base + path, 6000);
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const retry = response.headers.get("retry-after");
    if (retry || [418, 429, 403, 451].includes(response.status)) {
      const delay =
        retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? "") - Date.now();
      cooldown = Math.max(
        cooldown,
        Date.now() + Math.max(5000, Number.isFinite(delay) ? delay : minute),
      );
    }
    return null;
  }
  const asOf = marketSnapshotTime(response.headers);
  const body: unknown = await response.json();
  return { body, asOf, requestedAt: now };
}

// Only matched contracts and the overview key enter these caches. Share each
// pending request independently so a failed resource cannot mask the others.
function shared<T>(
  load: (contract: string) => Promise<T | null>,
  expires: (value: T, started: number) => number,
) {
  const entries = new Map<string, { started: number; until: number; data: Promise<T | null> }>();
  function get(contract: string, since = 0) {
    const now = Date.now();
    const prior = entries.get(contract);
    if (prior && prior.started >= since && prior.until > now) return prior.data;
    for (const [key, cached] of entries) {
      if (cached.until <= now) entries.delete(key);
    }
    const entry = { started: now, until: Infinity, data: load(contract).catch(() => null) };
    entries.set(contract, entry);
    entry.data.then((result) => {
      const until =
        result === null
          ? Math.min(now + 15_000, nextMinute(now), cooldown > now ? cooldown : Infinity)
          : expires(result, now);
      entry.until = Math.min(entry.until, until);
    });
    return entry.data;
  }
  get.expireAt = (contract: string, deadline: number) => {
    const entry = entries.get(contract);
    if (entry) entry.until = Math.min(entry.until, deadline);
  };
  return get;
}

function contractRows(body: unknown, contract: string) {
  return Array.isArray(body)
    ? body.filter((row) => isRow(row) && (row.contract === undefined || row.contract === contract))
    : [];
}

const getStats = shared(
  async (contract) => {
    const result = await read("contract_stats?contract=" + contract + "&interval=1m&limit=300");
    if (!result || result.asOf === null) return null;
    // A provisional row may arrive just after the close. Both the request
    // and the exchange snapshot must postdate the end of the minute.
    const through = Math.min(result.requestedAt, result.asOf);
    const points = parseContractStats(contractRows(result.body, contract), through);
    const latest = points.at(-1);
    return latest && Date.now() - latest.time <= maxBiasAge ? points : null;
  },
  (points, now) => Math.min(now + 15_000, nextMinute(now), points[points.length - 1].time + maxBiasAge),
);

const getFunding = shared(
  async (contract) => {
    const result = await read("contracts/" + contract);
    if (!result || result.asOf === null) return null;
    const quote = parseFunding(result.body, contract, result.asOf, Date.now());
    return quote && quote.next > quote.asOf ? quote : null;
  },
  (quote, now) => Math.min(now + 15_000, quote.next, quote.asOf + minute),
);

const getHistory = shared(
  async (contract) => {
    const result = await read("funding_rate?contract=" + contract + "&limit=30");
    if (!result) return null;
    const through = Math.min(result.requestedAt, result.asOf ?? Infinity);
    const history = parseFundingHistory(contractRows(result.body, contract), through);
    return history.length ? history : null;
  },
  (_, now) => now + 5 * minute,
);

// Share one sample across viewers and all three windows. Reuse any single-coin
// request already running, and allow a slow contract to drop out of this sample.
async function loadOverview() {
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
  const overview = derivativeOverview(data, TRACKED, Date.now());
  return overview.windows.some((w) => w.stats) ? overview : null;
}

const getOverview = shared(loadOverview, (overview, now) => {
  // A full sample cannot gain another completed minute before the next
  // boundary. Let incomplete or delayed samples recover on an earlier retry.
  const boundary = nextMinute(now);
  const complete = overview.windows.every(
    (w) => w.through === boundary - minute && w.stats?.count === TRACKED.length,
  );
  return complete ? boundary : Math.min(now + 15_000, boundary);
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
    const started = Date.now();
    const quoteRequest = getFunding(contract, started - (started % minute));
    const historyRequest = quoteOnly ? null : getHistory(contract);
    const [funding, points, history] = await Promise.all([
      quoteRequest,
      quoteOnly ? null : getStats(contract),
      quoteRequest.then((quote) => {
        if (!quote) return historyRequest;
        // A late, expired quote may never have set the settlement deadline.
        // Reuse history only if its request began in the current funding cycle.
        const settled = quote.next - Math.round(quote.intervalHours * 3_600_000);
        const current =
          historyRequest && settled <= Math.min(quote.asOf, Date.now())
            ? getHistory(contract, settled)
            : historyRequest;
        getHistory.expireAt(contract, quote.next);
        return current;
      }),
    ]);
    const now = Date.now();
    // Never carry a cached estimate past settlement or show stale minutes as live.
    if (funding && funding.next > now && now - funding.asOf <= minute) snapshot.funding = funding;
    if (points?.length && now - points[points.length - 1].time <= maxBiasAge)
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
