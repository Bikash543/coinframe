// The schedules contain dates, not actual releases or market expectations.
// Each scenario is a conditional example, independent of the headline classifier.
export const scenarios = {
  gdp: {
    Bullish: "Growth holds up while inflation eases and rate expectations stay low.",
    Bearish: "Growth falls well short of expectations and recession fears rise.",
  },
  pce: {
    Bullish: "Core PCE inflation is lower than expected and spending stays steady.",
    Bearish: "Core PCE inflation exceeds forecasts and investors expect fewer rate cuts.",
  },
  jobs: {
    Bullish: "Wage growth cools while hiring holds steady and unemployment stays low.",
    Bearish: "Hiring slows sharply and a jump in unemployment raises recession fears.",
  },
  cpi: {
    Bullish: "Consumer prices rise less than expected and bond yields fall.",
    Bearish: "Inflation runs hotter than expected and bond yields rise.",
  },
  ppi: {
    Bullish: "Producer prices rise less than expected, easing concerns about future inflation.",
    Bearish: "Producer prices rise faster than expected, adding to inflation concerns.",
  },
  fomc: {
    Bullish: "The Fed signals lower rates than markets expected and demand for riskier assets grows.",
    Bearish: "The Fed signals rates could stay high for longer than markets expected.",
  },
} as const;

export type EventKind = keyof typeof scenarios;
export type ScenarioView = "All events" | "Bullish" | "Bearish";

export function calendarScenarios(kind: EventKind | undefined, view: ScenarioView) {
  if (!kind || !Object.hasOwn(scenarios, kind)) return [];
  const sides = ["Bullish", "Bearish"] as const;
  return sides
    .filter((side) => view === "All events" || view === side)
    .map((side) => ({ side, condition: scenarios[kind][side] }));
}

const dayMs = 86_400_000;

function validTime(time: number) {
  // JavaScript dates support 100 million days on either side of the Unix epoch.
  return Number.isFinite(time) && Math.abs(time) <= 100_000_000 * dayMs;
}

export function isUpcoming(item: { time: number; dateOnly?: boolean }, now: number) {
  if (!validTime(item.time) || !validTime(now)) return false;
  return item.dateOnly === true
    ? Math.floor(item.time / dayMs) >= Math.floor(now / dayMs)
    : item.time > now;
}

function utcDay(date: string) {
  if (typeof date !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return null;
  const time = Date.parse(date);
  // Date.parse can silently roll invalid dates into the next month.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : null;
}

type History = { up: number; down: number; flat: number; first: string; last: string };

// Empirical probabilities of a BTC move, independent of the hypothetical scenarios.
export function reactionOdds(history?: History) {
  if (!history) return null;
  const { up, down, flat, first, last } = history;
  if (![up, down, flat].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const total = up + down + flat;
  if (!Number.isSafeInteger(total) || total < 12) return null;

  const start = utcDay(first);
  const end = utcDay(last);
  // The history importer counts each publication date once per category.
  if (start === null || end === null || total > (end - start) / dayMs + 1) return null;

  const upTenths = Math.round((1000 * up) / total);
  const downTenths = flat ? Math.round((1000 * down) / total) : 1000 - upTenths;
  return { total, bullish: upTenths / 10, bearish: downTenths / 10, flat, first, last };
}

const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function monthIndex(label: string) {
  const month = label.trim().toLowerCase();
  return monthNames.findIndex((name) => name === month || name.slice(0, 3) === month);
}

// Some FOMC meetings straddle two months. The published range ends in the second one.
export function meetingEnd(year: string, months: string, day: string) {
  if (typeof year !== "string" || typeof months !== "string" || typeof day !== "string") return null;
  if (!/^\d{1,2}$/.test(day)) return null;
  const parts = months.split("/");
  if (parts.length > 2) return null;
  const [start, end = start] = parts.map(monthIndex);
  if (start < 0 || (parts.length === 2 && end !== (start + 1) % 12)) return null;
  const month = String(end + 1).padStart(2, "0");
  return utcDay(year + "-" + month + "-" + day.padStart(2, "0"));
}
