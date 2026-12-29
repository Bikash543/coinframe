// These are identity checks, not a list of ranks. A ticker alone isn't an asset ID.
// New top-50 entrants stay visible but cannot signal until their spot unit is verified.
import type { ScalpRead, Study, Outcome, RadarMode } from "./scalp";
import type { SpotSource } from "./market";

export const RANK_TTL = 20 * 60_000;
export const PAGE_SIZE = 10;
export type CapSource = "CoinLore" | "CoinPaprika";
export type Ranked = {
  symbol: string;
  name: string;
  id: string;
  rank: number;
  cap: number;
  price: number;
  excluded: string | null;
};
export type Universe = { source: CapSource; asOf: number; assets: Ranked[] };
export type RadarVariant = {
  selectedStudy?: Study | null;
  plan: NonNullable<ScalpRead["plan"]>;
  study: Study | null;
  broader?: Study | null;
  outcome: Outcome | null;
};
export type RadarRow = {
  screened?: boolean;
  selectedStudy?: Study | null;
  three?: RadarVariant;
  asset: Ranked;
  read: ScalpRead | null;
  exchange: SpotSource | null;
  reason: string;
  study: Study | null;
  broader?: Study | null;
  archiveEnd: number | null;
  archiveStart: number | null;
  outcome: Outcome | null;
  last: number | null;
  observedAt?: number;
};
export type RadarBatch = {
  page: number;
  time: number;
  issued: number;
  asOf: number;
  source: CapSource;
  rows: RadarRow[];
  snapshot: string;
};

// Some exchanges need several seconds to publish the first trade in a
// candle. Recheck unresolved markets promptly, then back off for quiet pairs.
export function radarRefreshMs(batch: Pick<RadarBatch, "rows" | "time" | "issued">) {
  const missing = batch.rows.some((row) => !row.asset.excluded && !row.read);
  const elapsed = batch.issued - batch.time * 1000;
  return missing && elapsed < 30000 ? 5000 : missing && elapsed < 90000 ? 9500 : 15000;
}

// A completed no-signal decision cannot change within its 5m candle.
// Keep polling incomplete pages and backup venues so primary feeds recover.
export function settledRadarPage(rows: RadarRow[], primary: (symbol: string) => SpotSource) {
  return (
    rows.length === PAGE_SIZE &&
    rows.every(
      (row) =>
        !!row.asset.excluded ||
        (!!row.read && !row.read.plan && row.exchange === primary(row.asset.symbol)),
    )
  );
}

export function reusableRadarPage(
  page: RadarBatch,
  time: number,
  now: number,
  primary: (symbol: string) => SpotSource,
) {
  return (
    page.time === time &&
    page.asOf + RANK_TTL > now + 20000 &&
    page.issued >= time * 1000 &&
    page.issued <= now + 2000 &&
    settledRadarPage(page.rows, primary)
  );
}

const stable = new Set(
  "USDT USDC USDE DAI AETHUSDT PYUSD FDUSD RLUSD USDG USDD TUSD USDS SUSDS USD1 U USDF OUSD BFUSD USDCE USD0 GHO".split(
    " ",
  ),
);
const lore = new Set(
  (
    "BTC:90 ETH:80 BNB:2710 XRP:58 SOL:48543 TRX:2713 HYPE:148109 ZEC:134 DOGE:2 WBTC:33422 WBETH:96901 " +
    "LINK:2751 ADA:257 XLM:89 BCH:2321 LTC:1 NEAR:48563 UNI:47305 AVAX:44883 SUI:93845 HBAR:48555 SHIB:45088 TAO:121619 OKB:33531 " +
    "JST:44043 PEPE:93841 QNT:33085 AAVE:46018 XAUT:42855 VVV:148135 PAXG:42227 ALGO:34406 ENA:126763 DOT:45219 ICP:47311 ETC:118 " +
    "ASTER:165637 KAS:70485 MNT:121595 ARB:93847 WLD:99329 CAKE:45985 RENDER:135601 MORPHO:161453 INJ:46183 ONDO:121611 ATOM:33830 DASH:8 VET:2741"
  ).split(" "),
);
const paprika = new Set(
  (
    "btc-bitcoin eth-ethereum bnb-binance-coin xrp-xrp sol-solana trx-tron hype-hyperliquid zec-zcash doge-dogecoin wbeth-wrapped-beacon-eth " +
    "link-chainlink wbtc-wrapped-bitcoin ada-cardano xlm-stellar bch-bitcoin-cash ltc-litecoin near-near-protocol xaut-tether-gold uni-uniswap avax-avalanche " +
    "sui-sui hbar-hedera-hashgraph tao-bittensor shib-shiba-inu ena-ethena qnt-quant okb-okb pepe-pepe paxg-pax-gold aave-new jst-just morpho-morpho " +
    "wld-worldcoin algo-algorand dot-polkadot icp-internet-computer etc-ethereum-classic arb-arbitrum ondo-ondo kas-kaspa aster-aster mnt-mantle"
  ).split(" "),
);

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function positive(n: unknown) {
  if (typeof n === "number" || (typeof n === "string" && /^\d+(\.\d+)?([Ee][+-]?\d+)?$/.test(n))) {
    if (Number.isFinite(+n) && +n > 0) return +n;
  }
  return 0;
}
export function parseUniverse(input: unknown, source: CapSource, now: number): Universe | null {
  const primary = source === "CoinLore";
  const rows = primary ? obj(input).data : input;
  if (!Array.isArray(rows) || rows.length < 50) return null;
  const assets: Ranked[] = [];
  const seen = new Set<string>();
  let asOf = Infinity;
  for (const value of rows) {
    const row = obj(value);
    const rank = positive(row.rank);
    if (rank > 50) continue;
    const { id, name } = row;
    const symbol = typeof row.symbol === "string" ? row.symbol.toUpperCase() : "";
    const priceData = obj(obj(row.quotes).USD);
    const price = positive(primary ? row.price_usd : priceData.price);
    const cap = positive(primary ? row.market_cap_usd : priceData.market_cap);
    const rawDate = primary ? obj(obj(input).meta).synced_at : row.last_updated;
    const at = typeof rawDate === "string" ? Date.parse(rawDate) : NaN;
    if (
      !Number.isSafeInteger(rank) ||
      rank < 1 ||
      !price ||
      !cap ||
      !Number.isFinite(at) ||
      at > now + 10000 ||
      now - at >= RANK_TTL ||
      typeof id !== "string" ||
      !id ||
      id.length > 110 ||
      seen.has(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      !symbol ||
      symbol.length > 32
    )
      return null;
    seen.add(id);
    asOf = Math.min(asOf, at);
    const verified = primary
      ? lore.has(symbol + ":" + id)
      : paprika.has(id) && id.startsWith(symbol.toLowerCase() + "-");
    const excluded = stable.has(symbol) ? "Stablecoin" : verified ? null : "No verified USDT pair";
    assets.push({ rank, symbol, name, price, cap, id, excluded });
  }
  assets.sort((a, b) => a.rank - b.rank);
  if (assets.length !== 50 || assets.some((row, i) => row.rank !== i + 1)) return null;
  return { asOf, source, assets };
}

/** Both price plans share one set of candles and market requests. */
export function selectRatio(row: RadarRow, ratio: 2 | 3): RadarRow {
  if (!row.read?.plan || row.read.plan.ratio === ratio) return row;
  const other = row.three;
  if (other?.plan.ratio !== ratio)
    return { ...row, read: null, study: null, broader: null, reason: "Refresh required" };
  return {
    ...row,
    read: { ...row.read, plan: other.plan },
    study: other.study,
    selectedStudy: other.selectedStudy,
    broader: other.broader,
    outcome: other.outcome,
  };
}

// Apply after selecting the ratio. Keep the unfiltered rows in the feed so
// switching modes is instant and cannot resurrect a touched target or stop.
export function selectMode(row: RadarRow, mode: RadarMode): RadarRow {
  const p = row.read?.plan;
  if (!p || !row.read) return row;
  if (mode === "all") return p.focused ? { ...row, study: row.broader ?? null, broader: null } : row;
  if (mode === "focused" && p.focused) return row;
  if (mode === "selective" && p.selection?.qualifies)
    return { ...row, study: row.selectedStudy ?? null, broader: null };
  const reason =
    mode === "selective"
      ? (p.selection?.reason ?? "Waiting for selection data")
      : "Below focused activity thresholds";
  return {
    ...row,
    screened: true,
    read: { ...row.read, plan: null, reason },
    reason,
    study: null,
    selectedStudy: null,
    broader: null,
    outcome: null,
    three: undefined,
  };
}
