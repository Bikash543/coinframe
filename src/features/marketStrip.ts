import type { Ticker } from "@/lib/market";
import { freshQuotes } from "./marketTiles";

export const spotSymbols = ["BTC", "ETH", "SOL", "XRP"];

const hour = 3_600_000;
// Only complete, closed hourly bars can be shared by Landing and Overview.
// Reuse lives for one UTC hour in this tab. Live quotes always restart.
const finishedLines = new WeakMap<Document,{endTime:number;lines:Lines}>();
type Lines = Partial<Record<string, { prices: number[]; endTime: number }>>;
type SparkResponse = {
  sparks?: Record<string, unknown>;
  opens?: Record<string, unknown>;
  endTime?: number;
};
type Snapshot = {
  quotes: Ticker[];
  lines: Lines | null;
  updating: boolean;
  offline: boolean;
};

export const initialSnapshot: Snapshot = { quotes: [], lines: null, updating: true, offline: false };

function validPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function hourlyLines(data: SparkResponse | null, endTime: number) {
  const lines: Lines = {};
  if (data?.endTime !== endTime) return lines;
  for (const symbol of spotSymbols) {
    const closes = data.sparks?.[symbol];
    const open = data.opens?.[symbol];
    if (validPrice(open) && Array.isArray(closes) && closes.length === 24 && closes.every(validPrice))
      lines[symbol] = { prices: [open, ...closes], endTime };
  }
  return lines;
}

export function spotRange(quote?: Ticker) {
  return quote &&
    Number.isFinite(quote.low) &&
    Number.isFinite(quote.high) &&
    quote.low > 0 &&
    quote.low <= quote.price &&
    quote.price <= quote.high
    ? quote
    : null;
}

async function read(path: string, signal: AbortSignal) {
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 12_000);
  try {
    const response = await fetch(path, { signal: request.signal });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}

type LivePrices=(symbols:string[],signal:AbortSignal,report:(row:Ticker)=>void)=>void;
export function startMarketStrip(report: (snapshot: Snapshot) => void,
 { chartsOnly = false,live }: {chartsOnly?:boolean;live?:LivePrices} = {}) {
  let liveBuffer = new Map<string,Ticker>();
  let frame=0;
  function capture(q:Ticker) {
    if(q.asOf <= (liveBuffer.get(q.symbol)?.asOf??0))return;
    liveBuffer.set(q.symbol,q);
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      publish({quotes:combine(snapshot.quotes),updating:false});
    });
  }
  function combine(rows:Ticker[]) {
    if(!liveBuffer.size)return rows;
    const map=new Map(rows.map(q=>[q.symbol,q]));
    for(const q of liveBuffer.values()){
      const seen=map.get(q.symbol);
      if(Date.now()-q.asOf<10000 && (seen?.source!=="Binance" || seen.asOf<q.asOf))map.set(q.symbol,q);
    }
    return [...map.values()];
  }
  let snapshot = initialSnapshot;
  let active: AbortController | undefined;
  let pricesTimer: ReturnType<typeof setTimeout>;
  let linesTimer: ReturnType<typeof setTimeout>;
  let linesExpiry: ReturnType<typeof setTimeout>;
  let expiry: ReturnType<typeof setTimeout>;

  function publish(patch: Partial<Snapshot>) {
    clearTimeout(expiry);
    const now = Date.now();
    const previous = freshQuotes(snapshot.quotes, now);
    // A delayed snapshot can arrive from an older cache. Only retain a newer
    // price if this response still contains a valid row for that same market.
    const quotes = patch.quotes
      ? freshQuotes(patch.quotes, now).map(
          (q) => previous.find((old) => old.symbol === q.symbol && old.asOf > q.asOf && (old.source===q.source || (old.source==="Binance" && now-old.asOf<10000 && q.source!=="Binance"))) ?? q,
        )
      : previous;
    snapshot = { ...snapshot, ...patch, quotes };
    report(snapshot);
    if (quotes.length) {
      // Wake just past the inclusive 90s freshness limit, even during a slow request.
      const oldest = Math.min(...quotes.map((q) => q.asOf));
      expiry = setTimeout(() => publish({}), oldest + 90_001 - now);
    }
  }

  async function prices(signal: AbortSignal) {
    if(live && spotSymbols.every(s=>Date.now()-(liveBuffer.get(s)?.asOf??0)<6500)) {
      pricesTimer=setTimeout(()=>prices(signal),4000);
      return;
    }
    const data = await read("/api/markets?kind=featured", signal);
    if (signal.aborted) return;
    const rows: Ticker[] = Array.isArray(data?.tickers) ? data.tickers : [];
    const quotes = rows.filter((q) => spotSymbols.includes(q?.symbol) && Number.isSafeInteger(q.asOf));
    publish({ quotes:combine(quotes), updating: false });
    pricesTimer = setTimeout(() => prices(signal), live?6000:20_000);
  }

  async function charts(signal: AbortSignal) {
    const saved=finishedLines.get(document);
    const nowHour=Math.floor(Date.now()/hour)*hour;
    const cached=saved?.endTime===nowHour?saved.lines:undefined;
    const data = cached ? null : await read("/api/markets/sparks", signal);
    if (signal.aborted) return;
    const now = Date.now();
    const endTime = Math.floor(now / hour) * hour;
    const lines = (cached && endTime===nowHour) ? cached : hourlyLines(data, endTime);
    if(!cached && spotSymbols.every((symbol)=>lines[symbol]))
      finishedLines.set(document,{endTime,lines});
    publish({ lines, updating: !chartsOnly && snapshot.updating });
    const complete = spotSymbols.every((symbol) => lines[symbol]);
    // A partial retry could still be in flight at the hour. Expire the
    // previous window independently, even if that request hasn't finished.
    clearTimeout(linesExpiry);
    const untilNextHour = endTime + hour - now;
    linesExpiry = setTimeout(() => publish({ lines: null }), untilNextHour);
    linesTimer = setTimeout(
      () => charts(signal),
      complete ? untilNextHour : Math.min(untilNextHour, 20_000),
    );
  }

  function pause() {
    active?.abort();
    if(frame)cancelAnimationFrame(frame);
    frame=0;
    liveBuffer=new Map();
    clearTimeout(pricesTimer);
    clearTimeout(linesTimer);
    clearTimeout(linesExpiry);
    clearTimeout(expiry);
  }
  function refresh() {
    pause();
    if (document.hidden) return;
    if (navigator.onLine === false) {
      publish({ quotes: [], lines: {}, updating: false, offline: true });
      return;
    }
    active = new AbortController();
    publish({ lines: null, updating: true, offline: false });
    // The overview already receives quotes from the dashboard feed.
    if (!chartsOnly) {
      void prices(active.signal);
      live?.(spotSymbols,active.signal,capture);
    }
    void charts(active.signal);
  }

  pricesTimer = setTimeout(refresh, 0);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("online", refresh);
  window.addEventListener("offline", refresh);
  return {
    refresh() {
      finishedLines.delete(document);
      refresh();
    },
    stop() {
      pause();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    },
  };
}
