import { publicFeedCache } from "@/lib/publicFeedCache";
import { SYMBOLS, SPOT_SOURCES, listed, venue, type Candle, type SpotSource } from "@/lib/market";
import { advanceWindow, reconciliationIntervals, verifiedTail } from "@/lib/signalWindow";
import { matchContract, preferredInterest } from "@/lib/signalSources";
import { spotConditions, scanRow, type SignalMatch } from "@/features/signals";
import { candles } from "../../markets/feed";

type Interval = 5 | 15 | 60;
type Gap = { symbol: string; reason: "price" | "latePrice" | "contract" | "lateInterest" };
type Result = {
  matches: SignalMatch[];
  gaps: Gap[];
  skipped: number;
  missingInterest: number;
  missingContracts: number;
  benchmarkMissing: boolean;
  delayed: number;
  checked: number;
  end: number;
  total: number;
  next: number | null;
};
type Spot = ReturnType<typeof spotConditions> & { spotSource?: SpotSource };
type ScanState = {
  result: Result;
  // Only retain a compact calculation for candidates still waiting for OI.
  // Response data stays separate from the shared confirmed history below.
  waiting: Map<string, Spot>;
};
type CachedPage = {
  end: number;
  until: number;
  retries: number;
  catalogAt: number | undefined;
  data: Promise<ScanState>;
  completed?: ScanState;
};
const pages = new Map<string, CachedPage>();
const size = 25;

// Keep only complete public spot histories. At most one record per market
// and timeframe, with a fresh full snapshot at least every 12 intervals.
type History = { end: number; snapshot: number; rows: Candle[] };
const histories = new Map<string, History>();
async function primaryHistory(symbol: string, interval: Interval, end: number) {
  const key = venue(symbol) + "/" + symbol + "/" + interval;
  const length = interval * 60_000;
  const saved = histories.get(key);
  if (saved && saved.end + length === end && end - saved.snapshot < reconciliationIntervals * length) {
    const tail = await candles(symbol, interval, 4);
    const rows = advanceWindow(saved.rows, tail, end, length);
    if (rows) {
      if (histories.get(key) === saved) histories.set(key, { ...saved, end, rows });
      return rows;
    }
    // Avoid a second request if this response already missed the scan.
    // A transport failure can still use a complete independent venue.
    if (Date.now() >= end + length) return [];
  }
  const full = await candles(symbol, interval, 120);
  const confirmed = verifiedTail(full, end, length);
  if (confirmed && Date.now() < end + length && (histories.get(key)?.end ?? 0) < end) {
    histories.set(key, { end, snapshot: end, rows: confirmed });
  }
  return full;
}

// Do not stitch histories together. A failed request can use another
// listed venue only if the full closed window passes the same checks.
// Thin histories and provisional closes keep their usual gap handling.
async function scanHistory(symbol: string, interval: Interval, end: number, expired: () => boolean) {
  const bars = await primaryHistory(symbol, interval, end).catch(() => []);
  if (bars.length) return { bars, spotSource: undefined };
  const length = interval * 60_000;
  for (const source of SPOT_SOURCES) {
    if (expired() || Date.now() >= end + length) break;
    if (source === venue(symbol) || !listed(symbol, source)) continue;
    const history = await candles(symbol, interval, 120, source).catch(() => []);
    const checked = verifiedTail(history, end, length);
    if (checked) return { bars: checked, spotSource: source };
  }
  return null;
}

// Keep one page of work small. Only a candidate requires a contract history.
async function scan(
  interval: Interval,
  page: number,
  end: number,
  previous?: ScanState,
): Promise<ScanState> {
  const marketPage = SYMBOLS.slice(page * size, (page + 1) * size);
  // A retry belongs to this exact interval, page and UTC close. Only a
  // delayed price needs another candle request. Confirmed matches stay put.
  const retry =
    previous && new Set(previous.result.gaps.filter((g) => g.reason !== "price").map((g) => g.symbol));
  const batch = retry ? marketPage.filter((symbol) => retry.has(symbol)) : marketPage;
  const matches = previous?.result.matches.filter((row) => !retry?.has(row.symbol)) ?? [];
  const gaps = previous?.result.gaps.filter((g) => !retry?.has(g.symbol)) ?? [];
  const waiting = new Map<string, Spot>();
  let cursor = 0;
  // Four waves of slow requests can exceed the browser's 30s limit. Stop
  // dispatching work and return completed rows without cancelling shared feeds.
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, 24_000);
  });
  async function worker() {
    while (!expired && cursor < batch.length) {
      const symbol = batch[cursor++];
      try {
        let spot = previous?.waiting.get(symbol);
        if (!spot) {
          const history = await Promise.race([scanHistory(symbol, interval, end, () => expired), timeout]);
          if (!history) {
            gaps.push({ symbol, reason: "latePrice" });
            continue;
          }
          const { bars, spotSource } = history;
          spot = { ...spotConditions(bars, interval, end), spotSource };
          if (spot.state === "Unavailable") {
            // Gaps in history and insufficient history won't settle on retry.
            const latest = bars.at(-1)?.time === end / 1000 ? bars.at(-2) : bars.at(-1);
            const late = !latest || latest.closed === false || latest.time < end / 1000 - interval * 60;
            gaps.push({ symbol, reason: late ? "latePrice" : "price" });
            continue;
          }
          if (spot.alertConflict || (spot.state === "Wait" && !spot.rangeEvent)) continue;
        }
        const oi = await Promise.race([preferredInterest(symbol, interval).catch(() => null), timeout]);
        const change = oi?.closedAt[interval] === end ? oi.change[interval] : null;
        const needsInterest = spot.state !== "Wait" && !spot.extended && !spot.rangeConflict;
        if (needsInterest && !Number.isFinite(change)) {
          const contract =
            oi || (!expired && (await Promise.race([matchContract(symbol).catch(() => null), timeout])));
          gaps.push({ symbol, reason: contract || expired ? "lateInterest" : "contract" });
          waiting.set(symbol, spot);
        }
        const rows = scanRow(symbol, spot, change, end);
        if (rows)
          matches.push(
            ...rows.map((row) => ({
              ...row,
              spotSource: spot.spotSource,
              oiSource: oi && row.oiChange !== null ? oi.source : undefined,
            })),
          );
      } catch {
        gaps.push({ symbol, reason: "latePrice" });
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  const missingContracts = gaps.filter((g) => g.reason === "contract").length;
  // An entirely empty catalog expires in 30s. A missing benchmark permits
  // short retries too, but a present benchmark never rules out a partial list.
  const benchmarkMissing =
    missingContracts > 0 &&
    !expired &&
    !(await Promise.race([matchContract("BTC").catch(() => null), timeout]));
  clearTimeout(timer);
  for (const symbol of batch.slice(cursor)) gaps.push({ symbol, reason: "latePrice" });
  const skipped = gaps.filter((g) => g.reason === "price" || g.reason === "latePrice").length;
  const checked = page * size + marketPage.length;
  return {
    waiting,
    result: {
      matches,
      gaps,
      missingInterest: gaps.length - skipped,
      missingContracts,
      benchmarkMissing,
      skipped,
      delayed: gaps.filter((g) => g.reason === "lateInterest" || g.reason === "latePrice").length,
      checked,
      end,
      total: SYMBOLS.length,
      next: checked < SYMBOLS.length ? page + 1 : null,
    },
  };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const interval = Number(params.get("interval") ?? "5"),
    page = Number(params.get("page") ?? "0");
  if (
    (interval !== 5 && interval !== 15 && interval !== 60) ||
    !Number.isInteger(page) ||
    page < 0 ||
    page * size >= SYMBOLS.length
  ) {
    return Response.json({ error: "Unsupported scan interval or page" }, { status: 400 });
  }
  const span = interval * 60000;
  const now = Date.now();
  const end = Math.floor(now / span) * span;
  const key = interval + "-" + page;
  let entry = pages.get(key);
  if (!entry || entry.end !== end || entry.until <= now) {
    const prior = entry?.end === end ? entry : undefined;
    const catalogDue = prior?.catalogAt !== undefined && prior.catalogAt <= now;
    const pending: CachedPage = {
      end,
      until: end + span,
      retries: (prior?.retries ?? 0) + (prior && !catalogDue ? 1 : 0),
      catalogAt: catalogDue ? Infinity : prior?.catalogAt,
      data: scan(interval, page, end, prior?.completed),
    };
    pending.data
      .then((state) => {
        pending.completed = state;
        const { result } = state;
        // A partial catalog can include BTC and still omit another market.
        // Allow one refresh after its 5m cache expires, independent of the
        // three short retries for delayed closes on the same page.
        if (result.missingContracts) {
          pending.catalogAt ??= Date.now() + 5 * 60_000;
          pending.until = Math.min(pending.until, pending.catalogAt);
        }
        if ((result.delayed || result.benchmarkMissing) && pending.retries < 3) {
          // A first request just after the close often beats the provider's
          // publication. Recheck incomplete markets sooner, then back off.
          // Keep the three-request budget and separate catalog deadline.
          const early = result.delayed > 0 && Date.now() - end < 60_000;
          const delay = early && pending.retries === 0 ? 12_000 :
            early && pending.retries === 1 ? 25_000 : 45_000;
          pending.until = Math.min(pending.until, Date.now() + delay);
        }
      })
      .catch(() => {
        pending.until = 0;
      });
    entry = pending;
    pages.set(key, entry);
  }
  const { result: data } = await entry.data;
  // The exchange requests may themselves have crossed a candle boundary.
  if (Math.floor(Date.now() / span) * span !== data.end) {
    return Response.json(
      { error: "A new candle closed. Restart the scan." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(
    { ...data, retryAt: entry.until < end + span ? entry.until : null },
    { headers: publicFeedCache(30, entry.until) },
  );
}
