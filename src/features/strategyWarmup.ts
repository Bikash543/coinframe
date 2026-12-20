import type { Clause, Operand, Strategy } from "./strategyText";

// Number of earlier candles needed before this candle can yield a comparison.
// RSI counts price changes, and the two price channels exclude this candle.
function priorBars(value: Operand) {
  if (!("period" in value)) return 0;
  switch (value.kind) {
    case "rsi":
    case "highest":
    case "lowest":
      return value.period;
    default:
      return value.period - 1;
  }
}

type Readiness = { first: number; full: number };

function readiness(clauses: Clause[], any = false): Readiness {
  const parts = clauses.map((item): Readiness => {
    if ("any" in item) return readiness(item.any, true);
    if ("all" in item) return readiness(item.all);
    const cross = item.op === "crossAbove" || item.op === "crossBelow";
    const first = Math.max(priorBars(item.left), priorBars(item.right)) + Number(cross);
    return { first, full: first };
  });
  // An OR group can already match while its longer alternatives are warming up.
  return {
    first: (any ? Math.min : Math.max)(...parts.map((part) => part.first)),
    full: Math.max(...parts.map((part) => part.full)),
  };
}

// Inputs are validated, UTC-aligned seconds. The end boundary is exclusive.
export function strategyWarmup(
  strategy: Strategy,
  minutes: number,
  start: number,
  end: number,
  firstAvailable: number,
) {
  const step = minutes * 60;
  // Mirror the archive slice in runHistoricalTest. Only the selected window can trade.
  const earlier = Math.min(2500, Math.floor((start - firstAvailable) / step));
  const count = Math.floor((end - start) / step);
  if (count < 2) throw Error("Select at least two candles to allow a next-open fill.");
  const lastSignal = earlier + count - 2; // The last candle can fill but cannot signal.
  const warnings: string[] = [];

  function check(label: string, clauses: Clause[], firstSignal: number) {
    const { first, full } = readiness(clauses);
    if (first > lastSignal)
      throw Error(
        `${label} needs at least ${first + 2} candles including the fill. Only ${earlier + count} are available with prior history. Use shorter periods, a smaller timeframe or a later end date.`,
      );
    if (full > lastSignal) {
      warnings.push(`Some ${label.toLowerCase()} alternatives never have enough history to trigger.`);
    } else if (full > firstSignal) {
      const delay = full - firstSignal;
      const unit = delay === 1 ? "candle" : "candles";
      warnings.push(`${label} indicators need ${delay} more ${unit} to finish warming up.`);
    }
    return Math.max(firstSignal, first);
  }

  const entry = check("Entry", strategy.entry, earlier);
  if (strategy.exit.length) {
    // A position first exists on the bar after the entry signal. A two-bar
    // test still permits an entry, a protective exit and a final valuation.
    if (entry === lastSignal)
      warnings.push("The first possible entry fills on the last candle, leaving no time for an exit rule.");
    else check("Exit", strategy.exit, entry + 1);
  }
  return { warning: warnings.join(" ") };
}
