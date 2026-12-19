import { test } from "node:test";
import assert from "node:assert/strict";
import { trackNews } from "../src/lib/newsAlerts.ts";
import { headlineTone } from "../src/lib/newsTone.ts";

const start = Date.UTC(2026, 8, 10, 12);
function article(id, offset, title = "BTC rallies 6%") {
  return {
    title,
    url: "https://www.coindesk.com/" + id,
    source: "CoinDesk",
    time: start + offset,
    classification: headlineTone(title),
  };
}

test("first batch is silent, then only new directional headlines appear, newest first", () => {
  const tracker = trackNews();
  const first = article("first", 0);
  const bull = article("a", 19_000);
  const bear = article("b", 42_000, "Exchange hacked overnight");
  const mixed = article("c", 30_000, "Bitcoin rallies but Ethereum falls");
  const unknown = { ...article("d", 56_000), classification: undefined };
  assert.deepEqual(tracker.update([first], start), []);
  const rows = [first, bull, mixed, unknown, bear, bear];
  assert.deepEqual(tracker.update(rows, start + 60_000), [bear, bull]);
  assert.deepEqual(tracker.update(rows, start + 120_000), []);
});

test("article edits, fragments and tracking links stay quiet across reloads", () => {
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const tracker = trackNews(storage);
  const story = article("first", 1_000);
  tracker.update([], start);
  assert.deepEqual(tracker.update([story], start + 1_000), [story]);
  const refreshed = trackNews(storage);
  refreshed.update([], start + 2_000);
  assert.deepEqual(
    refreshed.update([article("first?utm_source=feed#top", 3_000, "BTC rises")], start + 3_000),
    [],
  );
});

test("ignores backfills, offline stories, unsafe links and implausible publication times", () => {
  const tracker = trackNews();
  tracker.update([], start);
  const fresh = article("fresh", 400_000);
  const old = article("stale", 1_000);
  const invalid = { ...fresh, url: "javascript:void(0)" };
  const future = article("future", 900_000);
  assert.deepEqual(tracker.update([article("late", -2_000)], start + 10_000), []);
  assert.deepEqual(tracker.update([old, invalid, future], start + 350_000), []);
  tracker.resume(start + 390_000);
  assert.deepEqual(tracker.update([article("offline", 380_000), fresh], start + 410_000), [fresh]);
});

test("bursts stay compact and storage errors never break alerts", () => {
  const tracker = trackNews({
    getItem() { throw Error("disabled"); },
    setItem() { throw Error("full"); },
  });
  const rows = [1, 2, 3, 4].map((id) => article(id, id * 1000));
  tracker.update([], start);
  assert.deepEqual(tracker.update(rows, start + 5_000), rows.slice(1).reverse());
  assert.deepEqual(tracker.update(rows, start + 6_000), []);
});
