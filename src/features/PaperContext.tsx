"use client";
import { createContext, useState, useEffect, useContext } from "react";
import { INTERVALS, type Candle } from "@/lib/market";
import { knownFunding, type FundingData, type FundingSnapshot } from "./paperFunding";
import type { Account, Order, Side } from "./engine";
import type { DerivativesSnapshot } from "@/lib/derivatives";
import { againstTrend, chartTrend } from "./signals";
import s from "./paperContext.module.css";

export function usePaperFunding(account: Account | undefined | null, selected: string) {
  const [funding, setFunding] = useState<FundingData>(() => new Map());
  const key = Array.from(
    new Set(
      [
        selected,
        ...(account?.positions ?? []).filter((p) => p.fundingEnabled).map((p) => p.symbol),
      ].filter(Boolean),
    ),
  )
    .sort()
    .join(",");
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const retry = new Map<string, number>();
    let busy = false;
    const symbols = key.split(",");
    async function refresh() {
      if (busy || document.hidden || controller.signal.aborted) return;
      busy = true;
      const pending = symbols.filter((symbol) => (retry.get(symbol) ?? 0) <= Date.now());
      const worker = async () => {
        while (pending.length && !controller.signal.aborted) {
          const symbol = pending.shift()!;
          let result: FundingSnapshot | "unsupported" | "unavailable" = "unavailable";
          try {
            const response = await fetch("/api/funding?symbol=" + encodeURIComponent(symbol), {
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(13000)]),
              cache: "no-store",
            });
            if (response.status === 404) result = "unsupported";
            else if (response.ok) {
              const body = await response.json();
              if (knownFunding(new Map([[symbol, body]]), symbol, Date.now())) result = body;
            }
          } catch {
            /* Refresh on the next tick. */
          }
          if (controller.signal.aborted) return;
          const now = Date.now();
          retry.set(
            symbol,
            typeof result === "string"
              ? now + (result === "unsupported" ? 600000 : 30000)
              : Math.min(now + 60000, result.nextFundingTime + 1000),
          );
          const value = result;
          setFunding((prev) => new Map(prev).set(symbol, value));
        }
      };
      await Promise.all(Array.from({ length: Math.min(pending.length, 3) }, worker));
      busy = false;
    }
    const first = setTimeout(refresh, 0);
    const tick = setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key]);
  return funding;
}

type Context = { funding: FundingData; interval: number; candles: Candle[] };
export const PaperContext = createContext<Context>({ funding: new Map(), interval: 0, candles: [] });
// A separate indicative quote when Binance is offline. This component has
// no access to the account or the Binance settlement cache.
function GateReference({ symbol, now }: { symbol: string; now: number }) {
  const [estimate, setEstimate] = useState<DerivativesSnapshot["funding"]>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch(
          "/api/derivatives?view=funding&symbol=" + encodeURIComponent(symbol),
          {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
            cache: "no-store",
          },
        );
        if (!response.ok) return;
        const result: DerivativesSnapshot = await response.json();
        if (!controller.signal.aborted && result.symbol === symbol && result.contract)
          setEstimate(result.funding);
      } catch {
        // Missing reference prices never affect a fill.
      }
    }
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [symbol]);
  if (
    !estimate ||
    !Number.isFinite(estimate.rate) ||
    Math.abs(estimate.asOf - now) >= 60000 ||
    !(estimate.next > now)
  )
    return null;
  return (
    <span className={s.reference}>
      Gate estimate {estimate.rate > 0 ? "+" : ""}
      {(estimate.rate * 100).toFixed(4)}% · {new Date(estimate.next).toISOString().slice(11, 16)} UTC ·
      Reference only
    </span>
  );
}

export function FundingPanel({ symbol, now }: { symbol: string; now: number }) {
  const { funding } = useContext(PaperContext);
  const reading = knownFunding(funding, symbol, now);
  const state = funding.get(symbol);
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
            : state
              ? "Unavailable"
              : "Checking…"}
        {!reading && typeof state === "string" && (
          <GateReference key={symbol} symbol={symbol} now={now} />
        )}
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
  const { candles, interval } = useContext(PaperContext);
  const [pending, setWarning] = useState<{ side: Side; stamp: string; message: string } | null>(null);
  function conflict(input: Order, time: number) {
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
