"use client";

import dynamic from "next/dynamic";
import { defaultLeverage, maxLeverage } from "./simulationLimits.mjs";
import { applyFunding, flagUnverifiedCloses, knownFunding, type FundingData } from "./paperFunding";
import {
  FundingPanel,
  PaperContext,
  TrendWarning,
  useTrendWarning,
  usePaperFunding,
} from "./PaperContext";
import Link from "./IntentLink";
import { LockKeyhole, Pencil, X } from "lucide-react";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentProps } from "react";
import type { Ticker } from "@/lib/market";
import { venue } from "@/lib/market";
import type { PaperPlan } from "./RiskPlanner";
import type { ChartTargets } from "./ChartWorkspace";
import { price } from "@/lib/format";
import {
  blank,
  acceptQuote,
  closePosition,
  available,
  cancelOrder,
  exitError,
  estimateExit,
  expectedEntry,
  breakEven,
  openingFee,
  defaultPaperFees,
  maxPaperFee,
  paperFees,
  liquidation,
  type ExitBasis,
  orderError,
  processQuote,
  pendingActionError,
  pendingExitError,
  updatePendingExits,
  updateExits,
  mark,
  placeOrder,
  startingCash,
  rankedCash,
  adjustFunds,
  minimumStartingBalance,
  maxStartingBalance,
  realizedProfit,
  usable,
} from "./engine";
import type { Account, Closed, Exits, Pending, Position, Quote, Side, Order } from "./engine";
import { watchPaperPrices } from "@/lib/paperPrices";
import { PaperCloud, usePaperAccount } from "./PaperCloud";
import { priceInput, percentExits, rewardPerRisk, type PriceDraft as Prices } from "./orderDraft";
import { leaderboardEnabled } from "./rankings";
import s from "./trading.module.css";
import ticketStyles from "./orderTicket.module.css";

import { LoadingPanel } from "./Loading";

const MarketChart = dynamic(() => import("./MarketChart"), { loading: LoadingPanel });
const ScalpRadar = dynamic(() => import("./ScalpRadar"), { loading: LoadingPanel });
const ScalpTicket = dynamic(() => import("./ScalpTicket"), { loading: LoadingPanel });
const Leaderboard = dynamic(() => import("./Leaderboard"), { ssr: false, loading: LoadingPanel });
const TradeJournal = dynamic(() => import("./TradeJournal"), { loading: LoadingPanel });

type Props = Quote & {
  onSymbol: (symbol: string) => void;
  quotes?: Quote[];
};
const cash = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const feeText = (v: number) =>
  v > 0 && v < 0.0001
    ? "<0.0001"
    : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const pct = (v: number) => (v * 100).toFixed(2) + "%";
const color = (n: number) => (n > 0 ? s.green : n < 0 ? s.red : "");
const stamp = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", {
    month: "short",
    day: "numeric",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
const signed = (n: number) => (n > 0 ? "+" : "") + cash(n);

function Stat({ title, value, tone = 0 }: { title: string; value: string; tone?: number }) {
  return (
    <div className={s.stat}>
      <span>{title}</span>
      <strong className={color(tone)}>{value}</strong>
    </div>
  );
}

type Workspace = Props & {
  radar?:{tickers:Ticker[];now:number;onChart:(coin:string)=>void;onTrade:(coin:string)=>void};
  planned?:PaperPlan; dismissPlan:()=>void; owner: string; route: string; chart: ComponentProps<typeof MarketChart> };
type Submit = (next: Account, message: string) => boolean;
type Accept = (quote: Quote, now: number) => boolean;
type Latest = (displayed: Quote) => Quote;

const exactPrice = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 15 });
function triggerPrice(trade: Closed) {
  return trade.reason === "Stop loss"
    ? trade.stopLoss
    : trade.reason === "Take profit"
      ? trade.takeProfit
      : undefined;
}
function triggerText(trade: Closed) {
  const trigger = triggerPrice(trade);
  return trigger === undefined ? "—" : exactPrice.format(trigger);
}
function exitMessage(trade: Closed) {
  const trigger = triggerPrice(trade);
  const prices =
    trigger !== undefined && trigger !== trade.exit
      ? "trigger " + exactPrice.format(trigger) + " · filled at " + exactPrice.format(trade.exit)
      : "filled at " + exactPrice.format(trade.exit);
  return (
    trade.symbol +
    " " +
    trade.side +
    " #" +
    trade.id.slice(-6) +
    " · " +
    trade.reason +
    " · " +
    prices +
    " · " +
    signed(trade.profit) +
    " USDT"
  );
}
const stale = "A newer quote is needed. Check the price and try again.";
const noQuote: Quote = { symbol: "", price: null, asOf: 0 };

export default function TradingWorkspace(props: Workspace) {
  // Dashboard keys this component by verified user ID, so logout discards every in-memory draft.
  const board = leaderboardEnabled && props.route === "leaderboard";
  const visible = props.route === "paper-trading" || props.route === "journal" || board || !!props.radar;
  const { account, now, store, wallet, view } = usePaperAccount(props.owner, visible);
  const { privateMode, conflict } = view;
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timeout);
  }, [notice]);
  const [adjusting, setAdjusting] = useState(false);
  const openFunds = () => setAdjusting(true);
  const [chartTicket, setChartTicket] = useState<{ symbol: string; id: string }>();
  function focusTicket({ symbol, id }: { symbol: string; id: string }) {
    setChartTicket({ symbol, id });
    props.onSymbol(symbol);
  }
  const { quotes, route, chart } = props;
  const watermarks = useRef(new Map<string, number>());
  const prices = useRef(new Map<string, Quote>());
  const accept: Accept = (q, at) => acceptQuote(watermarks.current, q, at);
  const latest: Latest = (displayed) => {
    if(!displayed.asOf || (typeof navigator!=="undefined" && navigator.onLine===false)) return noQuote;
    const tick = prices.current.get(displayed.symbol);
    return tick && tick.asOf >= displayed.asOf ? tick : displayed;
  };
  // Also remember neutral ticks on the selected market before any trade exists.
  const { symbol, price: last, asOf } = props;
  useEffect(() => {
    if (route === "paper-trading")
      acceptQuote(watermarks.current, { symbol, price: last, asOf }, Date.now());
  }, [route, symbol, last, asOf]);
  const funding = usePaperFunding(account, route === "paper-trading" ? props.symbol : "");
  const activeSymbols = useMemo(
    () => new Set(account ? [...account.positions, ...account.pending].map((t) => t.symbol) : []),
    [account],
  );
  const active = useMemo(() => {
    const map = new Map<string, Quote>();
    if (activeSymbols.size)
      for (const q of quotes ?? [])
        if (activeSymbols.has(q.symbol) && q.asOf >= (map.get(q.symbol)?.asOf ?? 0))
          map.set(q.symbol, q);
    return map;
  }, [quotes, activeSymbols]);

  function commit(next: Account, text: string) {
    const saved = store(flagUnverifiedCloses(account, next, funding));
    setMessage(saved ? text : "Another tab changed the account. Review your orders and try again.");
    return saved;
  }
  // A second print can arrive before React renders the previous fill. Read the
  // latest wallet and use the same compare-and-save as an interactive order.
  const settle = useEffectEvent((print?: Quote) => {
    const time = Date.now();
    if (print) {
      if (!accept(print, time)) return;
      prices.current.set(print.symbol, print);
    }
    // A simultaneous write in another tab reloads the wallet. Re-evaluate
    // the same price once, against the updated tickets, without replaying fills.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { account, conflict, status, membershipPending } = wallet.snapshot();
      if (!account || conflict || membershipPending || status === "loading") return;
      if (print && !account.pending.length && !account.positions.length) return;
      let next = applyFunding(account, funding, time);
      if (print) next = processQuote(next, print, time);
      else {
        for (const displayed of active.values()) {
          const quote = latest(displayed);
          if (accept(quote, time)) next = processQuote(next, quote, time);
        }
      }
      if (next === account) return;
      if (!wallet.save(account, flagUnverifiedCloses(account, next, funding))) continue;
      const filled = account.pending.length - next.pending.length;
      const closed = account.positions.length + filled - next.positions.length;
      const exit = closed === 1 && next.history.find((h) => !account.history.some((t) => t.id === h.id));
      if (filled || closed) {
        const text = [
          filled ? filled + " limit " + (filled === 1 ? "order filled." : "orders filled.") : "",
          exit ? exitMessage(exit) : closed ? closed + " positions closed. See trade history." : "",
        ]
          .filter(Boolean)
          .join(" ");
        setMessage("");
        setNotice({ text });
      }
      return;
    }
    setMessage("The demo account changed. Check your positions.");
  });
  useEffect(() => {
    // Subscribe before the order confirmation renders. A fast stop or limit
    // touch can arrive before the next React effect or animation frame.
    let prior: Account | null | undefined;
    let stop: (() => void) | undefined;
    function update() {
      const { account } = wallet.snapshot();
      if (stop && account === prior) return;
      prior = account;
      const symbols = new Set(
        account ? [...account.pending, ...account.positions].map((t) => t.symbol) : [],
      );
      if (route === "paper-trading") symbols.add(symbol);
      stop?.();
      stop = watchPaperPrices(symbols, (quote) => settle(quote));
    }
    update();
    const unsubscribe = wallet.subscribe(update);
    return () => {
      unsubscribe();
      stop?.();
    };
  }, [wallet, route, symbol]);
  useEffect(() => {
    if (!active.size && !account?.positions.length) return;
    let current = true;
    queueMicrotask(() => {
      if (current) settle();
    });
    return () => {
      current = false;
    };
  }, [active, now, conflict, funding, account?.positions.length]);

  const notification = notice && (
    <div className={s.fillNotice}>
      <div role="status">
        <b>Paper trading</b>
        {notice.text}
      </div>
      <button type="button" aria-label="Dismiss paper trade update" onClick={() => setNotice(null)}>
        <X size={17} aria-hidden />
      </button>
    </div>
  );
  if (route==="scalp-radar" && props.radar) {
    const {radar}=props;
    return <>
      {notification}
      {(conflict || view.membershipPending || view.status==="offline") && <PaperCloud wallet={wallet} view={view}/>}
      <ScalpRadar {...radar} ticket={(row, onReview)=>{
        const plan=row.read?.plan;
        const coin=row.asset.symbol;
        if (!plan||row.outcome) return null;
        if(row.exchange!==venue(coin)) return <p className={s.note}>Paper orders require the {venue(coin)} price. This setup uses a backup venue.</p>;
        if(conflict||view.membershipPending||!account)
          return <p className={s.note}>{account===undefined?"Checking paper account…":"Resolve your account status in Paper trading before accepting."}</p>;
        const displayed=quotes?.find(q=>q.symbol===coin);
        return <ScalpTicket key={[coin,plan.time,plan.entry,plan.stop,plan.target,plan.side,account.rankedRun].join("/")}
          candidate={{symbol:coin,plan}} {...{account,displayed,accept,commit,onReview}} now={radar.now}
          opened={(symbol,id,text)=>{
            setNotice({text});setChartTicket({symbol,id});radar.onTrade(symbol);
          }}/>;
      }}/>
    </>;
  }
  if (!visible) return notification;
  if (view.membershipPending) return <PaperCloud wallet={wallet} view={view} />;
  if (account === undefined) return <section className={s.box}>Loading demo account…</section>;
  if (!account)
    return (
      <section className={s.box}>
        Your saved demo account is unreadable.
        <button
          className={s.button}
          onClick={() => {
            if (
              window.confirm(
                "Erase the unreadable demo account and reset to 10,000 USDT? This clears trades and reviews on synced devices.",
              )
            )
              commit(blank, "Demo account reset.");
          }}
        >
          Reset account
        </button>
      </section>
    );

  const cloud = <PaperCloud wallet={wallet} view={view} />;
  if (conflict) return cloud;
  const ready = view.status === "saved";
  const change = async (nickname: string | null) => {
    try {
      await wallet.changeMembership(account, nickname);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "23505"))
        setNotice({ text: "Check your synced balance and leaderboard status before retrying." });
      throw error;
    }
    setChartTicket(undefined);
    setNotice(null);
    setMessage(
      nickname === null
        ? "You left the leaderboard. Your regular demo balance is restored."
        : "Leaderboard entry confirmed. Your starting balance is locked at " + rankedCash + " USDT.",
    );
  };
  if (board)
    return (
      <>
        {cloud}
        {notification}
        <Leaderboard
          owner={props.owner}
          account={account}
          ready={ready}
          change={change}
          refreshAccount={() => wallet.refresh(true)}
        />
      </>
    );
  if (route === "journal")
    return (
      <>
        {cloud}
        {notification}
        <TradeJournal {...{ account, store, privateMode }} />
      </>
    );

  return (
    <div className={s.wrap}>
      {cloud}
      {notification}
      <PaperContext.Provider value={{ funding, candles: chart.candles, interval: chart.interval }}>
        <PaperDesk
          key={props.symbol + (account.rankedRun ?? "")}
          quote={props}
          planned={props.planned}
          dismissPlan={props.dismissPlan}
          target={chartTicket?.symbol === props.symbol ? chartTicket.id : undefined}
          setTarget={(id) => setChartTicket({ symbol: props.symbol, id })}
          {...{ account, now, commit, chart, openFunds, accept, latest }}
        />
      </PaperContext.Provider>
      {message && (
        <p className={s.feedback} role="status">
          {message}
        </p>
      )}
      <Portfolio
        key={account.rankedRun ?? "practice"}
        {...{ account, active, now, commit, privateMode, funding, openFunds, accept, latest }}
        onSymbol={props.onSymbol}
        onChart={focusTicket}
      />
      <History account={account} />
      {adjusting && account.rankedRun && (
        <LockedFundsDialog
          key={account.rankedRun}
          ready={ready}
          leave={() => change(null)}
          dismiss={() => setAdjusting(false)}
        />
      )}
      {adjusting && !account.rankedRun && (
        <FundsDialog
          key={account.startingBalance ?? startingCash}
          account={account}
          commit={commit}
          dismiss={() => setAdjusting(false)}
        />
      )}
    </div>
  );
}

function LockedFundsDialog({
  ready,
  leave,
  dismiss,
}: {
  ready: boolean;
  leave: () => Promise<void>;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function confirmLeave() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await leave();
      // The regular balance editor only opens after the server returns the restored wallet.
    } catch {
      setBusy(false);
      setError("Couldn’t confirm the exit. Check your connection and refresh the leaderboard.");
    }
  }
  return (
    <dialog
      ref={ref}
      className="popup"
      aria-labelledby="lock-title"
      aria-describedby="lock-detail"
      onCancel={(event) => (busy ? event.preventDefault() : dismiss())}
    >
      <div className={"popup-content " + s.funds}>
        <h2 id="lock-title">Leave the leaderboard to adjust funds?</h2>
        <p id="lock-detail">
          Every trader starts with {rankedCash} USDT. Leaving removes your rank and score, clears open
          positions and cancels pending orders. Your regular demo balance returns and your journal stays
          saved.
        </p>
        <p className={s.note}>If you rejoin, you’ll start again with zero net P&amp;L.</p>
        {error && (
          <p role="alert" className={s.red}>
            {error}
          </p>
        )}
        {!ready && !busy && <p role="status">Sync your account before leaving.</p>}
        <div className={s.actions}>
          <button className="control" type="button" onClick={dismiss} disabled={busy}>
            Stay ranked
          </button>
          <button className={s.reset} type="button" onClick={confirmLeave} disabled={!ready || busy}>
            {busy ? "Leaving…" : "Leave and adjust funds"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function FundsDialog({
  account,
  commit,
  dismiss,
}: {
  account: Account;
  commit: Submit;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const current = account.startingBalance ?? startingCash;
  const [draft, setDraft] = useState(String(current));
  const [stale, setStale] = useState(false);
  const value = /^\d+(?:\.\d{1,2})?$/.test(draft.trim()) ? Number(draft) : NaN;
  const minimum = minimumStartingBalance(account);
  const next = adjustFunds(account, value);
  const net = realizedProfit(account);
  useEffect(() => {
    const dialog = ref.current!;
    const old = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = old;
    };
  }, []);
  const issue = next
    ? ""
    : minimum > maxStartingBalance
      ? "Current losses and reserved margin prevent a change. Release margin first."
      : value < minimum && minimum > 1
        ? "Enter at least " + cash(minimum) + " USDT to cover losses and reserved margin."
        : "Enter 1 to " +
          maxStartingBalance.toLocaleString("en-US") +
          " USDT, with up to two decimal places.";
  return (
    <dialog ref={ref} className="popup" aria-labelledby="fund-title" onCancel={dismiss}>
      <form
        className={"popup-content " + s.funds}
        onSubmit={(e) => {
          e.preventDefault();
          if (!next || next === account) return;
          if (commit(next, "Demo starting balance updated to " + cash(value) + " USDT.")) dismiss();
          else setStale(true);
        }}
      >
        <h2 id="fund-title">Adjust demo funds</h2>
        <p className={s.note}>
          Change your starting balance and keep your positions, orders, trade history and reviews.
        </p>
        <label className={s.field}>
          Starting balance (USDT)
          <input
            inputMode="decimal"
            autoComplete="off"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setStale(false);
            }}
            onFocus={(e) => e.target.select()}
            aria-invalid={!next}
            aria-describedby="fund-hint"
          />
        </label>
        <div className={s.presets} role="group" aria-label="Starting balance presets">
          {[1000, 5000, startingCash, 50000].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === value}
              disabled={n < minimum}
              onClick={() => {
                setDraft(String(n));
                setStale(false);
              }}
            >
              {n.toLocaleString("en-US")}
            </button>
          ))}
        </div>
        <p id="fund-hint" role="status" className={s.note + (issue || stale ? " " + s.red : "")}>
          {issue ||
            (stale
              ? "Your account changed. Check the preview and save again."
              : "Current starting balance " + cash(current) + " USDT")}
        </p>
        <div className={s.fundSummary} aria-live="polite">
          <div className={s.row}>
            <span>Realized P&amp;L</span>
            <b className={color(net)}>{signed(net)}</b>
          </div>
          <div className={s.row}>
            <span>New settled balance</span>
            <b>{next ? cash(next.balance) : "—"}</b>
          </div>
          <div className={s.row}>
            <span>Reserved margin</span>
            <b>{cash(account.balance - available(account))}</b>
          </div>
          <div className={s.row}>
            <span>Available after change</span>
            <b>{next ? cash(available(next)) : "—"}</b>
          </div>
        </div>
        <div className={s.actions}>
          <button type="button" className="control" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit" className={s.button} disabled={!next || next === account}>
            Save balance
          </button>
        </div>
      </form>
    </dialog>
  );
}

const emptyLevels: Prices = { takeProfit: "", stopLoss: "" };
function levels({ takeProfit, stopLoss }: Prices): Exits {
  return {
    takeProfit: priceInput(takeProfit),
    stopLoss: priceInput(stopLoss),
  };
}

function PriceFields({ values, change }: { values: Prices; change: (draft: Prices) => void }) {
  return (
    <div className={s.actions}>
      {(["takeProfit", "stopLoss"] as const).map((key) => (
        <label key={key} className={s.field}>
          {key === "takeProfit" ? "Take profit" : "Stop loss"}
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Optional"
            value={values[key]}
            onChange={(e) => change({ ...values, [key]: e.target.value })}
          />
        </label>
      ))}
    </div>
  );
}

function PercentExits({
  values,
  change,
  entry,
  side,
}: {
  values: Prices;
  change: (draft: Prices) => void;
  entry: (side: Side) => number | null;
  side?: Side;
}) {
  const [draft, setDraft] = useState<Prices>(emptyLevels);
  const root = useRef<HTMLDetailsElement>(null);
  const sides: Side[] = side ? [side] : ["Long", "Short"];
  const invalid = Object.values(draft).some((raw) => {
    const n = priceInput(raw);
    return n !== undefined && !(n > 0 && n < 100);
  });
  return (
    <details ref={root} className={s.percent}>
      <summary>Set exits by percentage</summary>
      <div className={s.actions}>
        {(["takeProfit", "stopLoss"] as const).map((key) => {
          const label = key === "takeProfit" ? "Take profit" : "Stop loss";
          return (
            <div key={key} className={s.field}>
              <label>
                {label} (%)
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Unchanged"
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </label>
              <div className={s.quick}>
                {["0.5", "1", "2"].map((percent) => (
                  <button
                    key={percent}
                    type="button"
                    aria-label={label + " " + percent + "%"}
                    aria-pressed={draft[key] === percent}
                    onClick={() => setDraft({ ...draft, [key]: draft[key] === percent ? "" : percent })}
                  >
                    {percent}%
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <p className={s.note} role="status">
        {invalid
          ? "Enter percentages above 0 and below 100."
          : "Price moves from " +
            (side ? "entry" : "the estimated fill") +
            ", before leverage. Apply once, then review the prices."}
      </p>
      <div className={s.actions}>
        {sides.map((direction) => {
          const next = percentExits(direction, entry(direction), draft);
          return (
            <button
              key={direction}
              type="button"
              disabled={!next}
              className={s.outline}
              onClick={() => {
                if (!next) return;
                change({ ...values, ...next });
                setDraft(emptyLevels);
                if (root.current) {
                  root.current.open = false;
                  root.current.querySelector("summary")?.focus();
                }
              }}
            >
              {side ? "Apply prices" : "Apply " + direction.toLowerCase()}
            </button>
          );
        })}
      </div>
    </details>
  );
}

type Field = keyof Exits;
type Estimate = { text: string; profit: number };
type Preview = (field: Field, level: number) => Estimate | null;
function outcome(basis: ExitBasis, level: number): Estimate | null {
  const result = estimateExit(basis, level);
  if (!result) return null;
  return {
    text:
      basis.side +
      " " +
      signed(result.profit) +
      " USDT (" +
      (result.roi > 0 ? "+" : "") +
      pct(result.roi) +
      ")",
    profit: result.profit,
  };
}
function Estimates({ prices, preview }: { prices: Exits; preview: Preview }) {
  const estimates = (["takeProfit", "stopLoss"] as const).map((field) => {
    const level = prices[field];
    return level ? preview(field, level) : null;
  });
  const [target, stop] = estimates;
  if (!target && !stop) return null;
  const reward = rewardPerRisk(target?.profit, stop?.profit);
  return (
    <div className={s.estimates} aria-label="Estimated profit and loss">
      {estimates.map(
        (value, i) =>
          value && (
            <div key={i}>
              <span>{i === 0 ? "Est. at TP" : "Est. at SL"}</span>
              <b className={color(value.profit)}>{value.text}</b>
            </div>
          ),
      )}
      {reward !== null && (
        <div>
          <span>Net risk / reward</span>
          <b>1 : {reward < 0.005 ? "<0.01" : reward.toFixed(2)}</b>
        </div>
      )}
      {target && target.profit <= 0 && (
        <small role="alert" className={s.red}>
          This target would not cover fees and recorded funding.
        </small>
      )}
      <small>Net return on margin includes fees and recorded funding. Fills can vary.</small>
    </div>
  );
}

function PaperDesk({
  planned,
  dismissPlan,
  accept,
  latest,
  target,
  setTarget,
  chart,
  quote,
  account,
  now,
  commit,
  openFunds,
}: {
  planned?: PaperPlan;
  dismissPlan: () => void;
  accept: Accept;
  latest: Latest;
  target?: string;
  setTarget: (id: string) => void;
  chart: Workspace["chart"];
  openFunds: () => void;
  quote: Quote;
  account: Account;
  now: number;
  commit: Submit;
}) {
  const tickets = [...account.positions, ...account.pending].filter((t) => t.symbol === quote.symbol);
  const focused = target === undefined ? tickets[0] : tickets.find(t => t.id === target);
  const selectedRadar = focused && "entry" in focused && focused.scalpAt ? focused : undefined;
  // On handoff or reload, read the actual fill by ticket ID. The model's
  // leverage can differ from the leverage chosen in the review dialog.
  // Only initialize the next draft once. Editing it cannot resize a fill.
  const [plan] = useState(planned);
  const [planVisible, showPlan] = useState(!!planned);
  const [prices, setPrices] = useState(()=>plan?{stopLoss:String(plan.stop),takeProfit:String(plan.target)}:emptyLevels);
  const [kind, setKind] = useState<"Market" | "Limit">(plan?"Limit":"Market");
  const [limit, setLimit] = useState(plan?String(plan.entry):"");
  const [draftMargin, setMargin] = useState<string | undefined>(()=>(plan?.margin ?? selectedRadar?.margin)?.toFixed(2));
  const consumePlan = useEffectEvent(() => {
    dismissPlan();
    setTarget("new");
  });
  useEffect(() => {
    if (plan) consumePlan();
  }, [plan]);
  // Respect edits, and scale only the untouched default for smaller accounts.
  const margin =
    draftMargin ??
    String(Math.min(500, Math.max(1, Math.floor((account.startingBalance ?? startingCash) * 5) / 100)));
  const [leverage, setLeverage] = useState<number>(() => plan?.leverage ?? selectedRadar?.leverage ?? defaultLeverage);
  const [rates, setRates] = useState({
    maker: String(plan?.feePct??defaultPaperFees.maker),
    taker: String(plan?.exitFeePct??defaultPaperFees.taker),
  });
  const limitPrice = kind === "Market" ? undefined : (priceInput(limit) ?? NaN);
  const rate = (value: string) => (value.trim() ? Number(value) : NaN);
  const order = (side: Side): Order => ({
    side,
    margin: Number(margin),
    leverage,
    limit: limitPrice,
    ...paperFees(side, limitPrice, quote.price ?? NaN, {
      maker: rate(rates.maker),
      taker: rate(rates.taker),
    }),
    fundingEnabled: true,
    ...levels(prices),
  });
  const preview: Preview = (field, level) => {
    if (!usable(quote, now)) return null;
    // A target between a resting limit and the last quote can work for either
    // direction, with different fills. Do not silently choose the first side.
    const valid: Estimate[] = [];
    for (const side of ["Long", "Short"] as const) {
      const ticket = { ...order(side), [field]: level };
      if (orderError(account, quote, now, ticket)) continue;
      const result = outcome({ ...ticket, entry: expectedEntry(ticket, quote.price) }, level);
      if (result) valid.push(result);
    }
    if (valid.length < 2) return valid[0] ?? null;
    return {
      text: "Long " + signed(valid[0].profit) + " / Short " + signed(valid[1].profit) + " USDT",
      profit: Math.min(valid[0].profit, valid[1].profit),
    };
  };
  const targets: ChartTargets = {
    options: [
      { id: "new", label: "New order", ...levels(prices) },
      ...tickets.map((t) => {
        const pending = "limit" in t;
        const entry = pending ? t.limit : t.entry;
        const ref = "#" + t.id.slice(-6);
        const label =
          t.side +
          (pending ? " limit" : " open") +
          " " +
          ref +
          " · " +
          price(entry) +
          " · " +
          t.leverage +
          "×";
        return {
          id: t.id,
          label,
          side: t.side,
          entry,
          pending,
          takeProfit: t.takeProfit,
          stopLoss: t.stopLoss,
        };
      }),
    ],
    selected: focused?.id ?? "new",
    select: setTarget,
    estimate(id, field, level) {
      if (id === "new") return preview(field, level);
      const ticket = tickets.find((t) => t.id === id);
      if (!ticket) return null;
      const exits = { takeProfit: ticket.takeProfit, stopLoss: ticket.stopLoss, [field]: level };
      if ("limit" in ticket) {
        if (pendingExitError(ticket, exits, quote, now)) return null;
        return outcome({ ...ticket, entry: ticket.limit }, level);
      }
      return exitError(ticket, quote, now, exits) ? null : outcome(ticket, level);
    },
    setPrice(id, field, value) {
      if (id === "new") {
        setPrices((previous) => ({ ...previous, [field]: value === undefined ? "" : String(value) }));
        return null;
      }
      const ticket = tickets.find((t) => t.id === id);
      if (!ticket) return "Select an active order.";
      const exits: Exits = { takeProfit: ticket.takeProfit, stopLoss: ticket.stopLoss, [field]: value };
      const at = Date.now();
      const pending = "limit" in ticket;
      const tick = latest(quote);
      if (!accept(tick, at)) return stale;
      const error = pending
        ? pendingExitError(ticket, exits, tick, at)
        : exitError(ticket, tick, at, exits);
      if (error) return error;
      const next = pending
        ? updatePendingExits(account, id, exits, tick, at)
        : updateExits(account, id, tick, at, exits);
      if (next === account) return ticket[field] === value ? null : stale;
      const status =
        (field === "takeProfit" ? "Take profit" : "Stop loss") +
        (value === undefined ? " cleared" : " set to " + price(value));
      return commit(next, status + " for " + ticket.symbol + " #" + id.slice(-6) + ".")
        ? null
        : "Another tab updated this account. Review and try again.";
    },
  };
  function submitted(next: Account, text: string) {
    if (!commit(next, text)) return false;
    const placed = next.pending.length > account.pending.length ? next.pending[0] : next.positions[0];
    setTarget(placed.id);
    showPlan(false);
    setPrices(emptyLevels);
    return true;
  }
  return (
    <div className={s.desk}>
      <MarketChart {...chart} now={now} paper={account} targets={targets} />
      <OrderForm
        radarPosition={selectedRadar}
        planned={planVisible?plan:undefined}
        releaseBudget={()=>showPlan(false)}
        {...{
          accept,
          latest,
          quote,
          account,
          now,
          prices,
          order,
          kind,
          setKind,
          limit,
          setLimit,
          margin,
          setMargin,
          leverage,
          setLeverage,
          rates,
          setRates,
          openFunds,
        }}
        setPrices={(value) => {
          setTarget("new");
          setPrices(value);
        }}
        commit={submitted}
      />
    </div>
  );
}

function breakEvenPrice(basis: ExitBasis) {
  const level = breakEven(basis);
  return level === null ? "—" : price(level);
}

function OrderPreview({ orders, last }: { orders: Order[]; last: number }) {
  if (!orders.length) return null;
  return (
    <details className={s.fees}>
      <summary>Break-even &amp; liquidation</summary>
      <table className={s.riskTable}>
        <thead>
          <tr>
            <th scope="col">USDT</th>
            {orders.map((o) => (
              <th key={o.side} scope="col">
                {o.side}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Est. entry</th>
            {orders.map((o) => (
              <td key={o.side}>{price(expectedEntry(o, last))}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Entry fee</th>
            {orders.map((o) => (
              <td key={o.side}>{feeText(openingFee(o))}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Break-even</th>
            {orders.map((o) => (
              <td key={o.side}>{breakEvenPrice({ ...o, entry: expectedEntry(o, last) })}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Liquidation</th>
            {orders.map((o) => (
              <td key={o.side}>{price(liquidation(o, expectedEntry(o, last)))}</td>
            ))}
          </tr>
        </tbody>
      </table>
      <p className={s.note}>
        Includes both trading fees. Actual fills and future funding can move these prices.
      </p>
    </details>
  );
}

function OrderForm({
  radarPosition,
  planned,
  releaseBudget,
  accept,
  latest,
  openFunds,
  kind,
  setKind,
  limit,
  setLimit,
  margin,
  setMargin,
  leverage,
  setLeverage,
  rates,
  setRates,
  order,
  prices,
  setPrices,
  account,
  quote,
  now,
  commit,
}: {
  radarPosition?: Position;
  planned?: PaperPlan;
  releaseBudget:()=>void;
  openFunds: () => void;
  accept: Accept;
  latest: Latest;
  kind: "Market" | "Limit";
  setKind: (value: "Market" | "Limit") => void;
  limit: string;
  setLimit: (value: string) => void;
  margin: string;
  setMargin: (value: string) => void;
  leverage: number;
  setLeverage: (value: number) => void;
  rates: { maker: string; taker: string };
  setRates: (value: { maker: string; taker: string }) => void;
  order: (side: Side) => Order;
  prices: Prices;
  setPrices: (value: Prices) => void;
  account: Account;
  quote: Quote;
  now: number;
  commit: Submit;
}) {
  const [rejectedAt, reject] = useState<number | null>(null);
  const lock = useRef(0);
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => {
    if (!submitted) return;
    const timer = setTimeout(() => setSubmitted(false), 650);
    return () => clearTimeout(timer);
  }, [submitted]);
  const market = kind === "Market";
  const live = usable(quote, now) && rejectedAt !== quote.asOf;
  const free = available(account);
  const amount = Number(margin);
  const buy = order("Long");
  const sell = order("Short");
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if (!planned) return;
    const frame=requestAnimationFrame(()=>{
      const node=heading.current;
      if (!node) return;
      node.focus({preventScroll:true});
      const box=node.getBoundingClientRect();
      if(box.top<70 || box.bottom>window.innerHeight*.55) node.scrollIntoView({block:"start"});
    });
    return ()=>cancelAnimationFrame(frame);
  },[planned]);
  const validate = (input:Order, q:Quote, at:number) => {
    const base = orderError(account,q,at,input);
    if (base || !planned || q.price===null) return base;
    if (input.side!==planned.side) return "Remove the planner limit to change direction.";
    if (!input.stopLoss) return "Set a stop loss to keep the planned risk budget.";
    const stop=estimateExit({...input,entry:expectedEntry(input,q.price)},input.stopLoss);
    if(!stop || stop.liquidated) return "Choose a stop before liquidation.";
    if (-stop.profit > planned.budget+1e-8) return "Estimated loss of "+cash(-stop.profit)+" USDT exceeds your "+cash(planned.budget)+" USDT budget. Reduce the margin or adjust the stop.";
    return null;
  };
  const buyError = validate(buy, quote, now);
  const sellError = validate(sell, quote, now);
  const { review, warning, cancel } = useTrendWarning(order, now);
  function submit(side: Side, confirm = false) {
    const time = Date.now();
    if (time < lock.current) return;
    const input = order(side);
    const tick = latest(quote);
    if (!accept(tick, time) || validate(input,tick,time)) {
      cancel();
      reject(quote.asOf);
      return;
    }
    if (!review(input, time, confirm)) return;
    const next = placeOrder(account, tick, time, input);
    if (next === account) {
      reject(quote.asOf);
      return;
    }
    const pending = next.pending.length > account.pending.length;
    const placed = pending ? next.pending[0] : next.positions[0];
    const ticket = quote.symbol + "/USDT · " + side + " #" + placed.id.slice(-6);
    const text = pending
      ? ticket + " limit placed at " + price(next.pending[0].limit) + "."
      : ticket + " opened at " + price(next.positions[0].entry) + ".";
    if (!commit(next, text)) return;
    // The ref covers rapid key repeat before React commits the disabled state.
    lock.current = time + 650;
    setSubmitted(true);
  }
  const hint = !live
    ? stale
    : buyError === sellError
      ? buyError
      : buyError && sellError
        ? "Long · " + buyError + " Short · " + sellError
        : buyError
          ? "Long unavailable · " + buyError
          : "Short unavailable · " + sellError;
  const basis = (side: Side) => {
    if (
      !live ||
      !quote.price ||
      (!market && (!buy.limit || !Number.isFinite(buy.limit) || buy.limit <= 0))
    )
      return null;
    const entry = expectedEntry(side === "Long" ? buy : sell, quote.price);
    return Number.isFinite(entry) && entry > 0 ? entry : null;
  };
  function execution(input: Order) {
    const level = basis(input.side);
    if (!level) return "—";
    return (input.entryLiquidity === "Maker" ? "Resting · " : "Now · ") + price(level);
  }
  const previewOrders = [...(buyError ? [] : [buy]), ...(sellError ? [] : [sell])];
  const planError = planned && (planned.side === "Long" ? buyError : sellError);
  const invalidOrder = live && !!buyError && !!sellError;
  return (
    <section
      className={s.box + " " + s.ticket + " " + ticketStyles.form}
      aria-label="Order ticket"
      onChange={() => {
        cancel();
      }}
    >
      {radarPosition && (
        <div className={s.radarReceipt} role="group" aria-label="Open radar position">
          <div className={s.row}>
            <strong>{radarPosition.symbol} · {radarPosition.side} · {radarPosition.leverage}×</strong>
            <span>Open · #{radarPosition.id.slice(-6)}</span>
          </div>
          <div className={s.row}>
            <span>Margin {cash(radarPosition.margin)} USDT</span>
            <span>Size {cash(radarPosition.margin*radarPosition.leverage)} USDT</span>
          </div>
        </div>
      )}
      <div className={s.row}>
        <h3 ref={heading} tabIndex={-1}>
          {radarPosition ? "New order" : "Place order"}
        </h3>
        <span className={ticketStyles.paper}>Paper trading · USDT</span>
      </div>
      {planned && (
        <div className={s.planNotice}>
          <b>{planned.side} plan · {cash(planned.budget)} USDT risk budget</b>
          <span>
            Review the prices before placing your order. Immediate fills use the taker rate.
            Gaps and funding can increase losses.
          </span>
          {live && planError && <strong>{planError}</strong>}
          <button
            type="button"
            className="link"
            onClick={() => {
              cancel();
              releaseBudget();
            }}
          >
            Remove budget and side limits
          </button>
        </div>
      )}
      <div className={s.segments} role="group" aria-label="Order type">
        {(["Market", "Limit"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => {
              cancel();
              setKind(k);
            }}
          >
            {k}
          </button>
        ))}
      </div>
      <div className={s.row + " " + s.quote} role="group" aria-label="Last market price">
        <span className={ticketStyles.market}>
          {quote.symbol}/USDT
          <span className={ticketStyles.freshness} data-ready={live}>
            {live ? Math.max(0, Math.floor((now - quote.asOf) / 1000)) + "s ago" : "Waiting for quote"}
          </span>
        </span>
        <b>{live ? price(quote.price) : "—"}</b>
      </div>
      {!market && (
        <div className={s.field}>
          <div className={s.row}>
            <label htmlFor="limit-price">Limit price (USDT)</label>
            <button
              type="button"
              className={s.link}
              disabled={!live}
              aria-describedby={!live ? "paper-order-note" : undefined}
              onClick={() => {
                cancel();
                setLimit(String(quote.price));
              }}
            >
              Use last price
            </button>
          </div>
          <input
            id="limit-price"
            required
            inputMode="decimal"
            aria-invalid={limit !== "" && (!Number.isFinite(buy.limit) || !(Number(buy.limit) > 0))}
            aria-describedby={invalidOrder ? "paper-order-note" : undefined}
            autoComplete="off"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            placeholder="Enter price"
          />
        </div>
      )}
      <div className={s.field}>
        <div className={s.row}>
          <label htmlFor="order-margin">Margin (USDT)</label>
          <button
            type="button"
            id="paper-available"
            className={s.adjust}
            aria-label={
              (account.rankedRun
                ? "Leaderboard funds locked, available "
                : "Adjust demo funds, available ") +
              cash(free) +
              " USDT"
            }
            title={account.rankedRun ? "Leave leaderboard to adjust funds" : "Adjust demo funds"}
            onClick={() => {
              cancel();
              openFunds();
            }}
          >
            Available <b>{cash(free)}</b>{" "}
            {account.rankedRun ? (
              <LockKeyhole size={13} aria-hidden />
            ) : (
              <Pencil size={13} aria-hidden />
            )}
          </button>
        </div>
        <input
          id="order-margin"
          type="number"
          inputMode="decimal"
          required
          placeholder="Min. 1 USDT"
          aria-describedby={invalidOrder ? "paper-available paper-order-note" : "paper-available"}
          min={1}
          max={free}
          step="0.01"
          value={margin}
          onChange={(e) => setMargin(e.target.value)}
        />
      </div>
      <div>
        <div className={s.row}>
          <label htmlFor="leverage">{radarPosition?"New order leverage":"Leverage"}</label>
          <output htmlFor="leverage" className={s.leverage}>
            {leverage}×
          </output>
        </div>
        <input
          id="leverage"
          type="range"
          min="1"
          max={maxLeverage}
          step="1"
          value={leverage}
          aria-valuetext={leverage + " times"}
          className={s.slider}
          onChange={(e) => setLeverage(Number(e.target.value))}
        />
        <div className={s.row} aria-hidden>
          <span>1×</span>
          <span>{maxLeverage}×</span>
        </div>
      </div>
      <FundingPanel symbol={quote.symbol} now={now} />
      <div className={s.levels} role="group" aria-labelledby="paper-exit-label">
        <div className={s.row} id="paper-exit-label">
          <span>Exit prices (USDT)</span>
          {planned && <span className={ticketStyles.paper}>Stop required by plan</span>}
        </div>
        <PriceFields values={prices} change={setPrices} />
        <PercentExits
          values={prices}
          entry={basis}
          change={(draft) => {
            cancel();
            setPrices(draft);
          }}
        />
      </div>
      {live &&
        previewOrders.map((input) => {
          const entry = expectedEntry(input, quote.price);
          return (
            <Estimates
              key={input.side}
              prices={input}
              preview={(_, level) => outcome({ ...input, entry }, level)}
            />
          );
        })}
      <details className={s.fees}>
        <summary>
          Trading fees · {rates.maker || "—"}% maker / {rates.taker || "—"}% taker
        </summary>
        <div className={s.actions}>
          {(["maker", "taker"] as const).map((key) => (
            <label className={s.field} key={key}>
              {key === "maker" ? "Maker (%)" : "Taker (%)"}
              <input
                type="number"
                inputMode="decimal"
                min={0}
                max={maxPaperFee}
                step="any"
                value={rates[key]}
                onChange={(e) => setRates({ ...rates, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <p className={s.note}>
          Resting limits use the maker rate. Immediate fills and exits use the taker rate.
          Set both rates to 0 to simulate trading without fees.
        </p>
      </details>
      <div className={ticketStyles.totals} id="paper-order-totals">
        <div className={s.row}>
          <span>Position size</span>
          <b>{amount > 0 && Number.isFinite(amount * leverage) ? cash(amount * leverage) : "—"} USDT</b>
        </div>
        {live && previewOrders.length > 0 && (
          <>
            <div className={s.row}>
              <span>Est. entry fee</span>
              <b className={ticketStyles.fee}>
                {previewOrders.length === 2 && buy.feePct === sell.feePct
                  ? feeText(openingFee(buy)) + " USDT"
                  : previewOrders.map((input) => (
                      <span key={input.side}>
                        {input.side} {feeText(openingFee(input))} USDT
                      </span>
                    ))}
              </b>
            </div>
            <div className={s.row}>
              <span>Available after order</span>
              <b>{cash(Math.max(0, free - amount))} USDT</b>
            </div>
          </>
        )}
      </div>
      {live && <OrderPreview last={quote.price} orders={previewOrders} />}
      {warning && (
        <TrendWarning
          message={warning.message}
          cancel={cancel}
          confirm={() => submit(warning.side, true)}
        />
      )}
      <div className={s.actions}>
        {[buy, sell].map((input) => {
          const long = input.side === "Long";
          const label = long ? "Buy / Long" : "Sell / Short";
          const blocked = planned && planned.side !== input.side;
          const error = long ? buyError : sellError;
          const reason = !live ? stale : blocked ? "Remove the plan limits to change direction." : error;
          const detailId = "paper-fill-" + input.side;
          return (
            <button
              key={input.side}
              type="button"
              className={long ? s.buy : s.sell}
              aria-label={label}
              aria-describedby={detailId + (reason ? " paper-order-note" : " paper-order-totals")}
              disabled={!live || !!error || submitted}
              title={reason ?? kind + (long ? " buy" : " sell")}
              onClick={() => submit(input.side)}
            >
              {label}
              <small id={detailId}>
                {!live
                  ? "Awaiting price"
                  : blocked
                    ? planned.side + " plan only"
                    : error
                      ? "Review order"
                      : execution(input)}
              </small>
            </button>
          );
        })}
      </div>
      <p
        id="paper-order-note"
        className={s.note + (invalidOrder ? " " + s.red : "")}
        role="status"
      >
        {!live
          ? "Orders pause until a fresh quote arrives."
          : planned
            ? planError ?? "Review your " + planned.side.toLowerCase() + " plan before placing the order."
            : hint ??
              (market
                ? "Each order opens a separate paper position."
                : "Resting limits reserve margin. A limit that crosses the last price fills immediately.")}
      </p>
    </section>
  );
}

function ExitEditor({
  latest,
  position,
  quote,
  account,
  now,
  accept,
  commit,
  done,
}: {
  position: Position | Pending;
  quote: Quote;
  account: Account;
  now: number;
  accept: Accept;
  latest: Latest;
  commit: Submit;
  done: () => void;
}) {
  const [values, change] = useState<Prices>({
    takeProfit: String(position.takeProfit ?? ""),
    stopLoss: String(position.stopLoss ?? ""),
  });
  const [rejectedAt, reject] = useState<number | null>(null);
  const pending = "limit" in position;
  const basis = pending ? { ...position, entry: position.limit } : position;
  const draft = levels(values);
  const validate = (time: number, q = quote) =>
    pending ? pendingExitError(position, draft, q, time) : exitError(position, q, time, draft);
  const issue = rejectedAt === quote.asOf ? stale : validate(now);
  return (
    <form
      className={s.editor}
      onSubmit={(event) => {
        event.preventDefault();
        const time = Date.now();
        const tick = latest(quote);
        if (!accept(tick, time) || validate(time, tick)) return reject(quote.asOf);
        if (position.takeProfit === draft.takeProfit && position.stopLoss === draft.stopLoss)
          return done();
        const next = pending
          ? updatePendingExits(account, position.id, draft, tick, time)
          : updateExits(account, position.id, tick, time, draft);
        if (next === account) return reject(quote.asOf);
        if (commit(next, position.symbol + " #" + position.id.slice(-6) + " exit prices updated."))
          done();
      }}
    >
      <div className={s.levels}>
        <PriceFields values={values} change={change} />
        <PercentExits values={values} change={change} side={position.side} entry={() => basis.entry} />
      </div>
      <div className={s.actions}>
        <button className={s.button} disabled={!!issue} type="submit">
          Save TP/SL
        </button>
        <button className={s.link} type="button" onClick={done}>
          Cancel
        </button>
      </div>
      {!issue && <Estimates prices={draft} preview={(_, level) => outcome(basis, level)} />}
      <p className={s.note + (issue ? " " + s.red : "")} role="status">
        {issue ?? "Enter prices in USDT. Leave a field blank to remove that exit."}
      </p>
    </form>
  );
}

function Portfolio({
  latest,
  accept,
  openFunds,
  funding,
  account,
  active,
  now,
  commit,
  privateMode,
  onSymbol,
  onChart,
}: {
  account: Account;
  active: Map<string, Quote>;
  latest: Latest;
  accept: Accept;
  openFunds: () => void;
  funding: FundingData;
  now: number;
  commit: Submit;
  privateMode: boolean;
  onSymbol: (s: string) => void;
  onChart: (ticket: { symbol: string; id: string }) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; error: string; asOf: number } | null>(null);
  const { positions, pending } = account;
  const net = realizedProfit(account);
  const rows = positions.map((p) => {
    const quote = active.get(p.symbol) ?? noQuote;
    return { p, quote, result: mark(p, quote, now) };
  });
  const pnl =
    rows.length && rows.every((r) => r.result) ? rows.reduce((n, r) => n + r.result!.profit, 0) : null;
  return (
    <section className={s.box}>
      <div className={s.row}>
        <h3>{account.rankedRun ? "Leaderboard account" : "Demo account"} · USDT</h3>
        {account.rankedRun ? (
          <div className={s.fundTools}>
            <button className={s.adjust} type="button" onClick={openFunds}>
              <LockKeyhole size={14} aria-hidden /> Adjust funds · Locked
            </button>
            <Link href="/leaderboard" className={s.link}>
              View rank
            </Link>
          </div>
        ) : confirm ? (
          <div className={s.actions}>
            <button
              className={s.reset}
              onClick={() => {
                if (commit(blank, "Demo account reset to 10,000 USDT.")) {
                  setConfirm(false);
                  setEditing(null);
                }
              }}
            >
              Erase &amp; reset
            </button>
            <button className={s.link} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className={s.fundTools}>
            <button className={s.link} onClick={openFunds}>
              Adjust funds
            </button>
            <button className={s.link} onClick={() => setConfirm(true)}>
              Reset account
            </button>
          </div>
        )}
      </div>
      {account.rankedRun && (
        <p className={s.note}>
          Starting balance locked at {rankedCash} USDT. Leaving to adjust funds resets your rank and
          clears open positions and pending orders.
        </p>
      )}
      {confirm && !account.rankedRun && (
        <p className={s.note}>
          Reset restores 10,000 USDT and erases open positions, pending orders, trade history and journal
          reviews on synced devices. To keep them, cancel and use Adjust funds.
        </p>
      )}
      <div className={s.stats}>
        <Stat title="Starting balance" value={cash(account.startingBalance ?? startingCash)} />
        <Stat title="Settled balance" value={cash(account.balance)} />
        <Stat
          title="Net equity"
          value={!rows.length ? cash(account.balance) : pnl === null ? "—" : cash(account.balance + pnl)}
        />
        <Stat title="Available" value={cash(available(account))} />
        <Stat title="Realized P&L" value={signed(net)} tone={net} />
        <Stat title="Open net P&L" value={pnl === null ? "—" : signed(pnl)} tone={pnl ?? 0} />
      </div>
      <div className={s.row}>
        <h3>
          Open positions <span>{positions.length}</span>
        </h3>
        {positions.length > 0 && <span>Isolated margin</span>}
      </div>
      {rows.map(({ p, quote, result }) => (
        <article key={p.id} className={s.trade} aria-label={p.symbol + " " + p.side + " position"}>
          <div className={s.row}>
            <button className={s.link} onClick={() => onSymbol(p.symbol)}>
              {p.symbol}/USDT
            </button>
            <span className={p.side === "Long" ? s.green : s.red}>
              {p.side} · {p.leverage}×
            </span>
            <span>
              {stamp(p.opened)} UTC · #{p.id.slice(-6)}
              {p.scalpAt && " · Scalp radar · No time limit"}
              {p.entryLiquidity && " · " + p.entryLiquidity + " " + p.feePct + "%"}
            </span>
            <div className={s.actions}>
              <button className={s.link} onClick={() => onChart(p)}>
                On chart
              </button>
              <button
                className={s.link}
                onClick={() => setEditing(editing === p.id ? null : p.id)}
                aria-expanded={editing === p.id}
              >
                Edit TP/SL
              </button>
              <button
                className={s.outline}
                disabled={!result || result.liquidated}
                onClick={() => {
                  const time = Date.now();
                  const tick = latest(quote);
                  if (!accept(tick, time))
                    return setFailure({ id: p.id, error: stale, asOf: active.get(p.symbol)?.asOf ?? 0 });
                  const next = closePosition(account, p.id, tick, time);
                  if (next === account)
                    return setFailure({ id: p.id, error: stale, asOf: active.get(p.symbol)?.asOf ?? 0 });
                  commit(
                    next,
                    p.symbol +
                      " #" +
                      p.id.slice(-6) +
                      " closed for " +
                      signed(next.history[0].profit) +
                      " USDT.",
                  );
                }}
              >
                Close position
              </button>
            </div>
          </div>
          <div className={s.figures}>
            <Stat title="Entry" value={price(p.entry)} />
            <Stat title="Last price" value={result ? price(result.exit) : "Waiting"} />
            <Stat title="Margin" value={cash(p.margin)} />
            <Stat title="Liquidation" value={price(liquidation(p, p.entry))} />
            <Stat title="Take profit" value={p.takeProfit ? price(p.takeProfit) : "—"} />
            <Stat title="Stop loss" value={p.stopLoss ? price(p.stopLoss) : "—"} />
            <Stat
              title="Net ROI"
              value={result ? pct(result.profit / p.margin) : "—"}
              tone={result?.profit}
            />
            <Stat title="Net P&L" value={result ? signed(result.profit) : "—"} tone={result?.profit} />
          </div>
          {(p.entryFee !== undefined || p.fundingEnabled) && (
            <div className={s.costs}>
              <span>Break-even {breakEvenPrice(p)} USDT</span>
              {p.entryFee !== undefined && <span>Entry fee {feeText(p.entryFee)} USDT</span>}
              {result && <span>Est. exit fee {feeText(result.exitFee)} USDT</span>}
              {p.fundingEnabled && (
                <span>
                  Funding{" "}
                  {p.fundingPaid === undefined ? "—" : feeText(Math.abs(p.fundingPaid)) + " USDT"}
                  {p.fundingPaid ? (p.fundingPaid < 0 ? " credited" : " paid") : ""}
                  {p.fundingIncomplete
                    ? " · incomplete"
                    : !knownFunding(funding, p.symbol, now)
                      ? " · unverified"
                      : ""}
                </span>
              )}
            </div>
          )}
          {failure?.id === p.id && failure.asOf === active.get(p.symbol)?.asOf && (
            <p className={s.red} role="alert">
              {failure.error}
            </p>
          )}
          {editing === p.id && (
            <ExitEditor
              key={[p.id, p.takeProfit, p.stopLoss].join("-")}
              position={p}
              {...{ quote, account, now, commit, accept, latest }}
              done={() => setEditing(null)}
            />
          )}
        </article>
      ))}
      <div className={s.row}>
        <h3>
          Pending orders <span>{pending.length}</span>
        </h3>
      </div>
      {pending.map((p) => (
        <article key={p.id} className={s.trade} aria-label={p.symbol + " " + p.side + " limit order"}>
          <div className={s.row}>
            <button className={s.link} onClick={() => onSymbol(p.symbol)}>
              {p.symbol}/USDT
            </button>
            <span className={p.side === "Long" ? s.green : s.red}>
              {p.side === "Long" ? "Buy limit" : "Sell limit"} · {p.leverage}×
            </span>
            <span>
              {stamp(p.placed)} UTC · #{p.id.slice(-6)}
              {p.entryLiquidity && " · " + p.entryLiquidity + " " + p.feePct + "%"}
            </span>
            <div className={s.actions}>
              <button className={s.link} onClick={() => onChart(p)}>
                On chart
              </button>
              <button
                className={s.link}
                onClick={() => setEditing(editing === p.id ? null : p.id)}
                aria-expanded={editing === p.id}
              >
                Edit TP/SL
              </button>
              <button
                className={s.outline}
                onClick={() => {
                  const q = latest(active.get(p.symbol) ?? { ...noQuote, symbol: p.symbol });
                  const at = Date.now();
                  const current = usable(q, at) ? q : undefined;
                  if (current) {
                    if (!accept(current, at))
                      return setFailure({
                        id: p.id,
                        error: stale,
                        asOf: active.get(p.symbol)?.asOf ?? 0,
                      });
                    const issue = pendingActionError(p, current, at);
                    if (issue) return setFailure({ id: p.id, error: issue, asOf: current.asOf });
                  }
                  const next = cancelOrder(account, p.id, current, at);
                  if (next === account)
                    return setFailure({ id: p.id, error: stale, asOf: active.get(p.symbol)?.asOf ?? 0 });
                  commit(next, p.symbol + " limit canceled. " + cash(p.margin) + " USDT released.");
                }}
              >
                Cancel order
              </button>
            </div>
          </div>
          <div className={s.figures}>
            <Stat title="Limit price" value={price(p.limit)} />
            <Stat title="Reserved" value={cash(p.margin)} />
            <Stat title="Take profit" value={p.takeProfit ? price(p.takeProfit) : "—"} />
            <Stat title="Stop loss" value={p.stopLoss ? price(p.stopLoss) : "—"} />
          </div>
          {failure?.id === p.id && failure.asOf === active.get(p.symbol)?.asOf && (
            <p className={s.red} role="alert">
              {failure.error}
            </p>
          )}
          {editing === p.id && (
            <ExitEditor
              key={["pending", p.id, p.takeProfit, p.stopLoss].join("-")}
              position={p}
              quote={active.get(p.symbol) ?? noQuote}
              {...{ account, now, commit, accept, latest }}
              done={() => setEditing(null)}
            />
          )}
        </article>
      ))}
      <p className={s.disclaimer}>
        {privateMode
          ? "Browser storage unavailable. Wait for cloud sync before leaving. "
          : "Changes sync when connected. "}
        Keep Coinframe open and connected. Stops and targets use the first qualifying price received. A
        gap can change the fill. During a disconnect or browser suspension, a touch can be missed.
        Liquidation takes priority. Simulated losses are capped at the position’s margin. Net equity
        includes estimated closing fees.
      </p>
    </section>
  );
}
const History = memo(function History({ account }: { account: Account }) {
  return (
    <section className={s.box}>
      <div className={s.row}>
        <h3>
          Trade history <span>Last 100 closes</span>
        </h3>
        <Link className="link" href="/journal">
          Open trade journal →
        </Link>
      </div>
      {account.history.length ? (
        <div className={s.scroll} role="region" aria-label="Trade history" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {[
                  "Closed (UTC)",
                  "Market",
                  "Side",
                  "Margin",
                  "Entry",
                  "Trigger",
                  "Fill",
                  "Reason",
                  "Fees",
                  "ROI",
                  "Net P&L",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {account.history.map((t) => (
                <tr key={t.id}>
                  <td>{stamp(t.closed)}</td>
                  <td>{t.symbol}/USDT</td>
                  <td>
                    {t.side} {t.leverage}×
                  </td>
                  <td>{cash(t.margin)}</td>
                  <td>{price(t.entry)}</td>
                  <td>{triggerText(t)}</td>
                  <td>{exactPrice.format(t.exit)}</td>
                  <td>{t.reason ?? (t.liquidated ? "Liquidation" : "Manual")}</td>
                  <td>
                    {t.entryFee !== undefined && t.exitFee !== undefined
                      ? feeText(t.entryFee + t.exitFee)
                      : "—"}
                  </td>
                  <td className={color(t.profit)}>{pct(t.profit / t.margin)}</td>
                  <td className={color(t.profit)}>{signed(t.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={s.note}>No closed trades yet.</p>
      )}
    </section>
  );
});
