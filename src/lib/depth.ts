export type DepthBook = {
  symbol: string;
  time: number; // UTC milliseconds, receipt time when an exchange omits its timestamp
  bids: [number, number][];
  asks: [number, number][];
};

export type DepthStatus = "connecting" | "live" | "delayed" | "offline";
type Venue = "Binance" | "Gate";
type Row = Record<string, unknown>;

function row(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function decimal(value: unknown) {
  if (typeof value === "number") return value;
  return typeof value === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
}

function levels(input: unknown, direction: 1 | -1) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) return null;
  const depth: DepthBook["bids"] = [];
  for (const pair of input) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const price = decimal(pair[0]);
    const quantity = decimal(pair[1]);
    if (!(price > 0 && quantity > 0 && Number.isFinite(price * quantity))) return null;
    depth.push([price, quantity]);
  }
  depth.sort((a, b) => direction * (a[0] - b[0]));
  if (depth.some(([price], i) => i > 0 && price === depth[i - 1][0])) return null;
  return depth;
}

const expiry = 12_000;
export function depthStatus(
  book: DepthBook | null,
  streamed: boolean,
  started: number,
  now: number,
): DepthStatus {
  if (!book) return now - started < 5000 ? "connecting" : "offline";
  const age = now - book.time;
  if (age >= expiry || age < -5000) return "offline";
  return streamed && age < 3000 ? "live" : "delayed";
}

// Reject the entire snapshot if a side is malformed. Dropping a bad row could
// silently change the best price, spread and every downstream imbalance metric.
export function readDepthBook(symbol: string, body: unknown, now: number): DepthBook | null {
  if (!row(body) || body.symbol !== symbol || !symbol) return null;
  const time = decimal(body.time);
  if (!Number.isSafeInteger(time) || time <= 0 || time > now + 5000 || now - time >= expiry) return null;
  const bids = levels(body.bids, -1);
  const asks = levels(body.asks, 1);
  if (!bids || !asks || bids[0][0] >= asks[0][0]) return null;
  return { symbol, time, bids, asks };
}

export function depthSnapshot(
  venue: Venue,
  symbol: string,
  body: unknown,
  asOf: number,
  now: number,
): DepthBook | null {
  if (!row(body)) return null;
  const time = venue === "Gate" ? body.current : asOf;
  return readDepthBook(symbol, { symbol, time, bids: body.bids, asks: body.asks }, now);
}

// Both subscriptions send complete top-20 snapshots. Never apply incremental
// depth deltas or interpret acknowledgements as a fresh book.
export function depthMessage(venue: Venue, symbol: string, data: unknown, now: number) {
  if (!row(data) || data.error != null) return null;
  if (venue === "Binance" && data.s !== undefined && data.s !== symbol + "USDT") return null;
  let book = data;
  let time: unknown = now;
  if (venue === "Gate") {
    if (data.channel !== "spot.order_book" || data.event !== "update" || !row(data.result)) return null;
    book = data.result;
    if (book.s !== symbol + "_USDT" || String(book.l) !== "20") return null;
    time = book.t ?? data.time_ms;
  }
  const version = decimal(book.lastUpdateId);
  if (!Number.isSafeInteger(version) || version < 0) return null;
  const parsed = readDepthBook(symbol, { symbol, time, bids: book.bids, asks: book.asks }, now);
  return parsed ? { version, book: parsed } : null;
}
