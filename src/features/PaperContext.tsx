"use client";
import { createContext, useState, useEffect, useContext } from "react";
import { INTERVALS, venue, type Candle } from "@/lib/market";
import {
  createFundingFeed,
  createGateReferences,
  knownFunding,
  knownReference,
  type FundingData,
} from "./paperFunding";
import type { Account, Order, Side } from "./engine";
import type { DerivativesSnapshot } from "@/lib/derivatives";
import { againstTrend, chartTrend } from "./signals";
import s from "./paperContext.module.css";

export function usePaperFunding(account: Account | undefined | null, selected: string) {
  const [funding, setFunding] = useState<FundingData>(() => new Map());
  const [feed] = useState(() => createFundingFeed(setFunding, venue));
  // Keep the selected contract first, even when the account spans several batches.
  const key = [
    selected,
    ...(account?.positions ?? []).filter((p) => p.fundingEnabled).map((p) => p.symbol),
  ]
    .filter(Boolean)
    .join(",");
  useEffect(() => feed.stop, [feed]);
  useEffect(() => feed.select(key ? key.split(",") : []), [feed, key]);
  return funding;
}

type Context = { funding: FundingData; interval: number; candles: Candle[] };
export const PaperContext = createContext<Context | null>(null);
// A separate indicative quote when Binance is offline. This component has
// no access to the account or the Binance settlement cache.
function GateReference({ symbol, now }: { symbol: string; now: number }) {
  const [quotes, setQuotes] = useState<Map<string, DerivativesSnapshot["funding"]>>(() => new Map());
  const [feed] = useState(() => createGateReferences(setQuotes));
  useEffect(() => feed.stop, [feed]);
  useEffect(() => feed.select(symbol ? [symbol] : []), [feed, symbol]);
  const estimate = knownReference(quotes.get(symbol), now);
  if (!estimate) return null;
  return (
    <span className={s.reference}>
      Gate estimate {estimate.rate > 0 ? "+" : ""}
      {(estimate.rate * 100).toFixed(4)}% · {new Date(estimate.next).toISOString().slice(11, 16)} UTC ·
      Reference only
    </span>
  );
}

export function FundingPanel({ symbol, now }: { symbol: string; now: number }) {
  const funding = useContext(PaperContext)?.funding;
  const reading = knownFunding(funding, symbol, now);
  const state = funding?.get(symbol);
  return (
    <details className={s.funding}>
      <summary>
        Binance funding ·{" "}
        {reading
          ? (reading.rate > 0 ? "+" : "") +
            (100 * reading.rate).toFixed(4) +
            "% · " +
            new Date(reading.nextFundingTime).toISOString().slice(11, 16) +
            " UTC"
          : state === "unsupported"
            ? "No matching contract"
            : state || !funding || !symbol
              ? "Unavailable"
              : "Checking…"}
        <GateReference symbol={typeof state === "string" ? symbol : ""} now={now} />
      </summary>
      <p>
        {reading
          ? (reading.rate === 0
              ? "Flat rate."
              : reading.rate > 0
                ? "Longs pay shorts."
                : "Shorts pay longs.") + " Next rate is indicative. "
          : "A Gate estimate never changes your paper balance. "}
        Paper fills use spot prices. Funding uses Binance USDT perpetual marks and settled rates while a
        position is open. Missing settlements are flagged in the journal.
      </p>
    </details>
  );
}

export function useTrendWarning(order: (side: Side) => Order, now: number) {
  const context = useContext(PaperContext);
  const [pending, setWarning] = useState<{ side: Side; stamp: string; message: string } | null>(null);
  function conflict(input: Order, time: number) {
    if (!context) return null;
    const { candles, interval } = context;
    const trend = chartTrend(candles, interval, time);
    if (!trend || !againstTrend(trend.direction, input.side)) return null;
    return {
      side: input.side,
      stamp: JSON.stringify([interval, trend.closedAt, input]),
      message:
        "This " +
        input.side.toLowerCase() +
        " goes against the " +
        INTERVALS.get(interval) +
        " " +
        trend.direction.toLowerCase() +
        " trend on the last closed candle.",
    };
  }
  // Edits on the chart and changes of interval bypass the form's change event.
  const current = pending && conflict(order(pending.side), now);
  const warning = current?.stamp === pending?.stamp ? current : null;
  function review(input: Order, time: number, confirm: boolean) {
    const check = conflict(input, time);
    if (confirm && (!check || warning?.stamp !== check.stamp)) {
      setWarning(check);
      return false;
    }
    if (check && !confirm) {
      setWarning(check);
      return false;
    }
    setWarning(null);
    return true;
  }
  return { review, warning, cancel: () => setWarning(null) };
}

export function TrendWarning({
  message,
  cancel,
  confirm,
}: {
  message: string;
  cancel: () => void;
  confirm: () => void;
}) {
  return (
    <div className={s.warning}>
      <p role="alert">
        <b>Against the trend</b> · {message}
      </p>
      <div>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button type="button" onClick={confirm}>
          Place paper order anyway
        </button>
      </div>
    </div>
  );
}
