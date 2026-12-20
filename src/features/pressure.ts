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

function sample(group: Trade[]): PressureRow {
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
  if (!Number.isFinite(now) || now <= 0) return [];
  // Snapshot and stream messages can overlap at a reconnect. Count each fill once per market.
  const bySymbol = new Map<string, Map<string, Trade>>();
  for (const t of trades) {
    if (pair ? t.symbol !== pair : !core.has(t.symbol)) continue;
    const group = bySymbol.get(t.symbol) ?? new Map<string, Trade>();
    if (!t.id || group.has(t.id)) continue;
    if (
      !Number.isFinite(t.time) ||
      t.time > now + 5000 ||
      now - t.time > 15 * 60_000 ||
      !(t.qty > 0 && t.price > 0) ||
      !Number.isFinite(t.price * t.qty) ||
      (t.side !== "buy" && t.side !== "sell")
    )
      continue;
    group.set(t.id, t);
    if (group.size === 1) bySymbol.set(t.symbol, group);
  }

  const rows: PressureRow[] = [];
  // A computed 15-point move can land a few floating-point units below 15.
  const epsilon = 1e-9;
  for (const trades of bySymbol.values()) {
    if (trades.size < sampleCount) continue;
    const group = [...trades.values()].sort((a, b) => b.time - a.time);
    if (now - group[0].time > 90_000) continue;
    const row = sample(group);
    if (![row.total, row.buy, row.prev].every(Number.isFinite)) continue;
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
