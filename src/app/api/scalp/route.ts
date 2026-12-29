import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { exchangeGet } from "@/lib/exchangeHttp.mjs";
import { priorityFeed } from "@/lib/priorityFeed.mjs";
import { listed, venue, SPOT_SOURCES, type Candle, type SpotSource } from "@/lib/market";
import { publicFeedCache } from "@/lib/publicFeedCache";
import { advanceWindow, reconciliationIntervals, verifiedTail } from "@/lib/signalWindow";
import {
  selectRatio,
  settledRadarPage,
  radarRefreshMs,
  PAGE_SIZE,
  RANK_TTL,
  parseUniverse,
  type CapSource,
  type RadarBatch,
  type RadarRow,
  type RadarVariant,
  type Ranked,
  type Universe,
} from "@/lib/scalpRanks";
import {
  scanScalp,
  studyFor,
  STEP,
  SCALP_MODEL,
  touched,
  validBar,
  pricePlan,
  type ScalpPlan,
  type Evidence,
  type RadarRatio,
} from "@/lib/scalp";
import evidence from "@/lib/scalpEvidence.json";
import { candles } from "../markets/feed";

const length = STEP * 1000;
type Manifest = Record<string, Evidence & { sha256: string }>;
function archive(symbol: string, ratio: RadarRatio = 2) {
  const report = (ratio === 3 ? evidence.three : evidence.report) as unknown as Manifest;
  if (evidence.model !== SCALP_MODEL || !Object.hasOwn(report, symbol)) return null;
  const file = report[symbol];
  return file?.ratio === ratio ? file : null;
}

function variant(symbol: string, plan: ScalpPlan, exchange: SpotSource, current: Candle): RadarVariant {
  const saved = archive(symbol, plan.ratio);
  const study = saved ? studyFor(plan, exchange, saved) : null;
  return {
    plan,
    study,
    ...(plan.selection.qualifies && saved
      ? { selectedStudy: studyFor(plan, exchange, saved, "selective") }
      : {}),
    ...(plan.focused && saved ? { broader: studyFor(plan, exchange, saved, "all") } : {}),
    outcome: touched(plan, current)?.outcome ?? null,
  };
}

async function loadRanks(source: CapSource) {
  const url =
    source === "CoinLore"
      ? "https://api.coinlore.net/api/v2/tickers/?start=0&limit=50"
      : "https://api.coinpaprika.com/v1/tickers?limit=50";
  const response = await exchangeGet(url, 3800);
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  return parseUniverse(await response.json(), source, Date.now());
}

type RankCache = { until: number; task: Promise<Universe | null> };
let cache: RankCache | undefined;
function ranks() {
  const now = Date.now();
  if (cache && cache.until > now) return cache.task;
  const task = priorityFeed<Universe>(
    [() => loadRanks("CoinLore"), () => loadRanks("CoinPaprika")],
    (all) => all[0] ?? all[1] ?? null,
    () => true,
    950,
    4900,
  );
  const item = { until: now + 6000, task };
  cache = item;
  void task.then((value) => {
    item.until = value
      ? Math.min(value.asOf + RANK_TTL, (Math.floor(now / length) + 1) * length)
      : Date.now() + 10000;
  });
  return task;
}

type ScanHistory = { time: number; fullAt: number; bars: Candle[] };
const histories = new Map<string, ScanHistory>();
async function observe(
  asset: Ranked,
  exchange: SpotSource,
  time: number,
  fresh = false,
): Promise<RadarRow | null> {
  const observation = { fresh, maxAgeMs: fresh ? 8000 : 15000 };
  const { symbol } = asset;
  const key = exchange + ":" + symbol;
  const previous = histories.get(key);
  const end = time * 1000;
  const rolling =
    previous &&
    previous.time <= time &&
    time - previous.time <= STEP &&
    time - previous.fullAt < STEP * reconciliationIntervals;
  let rows = await candles(symbol, 5, rolling ? 4 : 120, exchange, observation);
  if (!rows.length) return null;
  let bars: Candle[] | undefined;
  if (rolling) {
    if (previous.time === time) {
      // Check the most recent closed bars for corrections on every live refresh.
      const overlap = rows.slice(0, -1);
      if (
        overlap.length === 3 &&
        overlap.every((row, i) => {
          const a = previous.bars[previous.bars.length - 3 + i];
          return (
            row.closed === true &&
            row.time === a.time &&
            row.open === a.open &&
            row.high === a.high &&
            row.low === a.low &&
            row.close === a.close &&
            row.volume === a.volume
          );
        })
      )
        bars = previous.bars;
    } else bars = advanceWindow(previous.bars, rows, end, length);
  }
  const incremental = !!bars;
  if (!bars) {
    if (rolling) rows = await candles(symbol, 5, 120, exchange, observation);
    bars = verifiedTail(rows, end, length);
  }
  const current = rows.at(-1);
  if (
    !bars ||
    !current ||
    current.time !== time ||
    !current.streamAsOf ||
    current.streamAsOf < end ||
    current.closed !== false ||
    !validBar(current) ||
    !current.volume ||
    Math.abs(current.close / asset.price - 1) > 0.08 ||
    Date.now() >= end + length
  )
    return null;
  const read = scanScalp(bars, time, current.open);
  if (!read) return null;
  histories.set(key, { time, fullAt: incremental && previous ? previous.fullAt : time, bars });
  const saved = archive(symbol);
  const primary = read.plan && variant(symbol, read.plan, exchange, current);
  const three = read.plan && variant(symbol, pricePlan(read.plan, 3), exchange, current);
  return {
    asset,
    exchange,
    read,
    study: primary?.study ?? null,
    selectedStudy: primary?.selectedStudy,
    broader: primary?.broader,
    ...(three ? { three } : {}),
    reason: read.reason,
    archiveEnd: saved?.end ?? null,
    archiveStart: saved?.start ?? null,
    outcome: primary?.outcome ?? null,
    last: current.close,
    observedAt: current.streamAsOf,
  };
}

function missing(asset: Ranked, reason: string): RadarRow {
  return {
    asset,
    read: null,
    reason,
    exchange: null,
    archiveEnd: null,
    archiveStart: null,
    study: null,
    outcome: null,
    last: null,
  };
}
async function scan(asset: Ranked, time: number) {
  if (asset.excluded) return missing(asset, asset.excluded);
  // Only the venue used by the paper wallet can supply executable prices.
  // Keep Bybit ahead of other backups for Binance markets.
  const primary = venue(asset.symbol);
  const venues = [primary, ...SPOT_SOURCES.filter((v) => v !== primary && listed(asset.symbol, v))];
  const value = await priorityFeed<RadarRow>(
    venues.map((exchange) => () => observe(asset, exchange, time)),
    (all) => all.find((row) => !!row) ?? null,
    () => true,
    1150,
    5700,
  );
  return value ?? missing(asset, "Waiting for verified candles");
}

const pages = new Map<number, { key: string; expires: number; task: Promise<RadarBatch> }>();
function pageData(universe: Universe, page: number, time: number, snapshot: string) {
  const key = snapshot + "/" + time + "/" + universe.asOf;
  const saved = pages.get(page);
  if (saved && saved.key === key && saved.expires > Date.now()) return saved.task;
  const issued = Date.now();
  const end = (time + STEP) * 1000;
  const assets = universe.assets.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  // A closed-bar decision without a setup remains valid for this interval.
  // Recheck every live setup, provisional market and backup quote.
  const prior = saved?.key === key ? saved.task : undefined;
  const task = Promise.resolve(prior)
    .catch(() => undefined)
    .then((previous) =>
      Promise.all(
        assets.map((asset, i) => {
          const done = previous?.rows[i];
          if (
            done?.asset.id === asset.id &&
            done.read &&
            !done.read.plan &&
            done.exchange === venue(asset.symbol)
          )
            return done;
          return scan(asset, time);
        }),
      ),
    )
    .then((rows) => ({
      page,
      rows,
      time,
      snapshot,
      issued,
      source: universe.source,
      asOf: universe.asOf,
    }));
  const item = { key, expires: Math.min(end, issued + 15000), task };
  pages.set(page, item);
  void task.then(
    (batch) => {
      item.expires = settledRadarPage(batch.rows, venue)
        ? end : Math.min(end, batch.issued + radarRefreshMs(batch));
    },
    () => {
      item.expires = 0;
    },
  );
  return task;
}

function problem(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const view = query.get("view") ?? "scan";
  const raw = query.get("page") ?? "0";
  const symbol = query.get("market") ?? "";
  const reward = query.get("rr") ?? "2";
  if (reward !== "2" && reward !== "3") return problem("Choose a 1:2 or 1:3 reward.", 400);
  const ratio = reward === "3" ? 3 : 2;
  if (
    !["ranks", "history", "scan", "check"].includes(view) ||
    !/^[0-4]$/.test(raw) ||
    ((view === "history" || view === "check") && !/^[A-Z0-9]{1,20}$/.test(symbol))
  )
    return problem("Invalid request", 400);
  const universe = await ranks().catch(() => null);
  if (!universe || Date.now() >= universe.asOf + RANK_TTL)
    return problem("No fresh top 50 ranking. Try again shortly.", 503);
  const time = STEP * Math.floor(Date.now() / length);
  const deadline = Math.min((time + STEP) * 1000, universe.asOf + RANK_TTL);
  const snapshot = createHash("sha256")
    .update(universe.source + ":" + universe.assets.map((x) => x.id).join(","))
    .digest("hex")
    .slice(0, 16);
  if (view === "ranks") {
    const assets = universe.assets.map((a) => ({
      ...a,
      excluded: a.excluded ?? (archive(a.symbol) ? null : "No five-minute archive"),
    }));
    return Response.json({ ...universe, assets, snapshot }, { headers: publicFeedCache(120, deadline) });
  }
  if (view === "check") {
    const asset = universe.assets.find((a) => a.symbol === symbol && !a.excluded);
    if (!asset) return problem("This market is no longer eligible.", 404);
    const verified = await observe(asset, venue(symbol), time, true).catch(() => null);
    const row = verified ? selectRatio(verified, ratio) : null;
    if (
      Date.now() >= deadline ||
      !row?.read?.plan ||
      row.outcome ||
      !row.observedAt ||
      Date.now() - row.observedAt > 8000
    )
      return problem(
        "This signal expired, reached an exit or cannot be verified. Refresh the radar.",
        409,
      );
    return Response.json(
      { row, checkedAt: row.observedAt },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  if (view === "history") {
    // Never read a user-specified filename without both an eligible live rank and a verified manifest entry.
    const match = universe.assets.find((a) => a.symbol === symbol && !a.excluded);
    const saved = match && archive(symbol, ratio);
    if (!match || !saved) return problem("No replay in the current top 50.", 404);
    try {
      const bytes = await readFile(
        join(process.cwd(), "history", "scalp", match.symbol + (ratio === 3 ? "-3r" : "") + ".json.gz"),
      );
      if (createHash("sha256").update(bytes).digest("hex") !== saved.sha256)
        throw Error("Archive changed");
      const trades = gunzipSync(bytes, { maxOutputLength: 2 * 1024 * 1024 }).toString("utf8");
      if (Date.now() >= deadline) return problem("Ranks are refreshing.", 503);
      return new Response(
        '{"symbol":' +
          JSON.stringify(symbol) +
          ',"snapshot":"' +
          snapshot +
          '","archive":' +
          JSON.stringify({
            start: saved.start,
            end: saved.end,
            bars: saved.bars,
            source: saved.source,
            ratio: saved.ratio,
          }) +
          ',"trades":' +
          trades +
          "}",
        { headers: { ...publicFeedCache(300, deadline), "Content-Type": "application/json" } },
      );
    } catch {
      return problem("Replay file unavailable.", 503);
    }
  }
  const batch = await pageData(universe, Number(raw), time, snapshot);
  if (Date.now() >= deadline) return problem("Candle closed. Refreshing the scan.", 503);
  const ready = settledRadarPage(batch.rows, venue);
  return Response.json(batch, {
    headers: publicFeedCache(
      ready ? 300 : 10,
      ready ? deadline : Math.min(deadline, batch.issued + radarRefreshMs(batch)),
    ),
  });
}
