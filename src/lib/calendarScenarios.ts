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

export function isUpcoming(item: { time: number; dateOnly?: boolean }, now: number) {
  return item.time + (item.dateOnly ? 86400000 : 0) > now;
}

type History = { up: number; down: number; flat: number; first: string; last: string };

// Empirical probabilities of a BTC move, independent of the hypothetical scenarios.
export function reactionOdds(history?: History) {
  if (!history) return null;
  const { up, down, flat, first, last } = history;
  const total = up + down + flat;
  if (![up, down, flat].every((n) => Number.isSafeInteger(n) && n >= 0) || total < 12) return null;
  const bullish = Math.round((1000 * up) / total) / 10;
  const bearish = flat ? Math.round((1000 * down) / total) / 10 : Math.round((100 - bullish) * 10) / 10;
  return { total, bullish, bearish, flat, first, last };
}

// Some FOMC meetings straddle two months. The published range ends in the second one.
export function meetingEnd(year: string, months: string, day: string) {
  const end = months.split("/").at(-1)?.trim();
  if (!end || !/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(day)) return null;
  const names = [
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
  const month = names.findIndex(
    (name) => name === end.toLowerCase() || name.slice(0, 3) === end.toLowerCase(),
  );
  if (month < 0 || +day <= 0) return null;
  const time = Date.UTC(+year, month, +day);
  return new Date(time).getUTCMonth() === month ? time : null;
}
