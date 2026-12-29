import { isRow, listed, marketNumber, TRACKED, venue, type SpotSource } from "./market.ts";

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

// Reviewed against Bybit V5 instruments-info and linear tickers on 2026-12-29.
// Only Trading USDT linear perpetuals with matching identity, 1:1 denomination,
// and an index within 2% of the catalog's Binance spot price. The step sets
// the maximum rounding error between single and two-sided open interest.
const contracts: [number, string][] = [
  [0.0001, `YFI`],
  [0.001, `BTC XAUT`],
  [0.01, `AAVE APT BCH BNB COMP EGLD ETH GMX HYPE KSM ORDI QNT RPL SSV VANA`],
  [
    0.1,
    `0G 1INCH AEVO AGLD ALGO APE AR ARB ATOM AVA AVAX AXS BARD BAT BICO C98 CAKE CELO CRV CYBER DOT
DYDX DYM ENJ ENS ENSO ETC ETHFI FIL FLOW GRT ICP IMX INJ IO JTO KAVA LA LDO LINK LTC MANA
MANTA MASK MET MINA NEAR NXPC OP PORTAL QTUM RENDER SNX SOL SOMI STRK STX SUSHI THETA TIA TNSR
TREE TRUMP TWT UMA UNI USDC W WLD WOO XRP XTZ ZBT ZEN ZK ZKC ZRO`,
  ],
  [
    1,
    `2Z A ADA AERO ALT ANIME ANKR ARKM ASTER ASTR AVNT AXL BB BEL BERA BLUR BMT BREV CATI CFG CGPT
CHZ COOKIE DOGE DOLO EIGEN ENA ERA F FET FF FIDA GALA GMT GPS HBAR HOLO HUMA ID JASMY JUP KAIA
MAGIC ME MEGA MMT MON MORPHO MOVE NEWT ONDO OPG OPN PARTI PENDLE PEOPLE PLUME POL PROVE PYTH
RED ROSE RVN S SAND SEI SXT TRX USD1 USDE VIRTUAL WAL WCT WIF WLFI XAI XLM XPL ZAMA ZKP ZRX`,
  ],
  [
    10,
    `ACH CHIP FOGO HAEDAL HMSTR HOME JST KMNO LINEA MEME NIGHT NOM NOT PENGU SENT SIGN SKY SPK SUI
SUN USTC WAXP`,
  ],
  [100, `BOME`],
];
const quantitySteps = new Map<string, number>();
for (const [step, symbols] of contracts)
  for (const symbol of symbols.split(/\s+/)) quantitySteps.set(symbol, step);

export function bybitContract(symbol: string) {
  // Astar's ASTRUSDT perpetual exists independently of its spot listing.
  // Never promote a perpetual to a spot quote or infer a multiplier.
  return (
    quantitySteps.has(symbol) && listed(symbol, "Binance") && (symbol === "ASTR" || listed(symbol, "Bybit"))
  );
}

function consistentInterest(pair: string, total: number, single: number) {
  const step = quantitySteps.get(pair.slice(0, -4)) ?? 0;
  // The two-sided total can be truncated to eight decimals before the
  // single-sided value is rounded to a lot. BTC and YFI exhibit both at once.
  const lotTolerance = step ? step + 1e-8 + Number.EPSILON * total * 4 : 0;
  return Math.abs(2 * single - total) <= Math.max(lotTolerance, total * 1e-8);
}
