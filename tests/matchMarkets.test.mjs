import assert from "node:assert/strict";
import { test } from "node:test";
import assets from "../src/lib/assets.json" with { type: "json" };
import { matchMarkets } from "../src/features/marketComparison.ts";

const names = { BTC: "Bitcoin", BCH: "Bitcoin Cash", WBTC: "Wrapped Bitcoin", PUMP: "Pump.fun" };
const available = ["WBTC", "BCH", "BTC", "PUMP"];

test("a complete USDT pair selects only the requested market", () => {
  for (const term of ["btcusdt", " btc / USDT ", "BTC-USDT", "btc_usdt", "BTC USDT"]) {
    assert.deepEqual(matchMarkets(term, available, names), ["BTC"]);
    assert.deepEqual(matchMarkets(term, ["WBTC", "BCH"], names), []);
  }
  for (const term of ["/USDT", "USDT", "BTC--USDT", "BTC//USDT", "BTC/EUR", "BTC/USDC", " -- "]) {
    assert.deepEqual(matchMarkets(term, available, names), []);
  }
});

test("names tolerate punctuation and repeated spaces while exact names lead partial matches", () => {
  assert.deepEqual(matchMarkets("bitcoin", available, names), ["BTC", "BCH", "WBTC"]);
  assert.deepEqual(matchMarkets("bitcoin   cash", available, names), ["BCH"]);
  assert.deepEqual(matchMarkets("bitcoin-cash", available, names), ["BCH"]);
  assert.deepEqual(matchMarkets("pump fun", available, names), ["PUMP"]);
  assert.deepEqual(matchMarkets("btc", available, names), ["BTC", "WBTC"]);
});

test("blank and filtered lists deduplicate symbols without changing the catalog or adding missing stars", () => {
  const catalog = Object.freeze(["WBTC", "BTC", " btc ", "BCH", "WBTC", "", " "]);
  const stars = Object.freeze(["bch", "BCH", "ETH"]);
  assert.deepEqual(matchMarkets("  ", catalog, names, stars), ["BCH", "WBTC", "BTC"]);
  assert.deepEqual(matchMarkets("b", catalog, names, stars), ["BTC", "BCH", "WBTC"]);
  assert.deepEqual(matchMarkets("eth", catalog, names, stars), []);
});

test("every catalog pair resolves uniquely even if another coin shares the base symbol as its name", () => {
  const symbols = assets.map(({ symbol }) => symbol);
  const labels = Object.fromEntries(assets.map(({ symbol, name }) => [symbol, name]));
  for (const symbol of symbols) {
    assert.deepEqual(matchMarkets(symbol + "/USDT", symbols, labels), [symbol]);
  }
  assert.deepEqual(matchMarkets("HOLO/USDT", ["HOT"], { HOT: "Holo" }), []);
});

test("an excluded exact name stays distinct from related markets across spacing and punctuation", () => {
  const labels = { LUNC: "Terra Classic", USTC: "Terra Classic USD" };
  for (const query of [
    "TERRACLASSIC",
    "Terra   Classic",
    "terra-classic",
    "Terra.Classic",
    "terra_classic",
  ]) {
    assert.deepEqual(matchMarkets(query, ["USTC", "LUNC"], labels), ["LUNC", "USTC"]);
    assert.deepEqual(matchMarkets(query, ["USTC", "LUNC"], labels, [], "exact"), ["LUNC"]);
    assert.deepEqual(matchMarkets(query, ["USTC"], labels, [], "exact"), []);
  }
  assert.deepEqual(matchMarkets("terra", ["LUNC", "USTC"], labels, [], "exact"), []);
  assert.deepEqual(matchMarkets(" ", ["LUNC"], labels, [], "exact"), []);
});
