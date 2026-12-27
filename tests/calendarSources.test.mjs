import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const briefing = new URL("../src/lib/briefing.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === briefing && ["./calendarScenarios", "./newsTone"].includes(specifier))
      return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});
const { getCalendar } = await import(briefing);
hooks.deregister();

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, now, response) {
  const requests = [];
  t.mock.method(Date, "now", () => Date.parse(now));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, ...options });
    return response(new URL(url).pathname.split("/").at(-1));
  });
  return requests;
}

function labor(...dates) {
  const rows = dates.map(
    (date) =>
      '<tr><th scope="row">Period</th><td class="date">' + date + "</td><td>08:30&nbsp;AM</td></tr>",
  );
  return new Response('<table id="schedule" class="release-list">' + rows.join("") + "</table>");
}

function event(title, date, status = "CONFIRMED") {
  return [
    "BEGIN:VEVENT",
    "SUMMARY:" + title,
    "DTSTART;VALUE=DATE-TIME:" + date,
    "STATUS:" + status,
    "END:VEVENT",
    "",
  ].join("\r\n");
}

test("merges simultaneous releases without duplicates, invalid dates or cancelled entries", async (t) => {
  const requests = fixture(t, "2028-01-01T00:00:00Z", (page) => {
    if (page === "cpi.htm")
      return labor("Jan. 12, 2028", "Jan. 12, 2028", "Feb. 30, 2028", "July 14, 2028");
    if (page === "ppi.htm")
      return new Response(
        '<table class="release-list"><tr><td>Period</td><td>May 5, 2028</td><td>8:60 AM</td></tr>' +
          "<tr><td>Period</td><td>June 5, 2028</td><td>(cancelled)</td></tr></table>",
      );
    if (page.endsWith(".ics"))
      return new Response(
        event("Gross Domestic Product", "20280301T133000Z") +
          event("GDP (revision)", "20280301T133000Z") +
          event("Personal Income and\r\n  Outlays", "20280301T133000Z") +
          event("Gross Domestic Product", "20280230T133000Z") +
          event("Gross Domestic Product", "20280401T133000Z", "CANCELLED"),
      );
    if (page === "fomccalendars.htm")
      return new Response(
        '2028 FOMC Meetings<div class="fomc-meeting__month"><strong>Apr/May</strong></div><div class="fomc-meeting__date">30 &ndash; 1</div>',
      );
    throw Error("offline");
  });
  const rows = await getCalendar();
  assert.equal(requests.length, 5);
  assert.equal(new Set(requests.map(({ url }) => url)).size, 5);
  assert.ok(requests.every(({ next, redirect }) => next.revalidate === 21600 && redirect === "error"));
  assert.deepEqual(
    rows.map(({ eventKind, time, source }) => [eventKind, new Date(time).toISOString(), source]),
    [
      ["cpi", "2028-01-12T13:30:00.000Z", "BLS"],
      ["gdp", "2028-03-01T13:30:00.000Z", "BEA"],
      ["pce", "2028-03-01T13:30:00.000Z", "BEA"],
      ["fomc", "2028-05-01T00:00:00.000Z", "Federal Reserve"],
      ["cpi", "2028-07-14T12:30:00.000Z", "BLS"],
    ],
  );
  assert.equal(rows[3].dateOnly, true);
  assert.ok(rows.every((item) => !item.backup));
  assert.equal(rows[0].url, "https://www.bls.gov/schedule/news_release/cpi.htm");
  assert.equal(rows[1].url, "https://www.bea.gov/news/schedule");
  assert.equal(rows[3].url, "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm");
});

test("national GDP excludes state, county and Puerto Rico releases in the same BEA calendar", async (t) => {
  fixture(t, "2028-01-01T00:00:00Z", (page) => {
    if (!page.endsWith(".ics")) return new Response(null, { status: 503 });
    return new Response(
      event("Gross Domestic Product by State", "20280102T133000Z") +
        event("Gross Domestic Product by County", "20280103T133000Z") +
        event("Gross Domestic Product for Puerto Rico", "20280104T133000Z") +
        event("Gross Domestic Product", "20280105T133000Z") +
        event("GDP (Third Estimate)", "20280106T133000Z") +
        event("Gross Domestic Product (Third Estimate)", "20280107T133000Z"),
    );
  });
  const rows = await getCalendar();
  assert.deepEqual(
    rows.map(({ eventKind, time }) => [eventKind, new Date(time).getUTCDate()]),
    [
      ["gdp", 5],
      ["gdp", 6],
      ["gdp", 7],
    ],
  );
});

test("concurrent reads share one deadline, keep ready schedules and allow retry after a stalled body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = Promise.withResolvers();
  let stalled = true;
  const requests = fixture(t, "2027-01-01T00:00:00Z", (page) => {
    if (page === "cpi.htm" && stalled) return { ok: true, text: () => delayed.promise };
    if (page === "empsit.htm" && stalled) return new Promise(() => {});
    if (page === "ppi.htm") return labor("Jan. 14, 2027");
    if (page === "cpi.htm") return labor("Jan. 13, 2027");
    return new Response(null, { status: 503 });
  });
  const first = getCalendar();
  const second = getCalendar();
  await settle();
  assert.equal(requests.length, 5);
  t.mock.timers.tick(2000);
  const rows = await first;
  assert.deepEqual(await second, rows);
  assert.ok(requests.every(({ signal }) => signal.aborted));
  assert.deepEqual(
    rows.filter((item) => !item.backup).map(({ eventKind }) => eventKind),
    ["ppi"],
  );
  assert.equal(rows.filter((item) => item.backup && item.eventKind === "cpi").length, 2);
  assert.equal(rows.filter((item) => item.backup && item.eventKind === "jobs").length, 2);
  stalled = false;
  const next = await getCalendar();
  assert.equal(requests.length, 10);
  assert.deepEqual(
    next.filter((item) => item.eventKind === "cpi").map(({ backup }) => backup),
    [false],
  );
  delayed.resolve("");
  await settle();
  t.mock.timers.tick(2000);
  assert.ok(requests.slice(5).every(({ signal }) => !signal.aborted));
});

test("past-only schedules use unexpired saved dates and date-only meetings last through the UTC day", async (t) => {
  fixture(t, "2027-01-27T23:59:59Z", (page) =>
    page === "fomccalendars.htm"
      ? new Response(
          '2026 FOMC Meetings<div class="fomc-meeting__month"><strong>January</strong></div><div class="fomc-meeting__date">27-28</div>',
        )
      : labor("Jan. 01, 2026"),
  );
  const rows = await getCalendar();
  assert.ok(rows.every(({ backup }) => backup));
  assert.deepEqual(
    rows.map(({ eventKind }) => eventKind),
    ["fomc", "jobs", "cpi", "ppi", "fomc"],
  );
  assert.equal(rows[0].time, Date.UTC(2027, 0, 27));
  assert.equal(rows[0].dateOnly, true);
});

test("an explicit cancellation cannot be replaced by an older saved release", async (t) => {
  fixture(t, "2026-12-22T00:00:00Z", (page) => {
    if (page.endsWith(".ics"))
      return new Response(event("Gross Domestic Product", "20261223T133000Z", "CANCELLED"));
    if (page === "cpi.htm")
      return new Response(
        '<table class="release-list"><tr><td>Period</td><td>Jan. 13, 2027</td><td>Postponed</td></tr></table>',
      );
    return new Response(null, { status: 503 });
  });
  const rows = await getCalendar();
  assert.ok(rows.every(({ eventKind }) => eventKind !== "gdp"));
  assert.ok(rows.some(({ eventKind, backup }) => eventKind === "pce" && backup));
  assert.deepEqual(
    rows.filter(({ eventKind }) => eventKind === "cpi").map(({ time }) => time),
    [Date.UTC(2027, 1, 11, 13, 30)],
  );
});

test("a total stall with expired backups returns no invented dates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fixture(t, "2027-03-18T00:00:00Z", () => new Promise(() => {}));
  const pending = getCalendar();
  t.mock.timers.tick(2000);
  assert.deepEqual(await pending, []);
});
