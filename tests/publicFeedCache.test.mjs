import { test } from "node:test";
import assert from "node:assert/strict";
import { publicFeedCache } from "../src/lib/publicFeedCache.ts";

test("only shared caches reuse public market snapshots", () => {
  assert.equal(
    publicFeedCache(3)["Cache-Control"],
    "public, max-age=0, s-maxage=3, must-revalidate",
  );
});
test("feed caching stops before a candle boundary or delayed scan retry", () => {
  const policy = (left) => publicFeedCache(30, 100000 + left, 100000)["Cache-Control"];
  assert.match(policy(60000), /s-maxage=30,/);
  assert.match(policy(5800), /s-maxage=4,/);
  for (const left of [1999, 999, 0, -100]) assert.equal(policy(left), "no-store");
});
