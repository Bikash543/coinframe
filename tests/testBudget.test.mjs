import test from "node:test";
import assert from "node:assert/strict";
import { createTestBudget } from "../src/features/testBudget.ts";

test("only one running test per account, with a bounded global work queue", () => {
  const admit = createTestBudget({ maxConcurrent: 2 });
  const first = admit("a", 0);
  assert.match(admit("a", 1).error, /still running/);
  const second = admit("b", 2);
  assert.match(admit("c", 3).error, /busy/);
  first.release();
  const repeat = admit("a", 4);
  first.release();
  assert.match(admit("a", 5).error, /still running/);
  second.release();
  repeat.release();
});
test("limits are isolated by account, expire and do not evict active users", () => {
  const admit = createTestBudget({ maxRuns: 1, maxUsers: 2, windowMs: 1000 });
  admit("a", 1).release();
  assert.match(admit("a", 2).error, /limit reached/);
  admit("b", 3).release();
  assert.match(admit("c", 4).error, /busy/);
  admit("c", 1001).release();
  assert.match(admit("b", 1002).error, /limit reached/);
  admit("b", 1003).release();
});
