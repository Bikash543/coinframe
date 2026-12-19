// Run with Node 20+ from any directory: node scripts/update-assets.mjs
// Public, keyless spot data. Rebuild deliberately and inspect the catalog diff
// before publishing since tickers and token identities can change.
import { writeFile } from "node:fs/promises";

const pinned = [
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "DOGE",
  "ADA",
  "LINK",
  "AVAX",
  "SUI",
  "DOT",
  "LTC",
  "BCH",
  "XLM",
  "UNI",
  "AAVE",
  "NEAR",
  "TRX",
  "ATOM",
  "PEPE",
  "SHIB",
];

const binance = "https://data-api.binance.vision/api/v3/";
const gate = "https://api.gateio.ws/api/v4/spot/";
const catalog = "https://api.coinpaprika.com/v1/exchanges/";

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(url + " returned HTTP " + response.status);
  return response.json();
}

const [exchange, tickers, gateTickers, pairs, currencies, binanceNames, gateNames] = await Promise.all([
  get(binance + "exchangeInfo"),
  get(binance + "ticker/24hr"),
  get(gate + "tickers"),
  get(gate + "currency_pairs"),
  get(gate + "currencies"),
  get(catalog + "binance/markets"),
  get(catalog + "gateio/markets"),
]);

function usdtNames(markets) {
  return new Map(
    markets
      .filter(
        (m) => m.category === "Spot" && m.quote_currency_id === "usdt-tether" && m.pair.endsWith("/USDT"),
      )
      .map((m) => [m.pair.split("/")[0], m]),
  );
}
const binanceIds = usdtNames(binanceNames);
const gateIds = usdtNames(gateNames);
const currency = new Map(currencies.map((c) => [c.currency, c]));
const spot = new Map(
  pairs
    .filter(
      (p) => p.quote === "USDT" && p.type === "normal" && p.trade_status === "tradable" && !p.st_tag,
    )
    .map((p) => [p.id, p]),
);
const valid = (symbol) => /^[A-Z0-9]{1,16}$/.test(symbol) && !/\d+[LS]$/.test(symbol);
const nonCrypto =
  /(?:stocks?|equities|etfs?|leveraged|tokenized shares?|pre[- ]?ipo|\d+x ?(?:long|short)|xStock)/i;
// Binance bStocks and fund tickers end in B. Only accept independently
// identified crypto symbols with that suffix. EUR is the fiat trading pair.
const cryptoEndingB = new Set(["BNB", "DGB", "TRB", "CKB", "SHIB", "ARB", "BB", "YB"]);
const skip = new Set(["EUR", "GBP", "TRY", "JPY", "BRL", "USD", "AUD", "PLN", "RUB", "UAH", "ZAR"]);
const known = {
  BTTC: "BitTorrent",
  BEAMX: "Beam",
  RONIN: "Ronin",
  AERO: "Aerodrome Finance",
  HYPE: "Hyperliquid",
  MON: "Monad",
  "1000CAT": "1000 Simon’s Cat",
  AIGENSYN: "Gensyn",
};

const binanceVolumes = new Map(tickers.map((t) => [t.symbol, Number(t.quoteVolume)]));
const bCoins = exchange.symbols
  .filter((m) => m.status === "TRADING" && m.isSpotTradingAllowed && m.quoteAsset === "USDT")
  .map((m) => m.baseAsset)
  .filter(
    (symbol) =>
      valid(symbol) && !skip.has(symbol) && (!symbol.endsWith("B") || cryptoEndingB.has(symbol)),
  )
  .filter(
    (symbol) =>
      binanceVolumes.get(symbol + "USDT") > 0 &&
      !nonCrypto.test(binanceIds.get(symbol)?.base_currency_name),
  )
  .map((symbol) => ({
    symbol,
    name: known[symbol] ?? binanceIds.get(symbol)?.base_currency_name ?? symbol,
    venue: "Binance",
  }));
const bSet = new Set(bCoins.map((c) => c.symbol));
const bIdentifiers = new Set(
  bCoins.map((c) => binanceIds.get(c.symbol)?.base_currency_id).filter(Boolean),
);

// Require Gate and CoinPaprika's Gate market to agree on the asset.
// Local aliases of already included Binance assets cannot fill extra slots.
const aliases = new Set([
  "BTT",
  "RON",
  "BEAM",
  "CAT",
  "BABYDOGE",
  "SATS",
  "CHEEMS",
  "BROCCOLI",
  "GENSYN",
]);
const normalize = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
function sameName(one, two) {
  if (!one || !two) return false;
  const a = normalize(one),
    b = normalize(two);
  return a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
}
const gCoins = gateTickers
  .filter((t) => Number(t.quote_volume) > 0 && Number(t.last) > 0 && spot.has(t.currency_pair))
  .sort((a, b) => Number(b.quote_volume) - Number(a.quote_volume))
  .map((t) => spot.get(t.currency_pair))
  .filter(({ base, base_name }) => {
    const meta = currency.get(base);
    const verified = gateIds.get(base);
    return (
      valid(base) &&
      !skip.has(base) &&
      !aliases.has(base) &&
      !bSet.has(base) &&
      !!verified &&
      !bIdentifiers.has(verified.base_currency_id) &&
      sameName(base_name, verified.base_currency_name) &&
      meta &&
      meta.chain !== "ITSNOTACHAIN" &&
      !meta.trade_disabled &&
      !meta.delisted &&
      !meta.category?.some((c) => nonCrypto.test(c)) &&
      !nonCrypto.test(base_name + " " + verified.base_currency_name)
    );
  })
  .map(({ base: symbol, base_name: name }) => ({ symbol, name, venue: "Gate" }));

const volumeByBase = new Map(gateTickers.map((row) => [row.currency_pair, Number(row.quote_volume)]));
const volume = ({ symbol, venue }) =>
  venue === "Binance" ? binanceVolumes.get(symbol + "USDT") : volumeByBase.get(symbol + "_USDT");
const priority = (a) => (pinned.includes(a.symbol) ? pinned.indexOf(a.symbol) : pinned.length);
const assets = [];
const seen = new Set();
const ids = new Set();
for (const asset of [...bCoins, ...gCoins]) {
  const id = (asset.venue === "Binance" ? binanceIds : gateIds).get(asset.symbol)?.base_currency_id;
  if (seen.has(asset.symbol) || (id && ids.has(id))) continue;
  seen.add(asset.symbol);
  if (id) ids.add(id);
  assets.push(asset);
  if (assets.length === 500) break;
}
assets.sort(
  (a, b) => priority(a) - priority(b) || volume(b) - volume(a) || a.symbol.localeCompare(b.symbol),
);
if (
  assets.length !== 500 ||
  new Set(assets.map((a) => a.name.toLowerCase())).size !== 500 ||
  pinned.some((symbol, index) => assets[index].symbol !== symbol || assets[index].venue !== "Binance")
) {
  throw new Error("Incomplete exchange data. The previous 500-asset catalog was left untouched.");
}
const output = "[\n" + assets.map((asset) => "  " + JSON.stringify(asset)).join(",\n") + "\n]\n";
await writeFile(new URL("../src/lib/assets.json", import.meta.url), output);
const count = assets.filter((asset) => asset.venue === "Binance").length;
console.log(
  "Wrote",
  assets.length,
  "unique crypto assets.",
  count,
  "Binance and",
  assets.length - count,
  "Gate.",
);
