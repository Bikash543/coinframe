import { publicFeedCache } from "@/lib/publicFeedCache";
import { SYMBOLS } from "@/lib/market";
import { matchContract, openInterest } from "@/lib/signalSources";
import { spotConditions, scanRow, type SignalMatch } from "@/features/signals";
import { candles } from "../../markets/feed";

type Interval = 5 | 15 | 60;
type Result = {
  matches: SignalMatch[];
  skipped: number;
  missingInterest: number;
  delayed: number;
  checked: number;
  end: number;
  total: number;
  next: number | null;
};
const pages = new Map<string, { end: number; until: number; data: Promise<Result> }>();
const size = 25;

// Keep one page of work small. Only a candidate requires a contract history.
async function scan(interval: Interval, page: number, end: number) {
  const batch = SYMBOLS.slice(page * size, (page + 1) * size);
  const matches: SignalMatch[] = [];
  let skipped = 0;
  let missingInterest = 0;
  let delayed = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < batch.length) {
      const symbol = batch[cursor++];
      try {
        const bars = await candles(symbol, interval, 120);
        const spot = spotConditions(bars, interval, end);
        if (spot.state === "Unavailable") {
          // Late closes can settle on retry. Insufficient trading history,
          // malformed bars and missing contracts should not trigger polling.
          const latest = bars.at(-1)?.time === end / 1000 ? bars.at(-2) : bars.at(-1);
          if (!latest || latest.closed === false || latest.time < end / 1000 - interval * 60) delayed++;
          skipped++;
          continue;
        }
        if (spot.state === "Wait" && !spot.rangeEvent) continue;
        const contract = await matchContract(symbol).catch(() => null);
        const oi = contract ? await openInterest(symbol).catch(() => null) : null;
        const change = oi?.closedAt[interval] === end ? oi.change[interval] : null;
        if (change === null || !Number.isFinite(change)) {
          if (contract) delayed++;
          if (spot.state !== "Wait") missingInterest++;
        }
        const rows = scanRow(symbol, spot, change, end);
        if (rows) matches.push(...rows);
      } catch {
        delayed++;
        skipped++;
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  // matchContract uses shared catalogs. If even the benchmark is missing
  // during a page-wide outage, allow the catalogs to recover before retrying.
  if (missingInterest && !delayed && !(await matchContract("BTC"))) delayed = missingInterest;
  const checked = page * size + batch.length;
  return {
    matches,
    missingInterest,
    skipped,
    delayed,
    checked,
    end,
    total: SYMBOLS.length,
    next: checked < SYMBOLS.length ? page + 1 : null,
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
    // Recheck unavailable histories after the exchanges publish a fresh close.
    const pending = { end, until: end + span, data: scan(interval, page, end) };
    pending.data
      .then((result) => {
        if (result.delayed) pending.until = Math.min(end + span, Date.now() + 35000);
      })
      .catch(() => {
        pending.until = 0;
      });
    entry = pending;
    pages.set(key, entry);
  }
  const data = await entry.data;
  // The exchange requests may themselves have crossed a candle boundary.
  if (Math.floor(Date.now() / span) * span !== data.end) {
    return Response.json(
      { error: "A new candle closed. Restart the scan." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(data, { headers: publicFeedCache(30, entry.until) });
}
