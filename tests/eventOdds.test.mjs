import assert from "node:assert/strict";
import { test } from "node:test";
import { isUpcoming, meetingEnd, reactionOdds } from "../src/lib/calendarScenarios.ts";

const sample = { up: 5, down: 11, flat: 0, first: "2024-02-29", last: "2025-05-01" };

test("percentages preserve complementary rounding and keep unchanged observations in the sample", () => {
  assert.deepEqual(reactionOdds(sample), {
    total: 16,
    bullish: 31.3,
    bearish: 68.7,
    flat: 0,
    first: sample.first,
    last: sample.last,
  });
  const flat = reactionOdds({ ...sample, up: 0, down: 0, flat: 12 });
  assert.equal(flat.bullish, 0);
  assert.equal(flat.bearish, 0);
  assert.equal(flat.flat, 12);
});

test("broken counts never produce percentages", () => {
  for (const key of ["up", "down", "flat"]) {
    for (const value of [-1, 1.5, "16", undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
      assert.equal(reactionOdds({ ...sample, [key]: value }), null);
    }
  }
});

test("history requires real publication dates and enough distinct days for every release", () => {
  for (const first of [
    undefined,
    null,
    2024,
    "2024-2-01",
    "2024-02-30",
    "2023-02-29",
    "2024-01-01T00:00Z",
  ]) {
    assert.equal(reactionOdds({ ...sample, first }), null);
  }
  for (const last of [undefined, "2024-04-31", "2024-02-28", sample.first, "2024-03-14"]) {
    assert.equal(reactionOdds({ ...sample, last }), null);
  }
  assert.equal(reactionOdds({ ...sample, last: "2024-03-15" }).total, 16);
});

test("date-only meetings end at UTC midnight even if the source supplies a time", () => {
  const time = Date.UTC(2027, 11, 31, 18);
  const nextDay = Date.UTC(2028, 0, 1);
  assert.ok(isUpcoming({ time, dateOnly: true }, nextDay - 1));
  assert.equal(isUpcoming({ time, dateOnly: true }, nextDay), false);
  for (const invalid of [NaN, Infinity, -Infinity, String(time), Number.MAX_SAFE_INTEGER]) {
    assert.equal(isUpcoming({ time: invalid }, time), false);
    assert.equal(isUpcoming({ time }, invalid), false);
  }
});

test("meeting ranges require valid months and leap days", () => {
  assert.equal(meetingEnd("2024", " January / FEB ", "01"), Date.UTC(2024, 1, 1));
  assert.equal(meetingEnd("2024", "Feb", "29"), Date.UTC(2024, 1, 29));
  assert.equal(meetingEnd("2025", "Feb", "29"), null);
  for (const months of [undefined, "Bad/Mar", "Jan/Mar", "Jan//Feb", "/Feb", "Feb/"]) {
    assert.equal(meetingEnd("2027", months, "1"), null);
  }
});
