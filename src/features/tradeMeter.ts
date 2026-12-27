import type { Ticker } from "@/lib/market";
import type { Reference } from "./sentiment";

export type Side = "buy" | "sell" | "wait";
type Move = { symbol: string; four: number; day: number };
const validMove = (v: number) => Number.isFinite(v) && v > -100;
const enough = (n: number, total: number) => n * 100 >= total * 60;

// Require substantial participation in both windows. A single outlier has one vote.
export function coreMeter(moves: Move[]) {
  const unique = new Map<string, Move>();
  for (const item of moves) {
    if (item.symbol && !unique.has(item.symbol) && validMove(item.four) && validMove(item.day))
      unique.set(item.symbol, item);
  }
  const core = [...unique.values()];
  const count = core.length;
  const leaders = core.filter((m) => m.symbol === "BTC" || m.symbol === "ETH");
  function supports(m: Move, sign: number) {
    return sign * m.four >= 0.25 - 1e-9 && sign * m.day >= 0.5 - 1e-9;
  }
  const buyers = core.filter((m) => supports(m, 1)).length;
  const sellers = core.filter((m) => supports(m, -1)).length;
  const leadersReady = leaders.length === 2;
  const ready = count >= 18 && leadersReady;
  const aligned: Side = !leadersReady
    ? "wait"
    : leaders.every((m) => supports(m, 1))
      ? "buy"
      : leaders.every((m) => supports(m, -1))
        ? "sell"
        : "wait";
  const side: Side =
    ready && aligned !== "wait" && enough(aligned === "buy" ? buyers : sellers, count)
      ? aligned
      : "wait";
  return { side, ready, leadersReady, aligned, buyers, sellers, count };
}

export function tradeMeter(
  tickers: Ticker[],
  opens: Map<string, Reference> | undefined,
  now: number,
  tracked: readonly string[],
  live: boolean,
  liquidity: string | null,
  universe?: ReadonlySet<string>,
) {
  // Count each market once, even when a snapshot overlaps the stream.
  const latest = new Map<string, Ticker>();
  const clockReady = Number.isFinite(now) && now > 0;
  for (const t of tickers) {
    if (
      !clockReady ||
      !t?.symbol ||
      (universe && !universe.has(t.symbol)) ||
      !Number.isSafeInteger(t.asOf) ||
      t.asOf <= 0 ||
      t.asOf > now + 5_000 ||
      now - t.asOf > 90_000 ||
      !Number.isFinite(t.price) ||
      t.price <= 0 ||
      !validMove(t.change) ||
      (latest.get(t.symbol)?.asOf ?? 0) >= t.asOf
    )
      continue;
    latest.set(t.symbol, t);
  }

  const matched: Move[] = [];
  let outsideWindow = 0;
  let expired = 0;
  for (const t of latest.values()) {
    const ref = opens?.get(t.symbol);
    if (
      !ref ||
      ref.symbol !== t.symbol ||
      !Number.isFinite(ref.open) ||
      ref.open <= 0 ||
      !Number.isSafeInteger(ref.time) ||
      ref.time <= 0
    )
      continue;
    const offset = now - ref.time - 14_400_000;
    if (Math.abs(offset) > 300_000) {
      outsideWindow++;
      if (offset > 0) expired++;
      continue;
    }
    const four = (t.price / ref.open - 1) * 100;
    if (validMove(four)) matched.push({ symbol: t.symbol, four, day: t.change });
  }

  const count = matched.length;
  const coverage = {
    sampled: clockReady && live && !!opens,
    fresh: latest.size,
    outsideWindow,
    missingOpen: latest.size - count - outsideWindow,
  };
  const core = coreMeter(matched.filter((m) => tracked.includes(m.symbol)));
  const rising = matched.filter((m) => m.four > 0 && m.day > 0).length;
  const falling = matched.filter((m) => m.four < 0 && m.day < 0).length;
  const flat = matched.filter((m) => m.four === 0 || m.day === 0).length;
  // Breadth remains observable when core or liquidity confirmation is missing.
  const score = live && count >= 400 ? Math.round(((rising - falling) * 100) / count) : null;
  const result = (side: Side, label: string, reason: string) => ({
    side,
    label,
    reason,
    core,
    score,
    count,
    rising,
    falling,
    flat,
    coverage,
  });
  if (!clockReady) return result("wait", "Loading", "Waiting for market time.");
  if (!live) return result("wait", "No live feed", "Breadth is hidden until the market feed is live.");
  if (!opens) return result("wait", "Loading", "Checking 4h opening prices.");
  if (score === null) {
    if (!latest.size)
      return result("wait", "No fresh quotes", "Quotes must be no more than 90 seconds old.");
    if (expired === latest.size)
      return result("wait", "Stale 4h data", "All opening prices are older than 4h 5m.");
    if (!count)
      return result("wait", "No 4h matches", "Waiting for 4h opening prices that match current quotes.");
    return result(
      "wait",
      "Partial data",
      count + " of the required 400 pairs have data for both periods.",
    );
  }
  if (!core.ready)
    return result(
      "wait",
      "Core incomplete",
      core.leadersReady ? "At least 18 core pairs are required." : "BTC and ETH both need fresh data.",
    );
  const direction = enough(rising, count) ? "buy" : enough(falling, count) ? "sell" : null;
  if (!direction)
    return result(
      "wait",
      "Mixed",
      flat === count
        ? "Every pair was flat in at least one period."
        : "Neither direction reached 60% agreement across both periods.",
    );
  if (core.aligned !== direction)
    return result("wait", "Unconfirmed", "BTC and ETH do not both confirm the move.");
  if (core.side !== direction)
    return result("wait", "Unconfirmed", "Fewer than 60% of core pairs confirm the move.");
  if (liquidity !== "Moderate" && liquidity !== "High")
    return liquidity === "Low"
      ? result("wait", "Low liquidity", "A bias requires moderate or high liquidity.")
      : result("wait", "Awaiting depth", "Waiting for fresh order books.");
  return result(
    direction,
    direction === "buy" ? "Bullish bias" : "Bearish bias",
    "4h and 24h trends agree across the market and core pairs.",
  );
}
