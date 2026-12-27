"use client";

import { useEffect, useRef, useState } from "react";
import { watchPaperPrices } from "@/lib/paperPrices";
import type { RadarRow } from "@/lib/scalpRanks";
import { maxLeverage } from "./simulationLimits.mjs";
import ModalBox from "./ModalBox";
import {
  available,
  estimateExit,
  defaultPaperFees,
  liquidation,
  openingFee,
  usable,
  type Account,
  type Quote,
} from "./engine";
import {
  alreadyAccepted,
  decideScalp,
  sameSetup,
  scalpOrder,
  spendableMargin,
  termsForPrice,
  type Candidate,
  type Confirmation,
} from "./scalpTrade";
import { getScalp } from "./useScalp";
import s from "./scalp.module.css";

const exact = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 16 });
const level = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
const cost = (n: number) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(n) < 1 ? 6 : 2,
  });
const size = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export default function ScalpTicket({
  candidate,
  account,
  displayed,
  now,
  accept,
  commit,
  opened,
  onReview,
}: {
  candidate: Candidate;
  onReview: () => void;
  account: Account;
  displayed?: Quote;
  now: number;
  accept: (quote: Quote, now: number) => boolean;
  commit: (account: Account, text: string) => boolean;
  opened: (symbol: string, id: string, message: string) => void;
}) {
  const { symbol, plan } = candidate;
  const free = spendableMargin(available(account));
  // Match the existing order form's default margin for a new ticket.
  const [amount, setAmount] = useState(() =>
    String(Math.max(1, Math.min(500, spendableMargin(free * 0.05)))),
  );
  const [review, setReview] = useState(false);
  const [leverage, setLeverage] = useState(plan.leverage);
  const [ask, setAsk] = useState<Confirmation>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [hit, setHit] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const current = useRef<Quote | undefined>(undefined);
  const pending = useRef<AbortController | undefined>(undefined);
  const checked = useRef(0);
  const blocked = useRef(false);
  const locked = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const margin = Number(amount);
  const entry = ask?.price ?? plan.entry;
  const ticket = scalpOrder(plan, { margin, leverage }, entry);
  const risk = estimateExit({ ...ticket, entry }, plan.stop);
  const profit = estimateExit({ ...ticket, entry }, ticket.takeProfit);
  const sizeError = !(Number.isFinite(margin) && margin >= 1 && Number(margin.toFixed(2)) === margin)
    ? "Minimum 1 USDT, up to two decimals."
    : margin > free + 1e-8
      ? "Not enough available margin."
      : "";
  const priceError = risk?.liquidated
    ? "Lower leverage. Liquidation would occur before or at your stop."
    : profit && profit.profit <= 0
      ? "This target no longer covers paper fees."
      : "";
  const rejected = sizeError || priceError;
  const refresh =
    !!ask && (now >= ask.expires || ask.margin !== margin || ask.leverage !== leverage || !!priceError);
  const accepted = submitted || alreadyAccepted(account, candidate);

  useEffect(() => {
    const stop = watchPaperPrices(new Set([symbol]), (q) => {
      if (!q.price || q.asOf < plan.time * 1000 || q.asOf < (current.current?.asOf ?? 0)) return;
      current.current = q;
      if (q.price <= Math.min(plan.stop, plan.target) || q.price >= Math.max(plan.stop, plan.target)) {
        blocked.current = true;
        setHit(true);
        pending.current?.abort();
      }
    });
    return () => {
      stop();
      pending.current?.abort();
    };
  }, [symbol, plan.time, plan.stop, plan.target]);
  useEffect(() => {
    if (ask) heading.current?.focus();
  }, [ask]);

  const latest = () => {
    const print = current.current;
    return print && print.asOf >= (displayed?.asOf ?? 0) ? print : displayed;
  };
  function openReview() {
    // Lock the reviewed coin if another batch of ranked markets arrives.
    onReview();
    const q = latest(),
      at = Date.now();
    checked.current = 0;
    setMessage("");
    setReview(true);
    setAsk(
      q &&
        usable(q, at) &&
        q.symbol === symbol &&
        q.price !== plan.entry &&
        q.asOf >= plan.time * 1000 &&
        at - q.asOf <= 8000 &&
        q.asOf <= at + 2000
        ? termsForPrice(plan, q.price, { margin, leverage }, at)
        : undefined,
    );
  }
  function cancel() {
    pending.current?.abort();
    setAsk(undefined);
    setMessage("");
    setReview(false);
  }
  function reject(text: string) {
    setAsk(undefined);
    setMessage(text);
  }
  async function submit(confirmed?: Confirmation) {
    if (locked.current || sizeError || (priceError && !refresh) || blocked.current || accepted) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    const controller = new AbortController();
    pending.current = controller;
    try {
      if (!confirmed || refresh || Date.now() - checked.current >= 8000) {
        const check = await getScalp<{ row: RadarRow; checkedAt: number }>(
          "view=check&market=" + symbol + "&rr=" + plan.ratio,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!sameSetup(candidate, check.row))
          return reject("Signal or venue changed. Refresh the scan.");
        const checkedAge = Date.now() - check.checkedAt;
        if (
          !Number.isSafeInteger(check.checkedAt) ||
          checkedAge >= 8000 ||
          checkedAge < -2000 ||
          check.checkedAt < plan.time * 1000
        )
          return reject("Price verification expired. Check the price again.");
        checked.current = check.checkedAt;
      }
      if (controller.signal.aborted || blocked.current) return;
      if (!navigator.onLine || document.hidden) return reject("Return online to accept a setup.");
      const quote = latest();
      const at = Date.now();
      if (!quote || !accept(quote, at)) return reject("Waiting for a fresh paper price. Try again.");
      // A refresh requests a quote only. An edited size must never replace
      // the terms attached to the previous confirmation.
      const result = decideScalp(
        account,
        candidate,
        { margin, leverage },
        quote,
        at,
        refresh && confirmed ? { ...confirmed, expires: 0 } : confirmed,
      );
      if ("error" in result) return reject(result.error);
      if ("ask" in result) {
        setAsk(result.ask);
        return;
      }
      if (refresh) return;
      const fill = result.account.positions[0];
      const text =
        symbol +
        " " +
        plan.side +
        " #" +
        fill.id.slice(-6) +
        " opened at " +
        exact.format(result.entry) +
        " USDT · " +
        fill.leverage +
        "× · " +
        size(fill.margin) +
        " USDT margin · TP and SL set";
      if (!commit(result.account, text))
        return reject("Your paper account changed. Review your margin and retry.");
      setSubmitted(true);
      setAsk(undefined);
      opened(symbol, result.id, text);
    } catch (e) {
      if (!controller.signal.aborted)
        reject(e instanceof Error ? e.message : "Could not verify this setup.");
    } finally {
      if (pending.current === controller) {
        pending.current = undefined;
        locked.current = false;
        setBusy(false);
      }
    }
  }
  if (accepted)
    return (
      <p className={s.caution} role="status">
        Already accepted in Paper trading.
      </p>
    );
  if (hit)
    return (
      <p className={s.caution} role="status">
        An exit price was touched. No order placed.
      </p>
    );
  const valid = !!risk && !!profit && margin <= free + 1e-8;
  return (
    <div className={s.accept}>
      <button type="button" className="primary" onClick={openReview} aria-haspopup="dialog">
        Accept trade
      </button>
      <p className={s.fine}>Review margin and leverage before placing a paper order.</p>
      {review && (
        <ModalBox title="Review paper trade" close={cancel}>
          <div className={s.review}>
            <div className={s.infoLine}>
              <strong>
                {symbol} / USDT <span className={plan.side === "Long" ? s.up : s.down}>{plan.side}</span>
              </strong>
              <span>Market · {defaultPaperFees.taker}% per side</span>
            </div>
            {ask ? (
              <div className={s.requote} role="region" aria-label="Price change">
                <h3 ref={heading} tabIndex={-1}>
                  {ask.price === plan.entry ? "Review the latest price" : "Market price changed"}
                </h3>
                <div className={s.split}>
                  <span>Signal entry</span>
                  <b>{exact.format(plan.entry)}</b>
                </div>
                <div className={s.split}>
                  <span>New entry</span>
                  <b>{exact.format(ask.price)}</b>
                </div>
                {entry !== plan.entry && (
                  <div className={s.split}>
                    <span>TP adjusted</span>
                    <b title={exact.format(plan.target) + " → " + exact.format(ticket.takeProfit)}>
                      {level.format(plan.target)} → {level.format(ticket.takeProfit)}
                    </b>
                  </div>
                )}
                <p>
                  {refresh
                    ? "Refresh the quote before confirming your order."
                    : entry !== plan.entry
                      ? "The stop stays fixed. Confirm the new entry and target."
                      : "Confirm the latest entry and size."}
                </p>
              </div>
            ) : (
              <div className={s.split}>
                <span>Signal entry</span>
                <b>{exact.format(plan.entry)} USDT</b>
              </div>
            )}
            <div className={s.reviewInputs}>
              <label>
                Paper margin · USDT
                <input
                  type="number"
                  min={1}
                  step={0.01}
                  max={free}
                  disabled={busy}
                  value={amount}
                  inputMode="decimal"
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setMessage("");
                  }}
                />
              </label>
              <button
                type="button"
                disabled={busy || free < 1}
                onClick={() => {
                  setAmount(String(free));
                  setMessage("");
                }}
              >
                Max
              </button>
            </div>
            <div className={s.split}>
              <span>Available</span>
              <span>{size(free)} USDT</span>
            </div>
            <div className={s.lever}>
              <label htmlFor="scalp-leverage">
                Leverage <b>{leverage}×</b>
              </label>
              <input
                type="range"
                id="scalp-leverage"
                min={1}
                max={maxLeverage}
                step={1}
                value={leverage}
                aria-valuetext={leverage + "×"}
                disabled={busy}
                onChange={(e) => {
                  setLeverage(Number(e.target.value));
                  setMessage("");
                }}
              />
              <div className={s.split}>
                <span>1×</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLeverage(plan.leverage);
                    setMessage("");
                  }}
                >
                  Use model · {plan.leverage}×
                </button>
                <span>{maxLeverage}×</span>
              </div>
            </div>
            <div className={s.breakdown} aria-live="polite">
              <div className={s.split}>
                <span>Size · {leverage}× margin</span>
                <b>{valid ? size(margin * leverage) + " USDT" : "—"}</b>
              </div>
              <div className={s.split}>
                <span>Risk / reward · minimum 1:{plan.ratio}</span>
                <b>
                  {valid && profit && risk && !risk.liquidated && risk.profit < 0
                    ? "1:" + (-profit.profit / risk.profit).toFixed(2)
                    : "—"}
                </b>
              </div>
              <div className={s.split}>
                <span>Entry fee</span>
                <b>{valid ? cost(openingFee(ticket)) + " USDT" : "—"}</b>
              </div>
              <div className={s.split}>
                <span>Est. liquidation</span>
                <b>{valid ? exact.format(Number(liquidation(ticket, entry).toPrecision(8))) : "—"}</b>
              </div>
              <div className={s.split}>
                <span title={exact.format(ticket.takeProfit)}>
                  Target · {level.format(ticket.takeProfit)}
                </span>
                <b className={profit && profit.profit > 0 ? s.up : s.down}>
                  {valid && profit
                    ? (profit.profit > 0 ? "+" : "") + cost(profit.profit) + " USDT"
                    : "—"}
                </b>
              </div>
              <div className={s.split}>
                <span title={exact.format(plan.stop)}>Stop · {level.format(plan.stop)}</span>
                <b className={s.down}>
                  {valid && risk && !risk.liquidated ? cost(risk.profit) + " USDT" : "—"}
                </b>
              </div>
            </div>
            <p className={s.fine}>
              No time limit. Keep Coinframe open for live TP and SL checks. Paper estimates include fees.
              The model also allows 0.01% slippage per side. Funding varies.
            </p>
            {(message || rejected) && (
              <div className={s.caution} role="alert">
                {rejected || message}
              </div>
            )}
            <div className={s.ticketButtons}>
              <button type="button" className="control" onClick={cancel}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !!sizeError || (!!priceError && !refresh) || hit || submitted}
                onClick={() => void submit(ask)}
              >
                {busy
                  ? "Checking price…"
                  : ask
                    ? refresh
                      ? "Refresh price"
                      : "Confirm at " + exact.format(ask.price)
                    : "Place paper trade"}
              </button>
            </div>
          </div>
        </ModalBox>
      )}
    </div>
  );
}
