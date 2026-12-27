import { test } from "node:test";
import assert from "node:assert/strict";
import { countdown, marketSessions, sessionHours } from "../src/features/marketSessions.ts";

const read = (time) => marketSessions(Date.parse(time + "Z"));
const active = (time) => read(time).active.map((session) => session.city);

test("weekday FX windows include the start and exclude the end, with overlaps", () => {
  assert.deepEqual(active("2026-01-19T00:00:00"), ["Sydney", "Tokyo"]);
  assert.deepEqual(active("2026-01-19T05:00:00"), ["Tokyo"]);
  assert.deepEqual(active("2026-01-19T07:59:59"), ["Tokyo"]);
  assert.deepEqual(active("2026-01-19T08:00:00"), ["Tokyo", "London"]);
  assert.deepEqual(active("2026-01-19T09:00:00"), ["London"]);
  assert.deepEqual(active("2026-01-19T13:00:00"), ["London", "New York"]);
  assert.deepEqual(active("2026-01-19T17:00:00"), ["New York"]);
});

test("US and UK offsets change independently and simultaneous events are preserved", () => {
  assert.deepEqual(active("2026-01-19T12:00:00"), ["London"]);
  assert.deepEqual(active("2026-03-16T12:00:00"), ["London", "New York"]);
  assert.deepEqual(active("2026-03-16T16:15:00"), ["London", "New York"]);
  assert.deepEqual(active("2026-06-15T16:15:00"), ["New York"]);
  const summer = read("2026-06-15T20:45:00");
  assert.equal(summer.next, Date.parse("2026-06-15T21:00:00Z"));
  assert.deepEqual(
    summer.changes.map((s) => [s.city, s.active]),
    [
      ["Sydney", false],
      ["New York", true],
    ],
  );
});

test("a weekend skips closed days and observes Monday's local daylight saving offset", () => {
  const weekend = read("2026-10-02T21:00:00");
  assert.deepEqual(weekend.active, []);
  assert.equal(weekend.next, Date.parse("2026-10-04T20:00:00Z"));
  assert.deepEqual(active("2026-10-04T19:59:59"), []);
  assert.deepEqual(active("2026-10-04T20:00:00"), ["Sydney"]);
  assert.equal(read("2026-04-04T05:00:00").next, Date.parse("2026-04-05T21:00:00Z"));
  assert.deepEqual(active("2026-01-23T22:00:00"), []);
});

test("clock waits for hydration, rounds partial seconds up and keeps multi-day hour counts", () => {
  assert.equal(marketSessions(0), null);
  assert.equal(marketSessions(NaN), null);
  assert.equal(countdown(1), "00:00:01");
  assert.equal(countdown(46 * 3600 * 1000), "46:00:00");
  assert.equal(countdown(-30), "00:00:00");
});

test("an active window keeps its start until the close and rolls forward at the boundary", () => {
  const london = (time) => read(time).sessions.find((s) => s.city === "London");
  const active = london("2026-03-27T16:59:59.999");
  assert.equal(active.startsAt, Date.parse("2026-03-27T08:00:00Z"));
  assert.equal(active.endsAt, active.next);
  assert.equal(countdown(active.next - Date.parse("2026-03-27T16:59:59.999Z")), "00:00:01");
  const closed = london("2026-03-27T17:00:00");
  assert.equal(closed.next, closed.startsAt);
  assert.equal(closed.startsAt, Date.parse("2026-03-30T07:00:00Z"));
  assert.equal(closed.endsAt, Date.parse("2026-03-30T16:00:00Z"));
  assert.equal(sessionHours(closed.startsAt, closed.endsAt, closed.timeZone), "Mon 08:00–17:00");
});

test("an Australian Monday window shows the correct weekday and minutes in each visitor zone", () => {
  const { startsAt, endsAt, timeZone } = read("2026-10-02T21:00:00").sessions[0];
  assert.equal(sessionHours(startsAt, endsAt, timeZone), "Mon 07:00–16:00");
  assert.equal(sessionHours(startsAt, endsAt, "UTC"), "Sun 20:00–Mon 05:00");
  assert.equal(sessionHours(startsAt, endsAt, "Asia/Kathmandu"), "Mon 01:45–10:45");
  assert.equal(sessionHours(startsAt, endsAt, "Asia/Kolkata"), "Mon 01:30–10:30");
  assert.equal(sessionHours(startsAt, endsAt, "America/Los_Angeles"), "Sun 13:00–22:00");
});

test("the US autumn clock change and London’s earlier change shift the next overlap independently", () => {
  const friday = read("2026-10-30T12:00:00");
  assert.deepEqual(
    friday.active.map((s) => s.city),
    ["London", "New York"],
  );
  const sunday = read("2026-11-01T04:30:00");
  const newYork = sunday.sessions.find((s) => s.city === "New York");
  assert.equal(newYork.startsAt, Date.parse("2026-11-02T13:00:00Z"));
  assert.equal(newYork.endsAt, Date.parse("2026-11-02T22:00:00Z"));
  assert.deepEqual(active("2026-11-02T12:59:59"), ["London"]);
  assert.deepEqual(active("2026-11-02T13:00:00"), ["London", "New York"]);
});

test("simultaneous changes meet at the same minute across midnight in the visitor’s time zone", () => {
  const { changes } = read("2026-06-15T20:59:59");
  const [sydney, newYork] = changes;
  assert.equal(sydney.startsAt, newYork.endsAt);
  assert.equal(sessionHours(newYork.startsAt, newYork.endsAt, "Asia/Tokyo"), "Mon 21:00–Tue 06:00");
  assert.equal(sessionHours(sydney.startsAt, sydney.endsAt, "Asia/Tokyo"), "Tue 06:00–15:00");
});
