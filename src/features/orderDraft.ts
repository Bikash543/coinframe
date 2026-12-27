import type { Exits, Side } from "./engine";

// Price fields allow small token prices copied in scientific notation, but
// whitespace, partial decimals and hexadecimal values are never valid prices.
export function priceInput(text: string) {
  const raw = text.trim();
  if (!raw) return undefined;
  return /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? Number(raw) : NaN;
}

export type PriceDraft = Record<keyof Exits, string>;

// Apply a percentage ONCE to the expected fill, never reprice an exit silently
// as quotes move. Blank percentage inputs leave existing prices untouched.
export function percentExits(
  side: Side,
  entry: number | null,
  values: PriceDraft,
): Partial<PriceDraft> | null {
  if (entry === null || !Number.isFinite(entry) || entry <= 0) return null;
  const changed: Partial<PriceDraft> = {};
  for (const key of ["takeProfit", "stopLoss"] as const) {
    const value = priceInput(values[key]);
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value <= 0 || value >= 100) return null;
    const direction = (side === "Long" ? 1 : -1) * (key === "takeProfit" ? 1 : -1);
    const price = Number((entry * (1 + (direction * value) / 100)).toPrecision(12));
    if (!Number.isFinite(price) || price <= 0 || direction * (price - entry) <= 0) return null;
    changed[key] = String(price);
  }
  return Object.keys(changed).length ? changed : null;
}

export function rewardPerRisk(tp?: number, sl?: number) {
  if (tp == null || sl == null || tp <= 0 || sl >= 0) return null;
  const ratio = tp / -sl;
  return Number.isFinite(ratio) ? ratio : null;
}
