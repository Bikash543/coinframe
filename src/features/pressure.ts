import type { Trade } from "@/lib/market";

export type PressureRow = {
  symbol: string;
  signal: "Buying" | "Selling" | "Neutral";
  buy: number;
  buyCount: number;
  prev: number;
  diff: number;
  total: number;
  time: number;
};

const latestCount = 20;
const sampleCount = 100;
const maxDate = 8_640_000_000_000_000;

type MarketSample = { fills: Trade[]; byId: Map<string, Trade> };

function fillId(id: unknown) {
  return typeof id === "string" ? id.trim() : Number.isSafeInteger(id) ? String(id) : "";
}

// The live tape arrives newest first. Only overlapping batches need insertion
// into the middle of a sample. Keep the first valid copy on timestamp ties.
function addFill({ fills, byId }: MarketSample, trade: Trade, id: string) {
  const previous = byId.get(id);
  if (previous) {
    if (previous.time >= trade.time) return;
    fills.splice(fills.indexOf(previous), 1);
  } else if (fills.length === sampleCount) {
    byId.delete(fillId(fills[sampleCount - 1].id));
    fills.pop();
  }
  byId.set(id, trade);
  if (!fills.length || trade.time <= fills[fills.length - 1].time) {
    fills.push(trade);
    return;
  }
  let low = 0;
  let high = fills.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (fills[mid].time >= trade.time) low = mid + 1;
    else high = mid;
  }
  fills.splice(low, 0, trade);
}

function sample(group: Trade[]): PressureRow | null {
  let total = 0,
    bought = 0,
    buyCount = 0,
    priorTotal = 0,
    priorBought = 0;
  for (let i = 0; i < sampleCount; i++) {
    const t = group[i];
    const value = t.price * t.qty;
    if (i < latestCount) {
      total += value;
      if (t.side === "buy") {
        bought += value;
        buyCount++;
      }
    } else {
      priorTotal += value;
      if (t.side === "buy") priorBought += value;
    }
  }
  if (!Number.isFinite(total) || !Number.isFinite(priorTotal)) return null;
  const buy = 100 * (bought / total);
  const prev = 100 * (priorBought / priorTotal);
  return {
    symbol: group[0].symbol,
    signal: "Neutral",
    buy,
    buyCount,
    prev,
    diff: buy - prev,
    total,
    time: group[0].time,
  };
}

export function pressureRows(
  trades: Trade[],
  pair: string,
  core: ReadonlySet<string>,
  threshold: number,
  now: number,
): PressureRow[] {
  if (!Number.isSafeInteger(now) || now <= 0 || now > maxDate) return [];
  const oldest = now - 15 * 60_000;
  const newest = Math.min(now + 5000, maxDate);
  const bySymbol = new Map<string, MarketSample>();
  for (const t of trades) {
    if (!t || (pair ? t.symbol !== pair : !core.has(t.symbol))) continue;
    const time = t.time;
    if (!Number.isSafeInteger(time) || time <= 0 || time < oldest || time > newest) continue;
    let group = bySymbol.get(t.symbol);
    // A busy market can fill its own quota without ending the scan for quieter pairs.
    if (group?.fills.length === sampleCount && time <= group.fills[sampleCount - 1].time) continue;
    if (
      !Number.isFinite(t.price) ||
      !Number.isFinite(t.qty) ||
      t.price <= 0 ||
      t.qty <= 0 ||
      (t.side !== "buy" && t.side !== "sell")
    )
      continue;
    const value = t.price * t.qty;
    if (!Number.isFinite(value) || value <= 0) continue;
    const id = fillId(t.id);
    if (!id) continue;
    if (!group) {
      group = { fills: [], byId: new Map() };
      bySymbol.set(t.symbol, group);
    }
    addFill(group, t, id);
  }

  const rows: PressureRow[] = [];
  // A computed 15-point move can land a few floating-point units below 15.
  const epsilon = 1e-9;
  for (const { fills } of bySymbol.values()) {
    if (fills.length < sampleCount || now - fills[0].time > 90_000) continue;
    const row = sample(fills);
    if (!row) continue;
    if (row.buy >= threshold - epsilon && row.diff >= 15 - epsilon) row.signal = "Buying";
    else if (row.buy <= 100 - threshold + epsilon && row.diff <= -15 + epsilon) row.signal = "Selling";
    rows.push(row);
  }
  return rows.sort(
    (a, b) =>
      Number(b.signal !== "Neutral") - Number(a.signal !== "Neutral") ||
      Math.abs(b.diff) - Math.abs(a.diff),
  );
}

export function pressureSummary(rows: PressureRow[]) {
  let buying = 0,
    selling = 0;
  let strongest: PressureRow | undefined;
  let largest = 0;
  for (const row of rows) {
    if (row.signal === "Neutral") continue;
    if (row.signal === "Buying") buying++;
    else selling++;
    // Rank flags by absolute net taker value, so a tiny one-sided print doesn't win on share alone.
    const net = row.total * Math.abs((2 * row.buy) / 100 - 1);
    if (net > largest) {
      strongest = row;
      largest = net;
    }
  }
  const neutral = rows.length - buying - selling;
  const state = !rows.length
    ? "Waiting"
    : !strongest
      ? "Neutral"
      : buying === selling
        ? "Mixed"
        : buying > selling
          ? "Buying"
          : "Selling";
  return { state, buying, selling, neutral, strongest };
}
