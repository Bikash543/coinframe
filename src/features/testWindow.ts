import { maxLeverage, validLeverage } from "./simulationLimits.mjs";
import type { TestSettings } from "./backtestEngine";
export type Archive = { start: string; end: string };
export type TestRequest = Archive &
  Omit<TestSettings, "start" | "end"> & { symbol: string; minutes: number; text: string };
export const day = 86400;
export const isoDay = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);
export function dayTime(date: string) {
  if (typeof date !== "string" || !/^20\d\d-\d\d-\d\d$/.test(date)) throw Error("Select both dates.");
  const parsed = Date.parse(date + "T00:00:00Z") / 1000;
  if (!Number.isFinite(parsed) || isoDay(parsed) !== date) throw Error("Choose a valid calendar date.");
  return parsed;
}

// Both UI dates are inclusive. Jan 1–Mar 31 is three months. Clamp the
// exclusive anniversary to a shorter month before subtracting one day.
export function lastFreeDay(start: string) {
  const date = new Date(dayTime(start) * 1000);
  const y = date.getUTCFullYear(),
    m = date.getUTCMonth() + 3;
  return isoDay(Math.min(Date.UTC(y, m, date.getUTCDate()), Date.UTC(y, m + 1, 0)) / 1000 - day);
}

export function rangeFor(archive: Archive, months: number) {
  const until = new Date((dayTime(archive.end) + day) * 1000);
  const y = until.getUTCFullYear(),
    m = until.getUTCMonth() - months;
  const start = isoDay(Math.min(Date.UTC(y, m, until.getUTCDate()), Date.UTC(y, m + 1, 0)) / 1000);
  return { start: start < archive.start ? archive.start : start, end: archive.end };
}

export function isPremium(user: { app_metadata?: Record<string, unknown> } | null) {
  return user?.app_metadata?.plan === "premium";
}

export function testWindow(input: Archive, archive: Archive, premium: boolean) {
  const start = dayTime(input.start),
    end = dayTime(input.end) + day;
  if (end <= start) throw Error("The end date must be on or after the start date.");
  if (start < dayTime(archive.start) || end > dayTime(archive.end) + day)
    throw Error("Select dates inside the downloaded history.");
  if (!premium && input.end > lastFreeDay(input.start))
    throw Error(
      "Free includes up to 3 months per test. Choose an end date on or before " +
        lastFreeDay(input.start) +
        ". Premium is coming soon.",
    );
  return { start, end };
}
export function validateRequest(input: TestRequest, archive: Archive, premium: boolean): TestSettings {
  const { start, end } = testWindow(input, archive, premium);
  if (![5, 15, 60, 240, 1440].includes(input.minutes)) throw Error("Select a supported timeframe.");
  if (end - start < 2 * input.minutes * 60) throw Error("Select at least two candles.");
  if (typeof input.text !== "string" || input.text.length > 2000)
    throw Error("Use a strategy of up to 2,000 characters.");
  const { balance, leverage, risk, stop, reward, fee } = input;
  if (![balance, leverage, risk, stop, reward, fee].every(Number.isFinite))
    throw Error("Complete all trade settings.");
  if (balance < 0.01 || balance > 1e12)
    throw Error("Starting balance must be between 0.01 and 1 trillion USDT.");
  if (!validLeverage(leverage))
    throw Error("Choose leverage from 1× to " + maxLeverage + "×.");
  if (risk <= 0 || risk > 100) throw Error("Use a risk per trade above 0% and at most 100%.");
  if (fee < 0 || fee > 5) throw Error("Use a fee of 0% to 5% per side.");
  if (stop <= 0 || stop >= 100 / leverage)
    throw Error("Choose a smaller positive stop distance or lower the leverage.");
  if (reward <= 0 || reward > 100) throw Error("Choose a reward multiple above 0 and at most 100.");
  const { slippageBps = 0 } = input;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 100)
    throw Error("Use 0 to 100 whole basis points of slippage per market fill.");
  const { maxHoldBars = 0 } = input;
  if (!Number.isSafeInteger(maxHoldBars) || maxHoldBars < 0 || maxHoldBars > 288)
    throw Error("Use 1 to 288 candles for a timed exit, or 0 to turn it off.");
  return { start, end, balance, leverage, risk, stop, reward, fee, slippageBps, maxHoldBars };
}

// Step through complete calendar months when possible. Custom windows move by
// their inclusive day count. Never silently cut off a requested period.
export function adjacentWindow(
  current: Archive,
  archive: Archive,
  premium: boolean,
  direction: -1 | 1,
): Archive | null {
  try {
    const { start, end } = testWindow(current, archive, premium);
    const from = new Date(start * 1000),
      until = new Date(end * 1000);
    const span = end - start;
    let next: Archive;
    if (from.getUTCDate() === 1 && until.getUTCDate() === 1) {
      const months =
        12 * (until.getUTCFullYear() - from.getUTCFullYear()) + until.getUTCMonth() - from.getUTCMonth();
      const shift = (date: Date) =>
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + direction * months, 1) / 1000;
      next = { start: isoDay(shift(from)), end: isoDay(shift(until) - day) };
    } else next = { start: isoDay(start + direction * span), end: isoDay(end + direction * span - day) };
    testWindow(next, archive, premium);
    return next;
  } catch {
    return null;
  }
}
