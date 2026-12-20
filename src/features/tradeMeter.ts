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
  const ready = count >= 18 && leaders.length === 2;
  const aligned: Side =
    leaders.length !== 2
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
  return { side, ready, aligned, buyers, sellers, count };
}

export function tradeMeter(
  tickers: Ticker[],
  opens: Map<string, Reference>,
  now: number,
  tracked: readonly string[],
  live: boolean,
  liquidity: string | null,
) {
  const moves = new Map<string, Move>();
  const wait: Side = "wait";
  for (const t of tickers) {
    const ref = opens.get(t.symbol);
    if (
      !ref ||
      !t.symbol ||
      moves.has(t.symbol) ||
      !Number.isFinite(now) ||
      now <= 0 ||
      !Number.isFinite(t.asOf) ||
      t.asOf > now + 5000 ||
      now - t.asOf > 90000 ||
      !(ref.open > 0) ||
      !Number.isFinite(ref.time) ||
      Math.abs(now - ref.time - 14400000) > 300000 ||
      !validMove(t.change) ||
      !(t.price > 0)
    )
      continue;
    const four = (t.price / ref.open - 1) * 100;
    if (validMove(four)) moves.set(t.symbol, { symbol: t.symbol, four, day: t.change });
  }
  const matched = Array.from(moves.values());
  const count = matched.length;
  const core = coreMeter(matched.filter((m) => tracked.includes(m.symbol)));
  const rising = matched.filter((m) => m.four > 0 && m.day > 0).length;
  const falling = matched.filter((m) => m.four < 0 && m.day < 0).length;
  const ready = live && count >= 400;
  // Signed share of the common sample in agreement across both horizons.
  const score = ready ? Math.round(((rising - falling) * 100) / count) : null;
  const direction: Side = !ready
    ? wait
    : enough(rising, count)
      ? "buy"
      : enough(falling, count)
        ? "sell"
        : wait;
  const result = (side: Side, reason: string) => ({ side, reason, core, score, count, rising, falling });
  if (!live) return result(wait, "Waiting for the live market feed.");
  if (count < 400) return result(wait, "Need 400 fresh pairs with both timeframes.");
  if (!core.ready) return result(wait, "Waiting for BTC, ETH and 18 core pairs in total.");
  if (direction === wait) return result(wait, "Fewer than 60% of pairs agree across both windows.");
  if (core.aligned !== direction) return result(wait, "BTC and ETH do not both confirm the move.");
  if (core.side !== direction) return result(wait, "Too few core pairs confirm the move.");
  if (liquidity !== "Moderate" && liquidity !== "High")
    return result(
      wait,
      liquidity === "Low" ? "Overall liquidity is low." : "Waiting for fresh order books.",
    );
  return result(direction, "4h and 24h trends agree · Paper trading only.");
}
