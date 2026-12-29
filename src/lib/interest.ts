import { isRow, marketNumber, TRACKED, venue, type SpotSource } from "./market.ts";

// Shared by server-side scans and the browser's public Bybit fallback.
// Keep exchange clients, credentials and the server socket pool out of this module.
const minute = 60_000;
const windowSize = 5 * minute;
const periods = [5, 15, 60] as const;
type Period = (typeof periods)[number];
type Metric = Record<Period, number | null>;
export type Observation = { asOf: number; value: number; valueUsd: number | null };

function positive(input: unknown) {
  const value = marketNumber(input);
  return value > 0 ? value : null;
}

export function interestDigest(
  data: Map<number, Observation> | null,
  contract: string,
  source: SpotSource,
  unit: string,
  sourceUrl: string,
) {
  if (!data) return null;
  const now = Date.now();
  const latest = data.get(Math.max(...data.keys()));
  if (!latest || now - latest.asOf > 10 * minute) return null;
  const change: Metric = { 5: null, 15: null, 60: null };
  const closedAt: Metric = { 5: null, 15: null, 60: null };
  for (const period of periods) {
    const span = period * minute;
    const end = Math.floor(now / span) * span;
    const next = data.get(end);
    const prior = data.get(end - span);
    if (!next || !prior) continue;
    const percent = (next.value / prior.value - 1) * 100;
    if (!Number.isFinite(percent)) continue;
    change[period] = percent;
    closedAt[period] = end;
  }
  return {
    ...latest,
    unit,
    contract,
    change,
    closedAt,
    source,
    sourceUrl,
  };
}

// Direct, unscaled perpetual contracts only. For ambiguous symbols, including
// exchange-specific 1000x denominations, keep the existing verified mapping.
export const directPairs = new Set(
  TRACKED.filter((s) => s !== "SHIB" && s !== "PEPE" && venue(s) === "Binance"),
);

export function openSamples(rows: unknown[], source: "Binance" | "Bybit", pair: string, cutoff: number) {
  const accepted = new Map<number, Observation>();
  const invalid = new Set<number>();
  // A Bybit linear response can include one-sided and two-sided counts. Never
  // compare the raw two-sided total to a single-sided reading across a change.
  for (const row of rows) {
    if (
      !isRow(row) ||
      (source === "Binance" ? row.symbol !== pair : row.symbol !== undefined && row.symbol !== pair)
    )
      continue;
    const asOf = marketNumber(row.timestamp);
    if (!Number.isSafeInteger(asOf) || asOf <= 0 || asOf % windowSize || asOf > cutoff || invalid.has(asOf))
      continue;
    const raw = positive(source === "Binance" ? row.sumOpenInterest : row.openInterest);
    // Use a single field across all rows. A conflicting second measure
    // invalidates this timestamp and any duplicate of it.
    if (source === "Bybit" && row.singleOpenInterest !== undefined) {
      const single = positive(row.singleOpenInterest);
      if (!raw || !single || !consistentInterest(pair, raw, single)) {
        invalid.add(asOf);
        accepted.delete(asOf);
        continue;
      }
    }
    const value = source === "Binance" ? raw : raw ? raw / 2 : null;
    if (!value || !Number.isFinite(value)) continue;
    const valueUsd = source === "Binance" ? positive(row.sumOpenInterestValue) : null;
    const old = accepted.get(asOf);
    if (old && old.value !== value) {
      invalid.add(asOf);
      accepted.delete(asOf);
    } else if (!old) accepted.set(asOf, { value, asOf, valueUsd });
    else if (old.valueUsd !== valueUsd) old.valueUsd = null;
  }
  return accepted.size ? accepted : null;
}

export function bybitSamples(body: unknown, pair: string, before: number, updated?: number | null) {
  if (
    !isRow(body) ||
    body.retCode !== 0 ||
    !isRow(body.result) ||
    body.result.category !== "linear" ||
    body.result.symbol !== pair ||
    !Array.isArray(body.result.list)
  )
    return null;
  const server = marketNumber(body.time);
  if (!Number.isSafeInteger(server) || server <= 0 || server > Date.now() + 5000) return null;
  return openSamples(body.result.list, "Bybit", pair, Math.min(before, updated ?? server, server));
}

// Bybit rounds the single-side reading to the contract's quantity step.
// Checked against /v5/market/instruments-info (linear USDT, 2026-12-29).
// Keep the unrounded two-sided total / 2 for all changes. Do not infer a
// tolerance from trailing zeroes (a valid ETH value can look like an integer).
const quantitySteps: Record<string, number> = {
  BTC: 0.001,
  ETH: 0.01,
  SOL: 0.1,
  XRP: 0.1,
  DOGE: 1,
  ADA: 1,
  LINK: 0.1,
  AVAX: 0.1,
  SUI: 10,
  DOT: 0.1,
  LTC: 0.1,
  BCH: 0.01,
  XLM: 1,
  UNI: 0.1,
  AAVE: 0.01,
  NEAR: 0.1,
  TRX: 1,
  ATOM: 0.1,
};
function consistentInterest(pair: string, total: number, single: number) {
  const step = quantitySteps[pair.slice(0, -4)] ?? 0;
  // A few large contracts also report truncation in the aggregate.
  // Bound that discrepancy to a single part in 100 million of the total.
  return Math.abs(2 * single - total) <= Math.max(step + Number.EPSILON * total * 4, total * 1e-8);
}
