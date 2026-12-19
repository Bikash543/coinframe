import { publicFeedCache } from "@/lib/publicFeedCache";
import { SYMBOLS } from "@/lib/market";
import { matchContract, openInterest } from "@/lib/signalSources";
import { spotConditions, confirmInterest, type SignalMatch } from "@/features/signals";
import { candles } from "../../markets/feed";

type Interval = 5 | 15 | 60;
type Result = {
  matches: SignalMatch[];
  skipped: number;
  delayed: number;
  checked: number;
  end: number;
  total: number;
  next: number | null;
};
const pages = new Map<string, { until: number; data: Promise<Result> }>();
const size = 25;

// Keep one page of work small. Only a candidate requires a contract history.
async function scan(interval: Interval, page: number, end: number) {
  const batch = SYMBOLS.slice(page * size, (page + 1) * size);
  const matches: SignalMatch[] = [];
  let skipped = 0;
  let delayed = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < batch.length) {
      const symbol = batch[cursor++];
      try {
        if (!(await matchContract(symbol))) {
          skipped++;
          continue;
        }
        const spot = spotConditions(await candles(symbol, interval, 120), interval, end);
        if (spot.state === "Unavailable") {
          skipped++;
          continue;
        }
        if (spot.state === "Wait") continue;
        const oi = await openInterest(symbol);
        const change = oi?.closedAt[interval] === end ? oi.change[interval] : null;
        if (change === null || !Number.isFinite(change)) {
          delayed++;
          skipped++;
          continue;
        }
        const result = confirmInterest(spot, change);
        if (
          (result.state === "Long bias" || result.state === "Short bias") &&
          result.closedAt === end &&
          result.priceChange !== null &&
          result.volumeRatio !== null &&
          result.rsi !== null
        ) {
          matches.push({
            symbol,
            side: result.state === "Long bias" ? "Bullish" : "Bearish",
            priceChange: result.priceChange,
            oiChange: change,
            volumeRatio: result.volumeRatio,
            rsi: result.rsi,
          });
        }
      } catch {
        skipped++;
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  const checked = page * size + batch.length;
  return {
    matches,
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
  if (!entry || entry.until <= now) {
    // Recheck unavailable histories after the exchanges publish a fresh close.
    const pending = { until: end + span, data: scan(interval, page, end) };
    pending.data
      .then((result) => {
        if (result.delayed || result.skipped === size)
          pending.until = Math.min(end + span, Date.now() + 35000);
      })
      .catch(() => {
        pending.until = 0;
      });
    entry = pending;
    pages.set(key, entry);
  }
  const data = await entry.data;
  // Do not replay an old scan across a close or delay an incomplete page's retry.
  return Response.json(data, { headers: publicFeedCache(30, Math.min(entry.until, data.end + span)) });
}
