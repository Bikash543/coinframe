import { test } from "node:test";
import assert from "node:assert/strict";
import { headlineTone } from "../src/lib/newsTone.ts";

test("news recognizes reported market moves, demand and regulatory actions", () => {
  for (const title of [
    "Bitcoin reclaims $45K",
    "BTC rallies 6%",
    "Ethereum funds record strong inflows",
    "SEC approves a spot ETF",
    "Exchange secures Dubai license",
    "Fund buys $25M in BTC",
    "Court lifts the ban",
    "SEC drops the lawsuit",
  ]) {
    assert.equal(headlineTone(title).tone, "Bullish", title);
  }
  for (const title of [
    "Ethereum falls below $2,000",
    "Crypto funds see outflows",
    "Exchange hacked overnight",
    "EU announces sanctions",
    "Bitcoin ETF rejected",
    "Crypto theft hits record levels",
    "Token suffers a sell-off",
  ]) {
    assert.equal(headlineTone(title).tone, "Bearish", title);
  }
});

test("questions, negations, mixed headlines and company names stay in All news", () => {
  for (const title of [
    "Bullish announces its new leadership team",
    "Bitcoin rallies but Ethereum falls",
    "Could BTC surge again?",
    "Exchange denies hack",
    "Tool prevented $1M in theft",
    "ETF not approved",
    "Token hasn’t rallied",
    "Regulator may approve a fund",
    "Today's crypto news",
    "Trading volume surges",
    "Interest rates rise",
    "Outflows fall",
    "Trading fees drop",
    "A year of more pain and less gain",
    "ETF inflows plunge",
    "Ethereum erases gains",
  ]) {
    assert.equal(headlineTone(title).tone, "Neutral", title);
  }
});

test("a forecast or a change in activity alone is not a reported price move", () => {
  for (const title of [
    "Analyst predicts Bitcoin rally",
    "Ether will surge",
    "Bitcoin open interest jumps",
    "BTC trading volume falls",
    "Short liquidations surge",
    "Ethereum funding rates plunge",
  ]) {
    assert.equal(headlineTone(title).tone, "Neutral", title);
  }
  assert.equal(headlineTone("Bitcoin rallies as short liquidations surge").tone, "Bullish");
});
