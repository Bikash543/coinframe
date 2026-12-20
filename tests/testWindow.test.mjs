import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adjacentWindow,
  isPremium,
  dayTime,
  day,
  lastFreeDay,
  rangeFor,
  testWindow,
  validateRequest,
} from "../src/features/testWindow.ts";
const year = { start: "2025-12-01", end: "2026-11-30" };
const sample = {
  ...rangeFor(year, 3),
  symbol: "BTC",
  text: "Long when close > 1.",
  minutes: 60,
  balance: 5000,
  leverage: 2,
  stop: 2,
  reward: 3,
  risk: 1,
  fee: 0.1,
};
test("default Free covers three complete months, counting the final day", () => {
  assert.equal(sample.start, "2026-09-01");
  assert.equal(testWindow(sample, year, false).end, dayTime("2026-12-01"));
  assert.equal(lastFreeDay("2026-01-01"), "2026-03-31");
  assert.equal(lastFreeDay("2026-03-15"), "2026-06-14");
  assert.equal(lastFreeDay("2026-01-31"), "2026-04-29");
  assert.equal(lastFreeDay("2023-11-30"), "2024-02-28");
  assert.equal(lastFreeDay("2024-11-30"), "2025-02-27");
  assert.equal(lastFreeDay("2023-12-01"), "2024-02-29");
  assert.equal(lastFreeDay("2026-08-31"), "2026-11-29");
  assert.equal(lastFreeDay("2024-02-29"), "2024-05-28");
  assert.equal(rangeFor({ start: "2026-11-01", end: "2026-11-30" }, 3).start, "2026-11-01");
});
test("premium access comes only from verified app metadata, never from user input", () => {
  for (const account of [
    null,
    {},
    { user_metadata: { plan: "premium" } },
    { app_metadata: { plan: true } },
  ])
    assert.equal(isPremium(account), false);
  assert.equal(isPremium({ app_metadata: { plan: "premium" } }), true);
  for (const minutes of [5, 15, 60, 240, 1440]) {
    const long = { ...sample, minutes, start: "2026-08-31", premium: true, plan: "premium" };
    assert.throws(() => validateRequest(long, year, false), /Free/);
    assert.equal(validateRequest(long, year, true).end, dayTime(year.end) + day);
    assert.equal(validateRequest({ ...sample, minutes }, year, false).start, dayTime(sample.start));
  }
});
test("reject malformed ranges, out-of-bounds dates, and invalid settings on both plans", () => {
  for (const premium of [false, true]) {
    for (const input of [
      { start: "2026-02-29" },
      { start: "2026-1-01" },
      { end: "2026-08-12" },
      { start: "2025-11-30" },
      { end: "2026-12-01" },
      { start: "2026-09-01T00:01Z" },
      { minutes: 1 },
      { leverage: 2.5 },
      { risk: Infinity },
      { fee: null },
      { balance: "2000" },
      { reward: 0 },
      { stop: 50 },
      { text: "x".repeat(2001) },
    ])
      assert.throws(() => validateRequest({ ...sample, ...input }, year, premium));
  }
});

test("slippage defaults to zero and accepts only bounded, whole basis points", () => {
  assert.equal(validateRequest(sample, year, false).slippageBps, 0);
  for (const slippageBps of [0, 5, 100])
    assert.equal(validateRequest({ ...sample, slippageBps }, year, false).slippageBps, slippageBps);
  for (const slippageBps of [-1, 101, 1.1, "5", null, NaN])
    assert.throws(() => validateRequest({ ...sample, slippageBps }, year, true), /slippage/);
});

test("adjacent periods stay disjoint and respect month lengths, archive boundaries and free limits", () => {
  const latest = rangeFor(year, 3);
  const prior = adjacentWindow(latest, year, false, -1);
  assert.deepEqual(prior, { start: "2026-06-01", end: "2026-08-31" });
  assert.deepEqual(adjacentWindow(prior, year, false, 1), latest);
  assert.equal(adjacentWindow(latest, year, false, 1), null);
  assert.equal(adjacentWindow(rangeFor(year, 6), year, false, -1), null);
  assert.equal(adjacentWindow(rangeFor(year, 6), year, true, -1).start, year.start);
  assert.equal(adjacentWindow({ start: "", end: "" }, year, false, 1), null);
  assert.deepEqual(adjacentWindow({ start: "2026-02-02", end: "2026-02-08" }, year, false, -1), {
    start: "2026-01-26",
    end: "2026-02-01",
  });
  assert.deepEqual(
    adjacentWindow(
      { start: "2024-03-01", end: "2024-03-31" },
      { start: "2024-01-01", end: "2024-12-31" },
      false,
      -1,
    ),
    { start: "2024-02-01", end: "2024-02-29" },
  );
});
