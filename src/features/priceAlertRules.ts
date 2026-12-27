import type { Ticker } from "@/lib/market";
import { movedToGate } from "../lib/spotCatalog.mjs";
import assets from "../lib/assets.json" with { type: "json" };

type Quote = Pick<Ticker, "symbol" | "asOf" | "price" | "source">;
const primaryVenues = new Map(assets.map(({ symbol, venue }) => [symbol, movedToGate.has(symbol) ? "Gate" : venue]));
export type Rule = { symbol: string; above: boolean; target: number };
// Keep waiting true while pending so older tabs also require a reset before a hit.
export type Active = Rule & { since: number; waiting: boolean; pending?: true };
export type Hit = Rule & { time: number; price: number };
export type AlertBook = { active: Active[]; history: Hit[] };
export const maxActive = 50;
const maxHistory = 100;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const validTime = (v: unknown): v is number => positive(v) && Number.isSafeInteger(v) && v <= 8.64e15;
export const keyFor = (owner: string | null) => "coinframe.price-alerts.v1." + (owner || "guest");
export const ruleId = (r: Rule) => [r.symbol, r.above, r.target].join(":");

export function fresh(q: Quote | undefined, now: number): q is Quote {
  if (!q || !validTime(now) || !positive(q.price) || !validTime(q.asOf)) return false;
  const venue = primaryVenues.get(q.symbol);
  // The original primary feed omits source. Display feeds can carry other venues.
  return (
    venue !== undefined &&
    (q.source === undefined || q.source === venue) &&
    now - q.asOf <= 30_000 &&
    q.asOf - now <= 5_000
  );
}
export function parseTarget(text: string) {
  const value = Number(text.trim());
  return /^(?:\d+(?:\.\d{0,18})?|\.\d{1,18})$/.test(text.trim()) && positive(value) ? value : null;
}
export const reached = (rule: Rule, price: number) =>
  rule.above ? price >= rule.target : price <= rule.target;

export function readAlerts(raw: string | null, symbols: ReadonlySet<string>): AlertBook {
  const active: Active[] = [];
  const history: Hit[] = [];
  if (!raw) return { active, history };
  const valid = (r: Rule) =>
    r && symbols.has(r.symbol) && typeof r.above === "boolean" && positive(r.target);
  try {
    const input = JSON.parse(raw);
    const seen = new Set<string>();
    if (Array.isArray(input?.active))
      for (const row of input.active) {
        if (active.length === maxActive) break;
        if (
          !valid(row) ||
          !validTime(row.since) ||
          typeof row.waiting !== "boolean" ||
          (row.pending !== undefined && (row.pending !== true || !row.waiting)) ||
          seen.has(ruleId(row))
        )
          continue;
        const { symbol, above, target, since, waiting } = row;
        seen.add(ruleId(row));
        const restored: Active = { symbol, above, target, since, waiting };
        if (row.pending) restored.pending = true;
        active.push(restored);
      }
    if (Array.isArray(input?.history))
      for (const row of input.history) {
        if (history.length === maxHistory) break;
        if (!valid(row) || !validTime(row.time) || !positive(row.price) || !reached(row, row.price))
          continue;
        const { symbol, above, target, time, price } = row;
        history.push({ symbol, above, target, time, price });
      }
  } catch {
    /* Browser storage may be damaged or manually edited. */
  }
  return { active, history };
}

export function arm(book: AlertBook, rule: Rule, quote: Quote | undefined, now: number): AlertBook {
  if (
    !validTime(now) ||
    !primaryVenues.has(rule.symbol) ||
    typeof rule.above !== "boolean" ||
    (quote !== undefined && (!fresh(quote, now) || quote.symbol !== rule.symbol)) ||
    !positive(rule.target) ||
    book.active.length >= maxActive ||
    book.active.some((a) => ruleId(a) === ruleId(rule))
  )
    return book;
  const { symbol, target, above } = rule;
  const next: Active = quote
    ? { symbol, target, above, since: quote.asOf, waiting: reached(rule, quote.price) }
    : { symbol, target, above, since: now, waiting: true, pending: true };
  return { ...book, active: [next, ...book.active] };
}

// A rearmed alert on the triggered side must first return to the opposite side.
// Only state transitions write to storage, never every incoming quote.
export function evaluate(book: AlertBook, quotes: ReadonlyMap<string, Quote>, now: number) {
  let changed = false;
  const hits: Hit[] = [];
  const active: Active[] = [];
  for (const row of book.active) {
    const q = quotes.get(row.symbol);
    if (!fresh(q, now) || q.symbol !== row.symbol || q.asOf <= row.since) {
      active.push(row);
      continue;
    }
    const onTargetSide = reached(row, q.price);
    if (!row.pending && row.waiting === onTargetSide) {
      active.push(row);
      continue;
    }
    changed = true;
    if (row.pending || row.waiting) {
      // A first observation establishes the side. It cannot prove a crossing.
      const { symbol, target, above } = row;
      active.push({ symbol, target, above, since: q.asOf, waiting: onTargetSide });
    } else
      hits.push({
        symbol: row.symbol,
        above: row.above,
        target: row.target,
        price: q.price,
        time: q.asOf,
      });
  }
  return {
    next: changed ? { active, history: [...hits, ...book.history].slice(0, maxHistory) } : book,
    hits,
  };
}

export function targetDistance(target: number, spot: number) {
  const move = Math.abs((target / spot - 1) * 100);
  if (!positive(spot) || !positive(target) || !Number.isFinite(move)) return "Distance unavailable";
  if (target === spot) return "At target";
  return (
    (move < 0.01 ? "<0.01" : move.toFixed(2)) + "% " + (target > spot ? "above" : "below") + " spot"
  );
}
