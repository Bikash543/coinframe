import type { Trade } from "./market";

// Published React snapshots are immutable. Remember their quota without
// retaining old tapes or rebuilding an ID set for every unchanged row.
const published = new WeakMap<Trade[], number>();

function newestFirst(rows: Trade[]): Trade[] {
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].time > rows[i - 1].time) return rows.slice().sort((a, b) => b.time - a.time);
  }
  return rows;
}

// The newest copy of each exchange ID spends a slot in its market's quota.
export function mergeTrades(previous: Trade[], fresh: Trade[], count: number): Trade[] {
  if (count <= 0) return [];
  const priorLimit = published.get(previous);
  if (!fresh.length && priorLimit !== undefined && priorLimit <= count) return previous;
  const history = priorLimit === undefined ? newestFirst(previous) : previous;
  const incoming = newestFirst(fresh);
  const seen = new Set<string>();
  const perPair = new Map<string, number>();
  const result: Trade[] = [];
  let i = 0;
  let j = 0;

  while (i < history.length || j < incoming.length) {
    // Once the incoming batch runs out, published rows are unique among
    // themselves. They only need checking against IDs already merged.
    const remember = priorLimit === undefined || j < incoming.length;
    // Match a stable sort of fresh followed by previous, including time ties.
    const trade =
      j < incoming.length && (i === history.length || incoming[j].time >= history[i].time)
        ? incoming[j++]
        : history[i++];
    const used = perPair.get(trade.symbol) ?? 0;
    if (used >= count || seen.has(trade.id)) continue;
    if (remember) seen.add(trade.id);
    perPair.set(trade.symbol, used + 1);
    result.push(trade);
  }

  if (result.length === previous.length && result.every((row, k) => row === previous[k]))
    return previous;
  published.set(result, count);
  return result;
}

export const whaleMinimums = [10_000, 25_000, 50_000, 100_000, 500_000, 1_000_000] as const;
export const whaleLimit = 100;

// Retain the union of the newest 100 qualifying fills per market at each
// selectable minimum. Busy small trades must not evict rarer large prints.
export function mergeWhaleTrades(previous: Trade[], fresh: Trade[], now: number): Trade[] {
  const rows = mergeTrades(previous, fresh, Infinity);
  const counts = new Map<string, Uint8Array>();
  const kept: Trade[] = [];
  for (const row of rows) {
    if (row.time < now - 900_000) break;
    const value = row.qty * row.price;
    if (!Number.isFinite(value) || value < whaleMinimums[0]) continue;
    let used = counts.get(row.symbol);
    if (!used) counts.set(row.symbol, (used = new Uint8Array(whaleMinimums.length)));
    let retain = false;
    for (let i = 0; i < whaleMinimums.length && value >= whaleMinimums[i]; i++) {
      if (used[i] < whaleLimit) {
        used[i]++;
        retain = true;
      }
    }
    if (retain) kept.push(row);
  }
  if (kept.length === previous.length && kept.every((row, k) => row === previous[k])) return previous;
  published.set(kept, Infinity);
  return kept;
}
