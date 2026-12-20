import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarScenarios, isUpcoming } from "../src/lib/calendarScenarios.ts";

test("each scheduled release has two distinct views and the combined view uses both", () => {
  for (const event of ["cpi", "ppi", "jobs", "fomc", "pce", "gdp"]) {
    const both = calendarScenarios(event, "All events");
    assert.deepEqual(
      both.map((row) => row.side),
      ["Bullish", "Bearish"],
    );
    assert.notEqual(both[0].condition, both[1].condition);
    for (const row of both) assert.deepEqual(calendarScenarios(event, row.side), [row]);
  }
  assert.notDeepEqual(calendarScenarios("gdp", "Bullish"), calendarScenarios("pce", "Bullish"));
});

test("an unsupported event never receives a direction", () => {
  for (const view of ["All events", "Bullish", "Bearish"]) {
    for (const event of [undefined, "unknown", "constructor"])
      assert.deepEqual(calendarScenarios(event, view), []);
  }
});

test("timed releases expire at their timestamp and date-only meetings stay all UTC day", () => {
  const time = Date.UTC(2027, 0, 27);
  assert(isUpcoming({ time }, time - 1));
  assert.equal(isUpcoming({ time }, time), false);
  assert(isUpcoming({ time, dateOnly: true }, time + 86399999));
  assert.equal(isUpcoming({ time, dateOnly: true }, time + 86400000), false);
});

import history from "../src/lib/eventHistory.json" with { type: "json" };
import { reactionOdds, scenarios } from "../src/lib/calendarScenarios.ts";

test("every covered release has a real directional sample and valid observation range", () => {
  for (const kind of Object.keys(scenarios)) {
    const row = history[kind];
    const odds = reactionOdds(row);
    assert.ok(odds);
    assert.ok(Date.parse(odds.first) < Date.parse(odds.last));
    assert.equal(odds.total, row.up + row.down + row.flat);
    assert.ok(Math.abs(odds.bullish - (100 * row.up) / odds.total) <= 0.051);
    assert.ok(Math.abs(odds.bearish - (100 * row.down) / odds.total) <= 0.051);
  }
});
test("odds count flat observations separately and omit missing, tiny or invalid samples", () => {
  const sample = { up: 9, down: 2, flat: 1, first: "2025-01-01", last: "2025-12-01" };
  assert.deepEqual(reactionOdds(sample), {
    total: 12,
    bullish: 75,
    bearish: 16.7,
    flat: 1,
    first: sample.first,
    last: sample.last,
  });
  assert.equal(reactionOdds(undefined), null);
  assert.equal(reactionOdds({ ...sample, up: 8 }), null);
  assert.equal(reactionOdds({ ...sample, down: -1, up: 20 }), null);
  assert.equal(reactionOdds({ ...sample, up: NaN }), null);
});

test("meeting dates use the final month and reject rolled dates", async () => {
  const { meetingEnd } = await import("../src/lib/calendarScenarios.ts");
  assert.equal(meetingEnd("2027", "Apr/May", "1"), Date.UTC(2027, 4, 1));
  assert.equal(meetingEnd("2027", "January", "27"), Date.UTC(2027, 0, 27));
  assert.equal(meetingEnd("2027", "February", "30"), null);
  assert.equal(meetingEnd("2027", "Unknown", "1"), null);
});
