export type DerivativePoint = {
  time: number; // UTC milliseconds at the end of a completed Gate minute
  longs: number | null;
  shorts: number | null;
  ratio: number | null;
  topRatio: number | null;
  oi: number | null;
  mark?: number;
  buySize?: number; // Long and short taker sizes are contract counts.
  sellSize?: number;
};

export type FundingRecord = { time: number; rate: number };

export type DerivativesSnapshot = {
  symbol: string;
  contract: string | null;
  funding: {
    rate: number; // fraction for the current funding interval
    next: number;
    intervalHours: number;
    mark: number | null;
    index: number | null;
    asOf: number;
  } | null;
  points: DerivativePoint[];
  fundingHistory: FundingRecord[];
};

const minute = 60_000;
type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Gate uses both JSON numbers and decimal strings. Do not coerce missing values to zero.
function decimal(input: unknown) {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  if (typeof input !== "string" || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(input)) return null;
  const value = Number(input);
  return Number.isFinite(value) ? value : null;
}

function nonnegative(input: unknown) {
  const value = decimal(input);
  return value !== null && value >= 0 ? value : null;
}

function milliseconds(input: unknown) {
  const seconds = decimal(input);
  return seconds !== null && seconds > 0 && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : null;
}

// In REST contract_stats, lsr_taker measures aggressive trading activity. Account
// ratios use the user counts, or lsr_account on older responses without counts.
function accountRatio(longs: unknown, shorts: unknown, ratio: unknown) {
  if (longs === undefined && shorts === undefined) return nonnegative(ratio);
  const a = nonnegative(longs);
  const b = nonnegative(shorts);
  if (a === null || !b || !Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
  return a / b;
}

export function parseContractStats(body: unknown, now: number): DerivativePoint[] {
  if (!Array.isArray(body) || !Number.isFinite(now)) return [];
  const points = new Map<number, DerivativePoint>();
  const conflicts = new Set<number>();
  const fields = ["longs", "shorts", "ratio", "topRatio", "oi", "mark", "buySize", "sellSize"] as const;
  for (const item of body) {
    if (!row(item)) continue;
    const open = milliseconds(item.time);
    if (!open || open % minute !== 0) continue;
    const time = open + minute;
    if (time > now || now - time >= 300 * minute || conflicts.has(time)) continue;
    // Only quote-currency notionals are compatible across USDT contracts.
    const longs = nonnegative(item.long_liq_usd_new ?? item.long_liq_usd);
    const shorts = nonnegative(item.short_liq_usd_new ?? item.short_liq_usd);
    const ratio = accountRatio(item.long_users, item.short_users, item.lsr_account);
    const topRatio = accountRatio(item.top_long_account, item.top_short_account, item.top_lsr_account);
    const oi = nonnegative(item.open_interest_usd);
    if ([longs, shorts, ratio, topRatio, oi].every((value) => value === null)) continue;
    const mark = nonnegative(item.mark_price);
    const buySize = nonnegative(item.long_taker_size);
    const sellSize = nonnegative(item.short_taker_size);
    const point: DerivativePoint = { time, longs, shorts, ratio, topRatio, oi };
    if (mark) point.mark = mark;
    if (buySize !== null && sellSize !== null) {
      point.buySize = buySize;
      point.sellSize = sellSize;
    }
    // Compare normalized values. Without a revision timestamp, conflicting
    // copies leave a gap regardless of row order or subsequent repeats.
    const prior = points.get(time);
    if (!prior) points.set(time, point);
    else if (fields.some((key) => prior[key] !== point[key])) {
      points.delete(time);
      conflicts.add(time);
    }
  }
  const sorted = [...points.values()].sort((a, b) => a.time - b.time);
  const latest = sorted.at(-1);
  return latest && now - latest.time <= 5 * minute ? sorted : [];
}

export function parseFunding(
  body: unknown,
  contract: string,
  asOf: number,
  now: number,
): DerivativesSnapshot["funding"] {
  if (
    !row(body) ||
    body.name !== contract ||
    body.status !== "trading" ||
    body.type !== "direct" ||
    body.in_delisting ||
    body.is_pre_market ||
    body.contract_type ||
    !Number.isFinite(asOf) ||
    !Number.isFinite(now) ||
    asOf > now + 5000 ||
    now - asOf > minute
  )
    return null;

  const rate = decimal(body.funding_rate);
  const next = milliseconds(body.funding_next_apply);
  const interval = decimal(body.funding_interval);
  if (
    rate === null ||
    !interval ||
    !Number.isSafeInteger(interval) ||
    interval < 0 ||
    interval > 86_400 ||
    !next ||
    next <= now ||
    next > asOf + interval * 1000 + 5000
  )
    return null;

  return {
    rate,
    next,
    intervalHours: interval / 3600,
    mark: nonnegative(body.mark_price) || null,
    index: nonnegative(body.index_price) || null,
    asOf,
  };
}

export function parseFundingHistory(body: unknown, now: number): FundingRecord[] {
  if (!Array.isArray(body) || !Number.isFinite(now)) return [];
  const history = new Map<number, FundingRecord>();
  for (const item of body) {
    if (!row(item)) continue;
    const time = milliseconds(item.t);
    const rate = decimal(item.r);
    if (time && time <= now && rate !== null) history.set(time, { time, rate });
  }
  return [...history.values()].sort((a, b) => a.time - b.time).slice(-30);
}
