import { breakEven, estimateExit, liquidation, maxPaperFee, openingFee, type Side } from "./engine";
import { maxLeverage, validLeverage } from "./simulationLimits.mjs";

export type PlanInput = {
  side: Side;
  balance: number;
  riskPct: number;
  entry: number;
  stop: number;
  target: number;
  leverage: number;
  feePct: number;
  exitFeePct: number;
};

export type PlanResult =
  | { ok: false; error: string }
  | {
      ok: true;
      budget: number;
      margin: number;
      notional: number;
      quantity: number;
      loss: number;
      reward: number;
      ratio: number;
      liquidation: number;
      breakEven: number;
      limited: boolean;
      entryFee: number;
      stopFee: number;
      targetFee: number;
    };

const invalid = (error: string) => ({ ok: false, error }) as const;
const outsideRange = "These values are outside the simulator’s supported range.";
const stopError = "The stop is at or beyond liquidation.";
const feeError = "The target does not cover entry and exit fees.";

export function planRisk(input: PlanInput): PlanResult {
  const { side, balance, riskPct, entry, stop, target, leverage, feePct, exitFeePct } = input;
  if (side !== "Long" && side !== "Short") return invalid("Side must be Long or Short.");
  if (!Number.isFinite(balance) || balance < 1)
    return invalid("Available balance must be at least 1 USDT.");
  if (!Number.isSafeInteger(Math.round(balance * 100))) return invalid(outsideRange);
  if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > 100)
    return invalid("Risk must be greater than 0% and at most 100%.");
  if (!validLeverage(leverage))
    return invalid(`Leverage must be a whole number from 1× to ${maxLeverage}×.`);
  if ([feePct, exitFeePct].some((fee) => !Number.isFinite(fee) || fee < 0 || fee > maxPaperFee))
    return invalid(`Each fee must be between 0% and ${maxPaperFee}%.`);
  if ((feePct + exitFeePct) * leverage >= 100) return invalid("Fees consume all margin at entry.");
  if ([entry, stop, target].some((price) => !Number.isFinite(price) || price <= 0))
    return invalid("Entry, stop and target prices must be positive numbers.");

  const long = side === "Long";
  if (long ? stop >= entry : stop <= entry)
    return invalid(`The stop must be ${long ? "below" : "above"} entry for a ${side.toLowerCase()}.`);
  if (long ? target <= entry : target >= entry)
    return invalid(`The target must be ${long ? "above" : "below"} entry for a ${side.toLowerCase()}.`);

  // The simulator's price move and both fees scale linearly with isolated margin.
  const terms = { side, entry, leverage, feePct, exitFeePct };
  const unit = estimateExit({ ...terms, margin: 1 }, stop);
  if (!unit || unit.profit >= 0) return invalid(outsideRange);
  if (unit.liquidated) return invalid(stopError);
  const budget = (balance * riskPct) / 100;
  if (-unit.profit > budget)
    return invalid("The risk budget is too small for the 1 USDT minimum margin.");
  const requested = budget / -unit.profit;

  // Check the nearest cent against the engine, then round down if either cap is exceeded.
  // A direct floor can lose a valid cent when e.g. 1.15 * 100 rounds to 114.999…
  const cents = Math.round(Math.min(balance, requested) * 100);
  let margin = cents / 100;
  let atStop = estimateExit({ ...terms, margin }, stop);
  if (margin > balance || (atStop && -atStop.profit > budget)) {
    margin = (cents - 1) / 100;
    atStop = estimateExit({ ...terms, margin }, stop);
  }
  if (!atStop || margin > balance || -atStop.profit > budget) return invalid(outsideRange);
  if (atStop.liquidated) return invalid(stopError);

  const position = { ...terms, margin };
  const atTarget = estimateExit(position, target);
  const flat = breakEven(position);
  const limit = liquidation(position, entry);
  if (!atTarget || flat === null || !Number.isFinite(limit)) return invalid(outsideRange);
  if (atTarget.profit <= 0 || (long ? target <= flat : target >= flat)) return invalid(feeError);

  const loss = -atStop.profit;
  const reward = atTarget.profit;
  const ratio = reward / loss;
  const notional = margin * leverage;
  const quantity = notional / entry;
  if (!Number.isFinite(quantity) || !Number.isFinite(ratio) || ratio <= 0) return invalid(outsideRange);
  const exitFee = (price: number) => notional * (price / entry) * (exitFeePct / 100);
  return {
    ok: true,
    budget,
    margin,
    notional,
    quantity,
    loss,
    reward,
    ratio,
    liquidation: limit,
    breakEven: flat,
    limited: requested > balance,
    entryFee: openingFee(position),
    stopFee: exitFee(stop),
    targetFee: exitFee(target),
  };
}
