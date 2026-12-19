import { writeFile } from "node:fs/promises";

// Historical publication dates, in America/New_York. See README for official schedules.
// Keep the release date, not the month the statistics describe. Omit canceled releases.
const dates = {
  cpi: `
2024-01-11 2024-02-13 2024-03-12 2024-04-10 2024-05-15 2024-06-12 2024-07-11 2024-08-14 2024-09-11 2024-10-10 2024-11-13 2024-12-11
2025-01-15 2025-02-12 2025-03-12 2025-04-10 2025-05-13 2025-06-11 2025-07-15 2025-08-12 2025-09-11 2025-10-24 2025-12-18
2026-01-13 2026-02-13 2026-03-11 2026-04-10 2026-05-12 2026-06-10 2026-07-14 2026-08-12 2026-09-11 2026-10-14 2026-11-10 2026-12-10`,
  ppi: `
2024-01-12 2024-02-16 2024-03-14 2024-04-11 2024-05-14 2024-06-13 2024-07-12 2024-08-13 2024-09-12 2024-10-11 2024-11-14 2024-12-12
2025-01-14 2025-02-13 2025-03-13 2025-04-11 2025-05-15 2025-06-12 2025-07-16 2025-08-14 2025-09-10 2025-11-25
2026-01-14 2026-01-30 2026-02-27 2026-03-18 2026-04-14 2026-05-13 2026-06-11 2026-07-15 2026-08-13 2026-09-10 2026-10-15 2026-11-13 2026-12-15`,
  jobs: `
2024-01-05 2024-02-02 2024-03-08 2024-04-05 2024-05-03 2024-06-07 2024-07-05 2024-08-02 2024-09-06 2024-10-04 2024-11-01 2024-12-06
2025-01-10 2025-02-07 2025-03-07 2025-04-04 2025-05-02 2025-06-06 2025-07-03 2025-08-01 2025-09-05 2025-11-20 2025-12-16
2026-01-09 2026-02-11 2026-03-06 2026-04-03 2026-05-08 2026-06-05 2026-07-02 2026-08-07 2026-09-04 2026-10-02 2026-11-06 2026-12-04`,
  gdp: `
2024-01-25 2024-02-28 2024-03-28 2024-04-25 2024-05-30 2024-06-27 2024-07-25 2024-08-29 2024-09-26 2024-10-30 2024-11-27 2024-12-19
2025-01-30 2025-02-27 2025-03-27 2025-04-30 2025-05-29 2025-06-26 2025-07-30 2025-08-28 2025-09-25 2025-12-23
2026-01-22 2026-02-20 2026-03-13 2026-04-09 2026-04-30 2026-05-28 2026-06-25 2026-07-30 2026-08-26 2026-09-30 2026-10-29 2026-11-25`,
  pce: `
2024-01-26 2024-02-29 2024-03-29 2024-04-26 2024-05-31 2024-06-28 2024-07-26 2024-08-30 2024-09-27 2024-10-31 2024-11-27 2024-12-20
2025-01-31 2025-02-28 2025-03-28 2025-04-30 2025-05-30 2025-06-27 2025-07-31 2025-08-29 2025-09-26 2025-12-05
2026-01-22 2026-02-20 2026-03-13 2026-04-09 2026-04-30 2026-05-28 2026-06-25 2026-07-30 2026-08-26 2026-09-30 2026-10-29 2026-11-25`,
  fomc: `
2024-01-31 2024-03-20 2024-05-01 2024-06-12 2024-07-31 2024-09-18 2024-11-07 2024-12-18
2025-01-29 2025-03-19 2025-05-07 2025-06-18 2025-07-30 2025-09-17 2025-10-29 2025-12-10
2026-01-28 2026-03-18 2026-04-29 2026-06-17 2026-07-29 2026-09-16 2026-10-28 2026-12-09`,
};
const latePce = new Set(["2024-11-27", "2025-04-30", "2025-12-05", "2026-01-22"]);
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  timeZoneName: "longOffset",
});
function publication(day, kind) {
  const offset = eastern
    .formatToParts(new Date(day + "T12:00Z"))
    .find((p) => p.type === "timeZoneName")
    .value.slice(3);
  const clock = kind === "fomc" ? "14:00" : kind === "pce" && latePce.has(day) ? "10:00" : "08:30";
  const time = Date.parse(day + "T" + clock + offset);
  if (!Number.isFinite(time) || time + 3600000 > Date.now())
    throw Error("Invalid or unfinished window: " + day);
  return time;
}
const halfHour = 1800000;
async function reaction(time) {
  const url = new URL("https://data-api.binance.vision/api/v3/klines");
  url.search = new URLSearchParams({
    symbol: "BTCUSDT",
    interval: "30m",
    startTime: String(time - halfHour),
    limit: "3",
  });
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error("Binance returned " + response.status);
  const candles = await response.json();
  if (
    !Array.isArray(candles) ||
    candles.length !== 3 ||
    !candles.every(
      (bar, i) =>
        bar[0] === time + (i - 1) * halfHour &&
        bar[6] === time + i * halfHour - 1 &&
        Number.isFinite(+bar[4]) &&
        +bar[4] > 0,
    )
  )
    throw Error("Unexpected candles for " + time);
  // Last close before publication vs close 60 minutes after publication.
  return Math.sign(Number(candles[2][4]) - Number(candles[0][4]));
}
const observed = new Map();
const summary = {};
for (const [kind, days] of Object.entries(dates)) {
  const sample = days.trim().split(/\s+/);
  if (new Set(sample).size !== sample.length) throw Error("Duplicate release in " + kind);
  const group = { up: 0, down: 0, flat: 0, first: sample[0], last: sample.at(-1) };
  for (const day of sample) {
    const time = publication(day, kind);
    if (!observed.has(time)) observed.set(time, await reaction(time));
    const change = observed.get(time);
    group[change === 1 ? "up" : change === -1 ? "down" : "flat"]++;
  }
  summary[kind] = group;
  console.log(kind, group);
}
// Keep the last complete snapshot if any request fails.
await writeFile(
  new URL("../src/lib/eventHistory.json", import.meta.url),
  JSON.stringify(summary, null, 2) + "\n",
);
