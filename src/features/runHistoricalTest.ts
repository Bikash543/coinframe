"use server";
import { createClient } from "@supabase/supabase-js";
import { archives } from "./historyCatalog";
import { loadArchive, HistoryError } from "./historySource";
import type { Candle } from "@/lib/market";
import { aggregateCandles } from "./archiveCandles";
import { firstPosition, simulateWithChecks } from "./backtestEngine";
import { parseStrategy } from "./strategyText";
import { isPremium, validateRequest, type TestRequest } from "./testWindow";
import { historyLookback, strategyWarmup } from "./strategyWarmup";
import { buildReport, type Report } from "./backtestReport";

import { createTestBudget } from "./testBudget";
const reserve = createTestBudget();

type Reply = { report: Report; error?: never } | { error: string; report?: never };

export async function runHistoricalTest(token: string, input: TestRequest): Promise<Reply> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return { error: "Account verification is unavailable." };
  if (!token || typeof token !== "string" || token.length > 16384)
    return { error: "Log in again to run a backtest." };
  let owner: string;
  let premium = false;
  try {
    // Verify the token and read current server-managed app metadata on every run.
    const auth = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        fetch: (resource, init) =>
          fetch(resource, { ...init, cache: "no-store", signal: AbortSignal.timeout(12000) }),
      },
    });
    // Both reads require the same bearer token. Await both checks before
    // authorizing any archive access or starting a simulation.
    const [{data:{user},error},agreement] = await Promise.all([
      auth.auth.getUser(token),
      auth.rpc("coinframe_agreement_accepted").setHeader("Authorization","Bearer "+token),
    ]);
    if (error || !user?.id || user.is_anonymous)
      return { error: "Could not verify this account. Log in again and retry." };
    if (agreement.error || typeof agreement.data !== "boolean")
      return { error: "Could not verify the risk agreement. Please retry." };
    if (!agreement.data) return { error: "Accept the risk disclosure before running a backtest." };
    owner = user.id;
    premium = isPremium(user);
  } catch {
    return { error: "Could not reach account verification. Retry when connected." };
  }
  if (
    !input ||
    typeof input.symbol !== "string" ||
    !/^[A-Z0-9]{1,20}$/.test(input.symbol) ||
    !Object.hasOwn(archives, input.symbol)
  )
    return { error: "Choose a supported history market." };
  const slot = reserve(owner);
  if ("error" in slot) return { error: slot.error! };
  const archive = archives[input.symbol as keyof typeof archives];
  try {
    const settings = validateRequest(input, archive, premium);
    const strategy = parseStrategy(input.text);
    const { minutes, symbol } = input;
    strategyWarmup(strategy, minutes, settings.start, settings.end, Date.parse(archive.start) / 1000);
    if (firstPosition(settings, strategy.side).immediateStop)
      return { error: "Entry slippage would trigger the stop immediately." };
    const lookback = historyLookback(strategy);
    let base: Candle[];
    try {
      base = await loadArchive(symbol,settings.start,settings.end,minutes,lookback);
    } catch (error) {
      return {
        error:
          error instanceof HistoryError
            ? error.message
            : "Could not read a verified candle archive. Please retry.",
      };
    }
    const first = base[0].time;
    if (first > settings.start || base.at(-1)!.time + 300 < settings.end)
      return { error: "The archive does not cover these dates." };
    // Only the authorized date window supplies signals and fills. Earlier bars can warm up indicators.
    const start = Math.max(0, (settings.start - first) / 300 - lookback * (minutes / 5));
    const window = base.slice(start, (settings.end - first) / 300);
    const bars = minutes === 5 ? window : aggregateCandles(window, minutes);
    const { result, checks } = simulateWithChecks(bars, minutes, strategy, settings);
    return { report: { ...buildReport(result, bars, strategy.side, settings), checks } };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not run this backtest." };
  } finally {
    slot.release();
  }
}
