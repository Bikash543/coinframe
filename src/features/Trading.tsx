"use client";

import dynamic from "next/dynamic";
import { applyFunding, flagUnverifiedCloses, knownFunding, type FundingData } from "./paperFunding";
import {
  FundingPanel,
  PaperContext,
  TrendWarning,
  useTrendWarning,
  usePaperFunding,
} from "./PaperContext";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentProps } from "react";
import type { ChartTargets } from "./ChartWorkspace";
import MarketChart from "./MarketChart";
import { price } from "@/lib/format";
import {
  blank,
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
  pendingExitError,
  updatePendingExits,
  updateExits,
  mark,
  placeOrder,
  startingCash,
  adjustFunds,
  minimumStartingBalance,
  maxStartingBalance,
  realizedProfit,
  usable,
} from "./engine";
import type { Account, Exits, Position, Quote, Side, Order } from "./engine";
import { PaperCloud, usePaperAccount } from "./PaperCloud";
import s from "./trading.module.css";

const TradeJournal = dynamic(() => import("./TradeJournal"));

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

type Workspace = Props & { owner: string; route: string; chart: ComponentProps<typeof MarketChart> };
type Submit = (next: Account, message: string) => boolean;
const noQuote: Quote = { symbol: "", price: null, asOf: 0 };

export default function TradingWorkspace(props: Workspace) {
  // Dashboard keys this component by verified user ID, so logout discards every in-memory draft.
  const visible = props.route === "paper-trading" || props.route === "journal";
  const { account, now, store, wallet, view } = usePaperAccount(props.owner, visible);
  const { privateMode, conflict } = view;
  const [message, setMessage] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  const openFunds = () => setAdjusting(true);
  const [chartTicket, setChartTicket] = useState<{ symbol: string; id: string }>();
  function focusTicket({ symbol, id }: { symbol: string; id: string }) {
    setChartTicket({ symbol, id });
    props.onSymbol(symbol);
  }
  const { quotes, route, chart } = props;
  const funding = usePaperFunding(account, route === "paper-trading" ? props.symbol : "");
  const activeSymbols = useMemo(
    () => new Set(account ? [...account.positions, ...account.pending].map((t) => t.symbol) : []),
    [account],
  );
  const active = useMemo(() => {
    const map = new Map<string, Quote>();
    if (activeSymbols.size)
      for (const q of quotes ?? []) if (activeSymbols.has(q.symbol)) map.set(q.symbol, q);
    return map;
  }, [quotes, activeSymbols]);

  function commit(next: Account, text: string) {
    const saved = store(flagUnverifiedCloses(account, next, funding));
    setMessage(saved ? text : "Another tab changed the account. Review your orders and try again.");
    return saved;
  }
  // Settle every watched symbol in one update, even while viewing another dashboard page.
  const settle = useEffectEvent(() => {
    if (!account || conflict) return;
    const time = Date.now();
    let next = applyFunding(account, funding, time);
    for (const quote of active.values()) next = processQuote(next, quote, time);
    if (next === account) return;
    const filled = account.pending.length - next.pending.length;
    const closed = account.positions.length + filled - next.positions.length;
    const exit = next.history.find((h) => !account.history.some((previous) => h.id === previous.id));
    commit(
      next,
      [
        filled ? filled + " limit " + (filled === 1 ? "order filled." : "orders filled.") : "",
        closed === 1 && exit
          ? exit.symbol +
            " · " +
            exit.reason +
            " at " +
            price(exit.exit) +
            " (" +
            signed(exit.profit) +
            " USDT)."
          : closed
            ? closed + " positions closed. See trade history."
            : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  });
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

  if (!visible) return null;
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
  if (route === "journal")
    return (
      <>
        {cloud}
        <TradeJournal {...{ account, store, privateMode }} />
      </>
    );

  return (
    <div className={s.wrap}>
      {cloud}
      <PaperContext.Provider value={{ funding, candles: chart.candles, interval: chart.interval }}>
        <PaperDesk
          key={props.symbol}
          quote={props}
          target={chartTicket?.symbol === props.symbol ? chartTicket.id : undefined}
          setTarget={(id) => setChartTicket({ symbol: props.symbol, id })}
          {...{ account, now, commit, chart, openFunds }}
        />
      </PaperContext.Provider>
      {message && (
        <p className={s.feedback} role="status">
          {message}
        </p>
      )}
      <Portfolio
        {...{ account, active, now, commit, privateMode, funding, openFunds }}
        onSymbol={props.onSymbol}
        onChart={focusTicket}
      />
      <History account={account} />
      {adjusting && (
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

type Prices = { takeProfit: string; stopLoss: string };
const emptyLevels: Prices = { takeProfit: "", stopLoss: "" };
function levels({ takeProfit, stopLoss }: Prices): Exits {
  return {
    takeProfit: takeProfit === "" ? undefined : Number(takeProfit),
    stopLoss: stopLoss === "" ? undefined : Number(stopLoss),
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
  const rows = (["takeProfit", "stopLoss"] as const).map((field) => {
    const level = prices[field];
    const value = level && preview(field, level);
    if (!value) return null;
    return (
      <div key={field}>
        <span>{field === "takeProfit" ? "Est. at TP" : "Est. at SL"}</span>
        <b className={color(value.profit)}>{value.text}</b>
      </div>
    );
  });
  if (!rows.some(Boolean)) return null;
  return (
    <div className={s.estimates} aria-label="Estimated profit and loss">
      {rows}
      <small>Net return on margin includes fees and recorded funding. Fills can vary.</small>
    </div>
  );
}

function PaperDesk({
  target,
  setTarget,
  chart,
  quote,
  account,
  now,
  commit,
  openFunds,
}: {
  target?: string;
  setTarget: (id: string) => void;
  chart: Workspace["chart"];
  openFunds: () => void;
  quote: Quote;
  account: Account;
  now: number;
  commit: Submit;
}) {
  const [prices, setPrices] = useState(emptyLevels);
  const [kind, setKind] = useState<"Market" | "Limit">("Market");
  const [limit, setLimit] = useState("");
  const [draftMargin, setMargin] = useState<string>();
  // Respect edits, and scale only the untouched default for smaller accounts.
  const margin =
    draftMargin ??
    String(Math.min(500, Math.max(1, Math.floor((account.startingBalance ?? startingCash) * 5) / 100)));
  const [leverage, setLeverage] = useState(2);
  const [rates, setRates] = useState({
    maker: String(defaultPaperFees.maker),
    taker: String(defaultPaperFees.taker),
  });
  const limitPrice = kind === "Market" ? undefined : Number(limit);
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
    // Only show the direction whose exits are valid at the expected fill.
    for (const side of ["Long", "Short"] as const) {
      const ticket = { ...order(side), [field]: level };
      if (!orderError(account, quote, now, ticket)) {
        return outcome({ ...ticket, entry: expectedEntry(ticket, quote.price) }, level);
      }
    }
    return null;
  };
  const tickets = [...account.positions, ...account.pending].filter((t) => t.symbol === quote.symbol);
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
    selected:
      target === undefined
        ? (tickets[0]?.id ?? "new")
        : tickets.some((t) => t.id === target)
          ? target
          : "new",
    select: setTarget,
    estimate(id, field, level) {
      if (id === "new") return preview(field, level);
      const ticket = tickets.find((t) => t.id === id);
      if (!ticket) return null;
      const exits = { takeProfit: ticket.takeProfit, stopLoss: ticket.stopLoss, [field]: level };
      if ("limit" in ticket) {
        if (pendingExitError(ticket, exits)) return null;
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
      const error = pending ? pendingExitError(ticket, exits) : exitError(ticket, quote, at, exits);
      if (error) return error;
      const next = pending
        ? updatePendingExits(account, id, exits)
        : updateExits(account, id, quote, at, exits);
      if (next === account) return null;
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
    setPrices(emptyLevels);
    return true;
  }
  return (
    <div className={s.desk}>
      <MarketChart {...chart} now={now} paper={account} targets={targets} />
      <OrderForm
        {...{
          quote,
          account,
          now,
          prices,
          preview,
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
  preview,
  prices,
  setPrices,
  account,
  quote,
  now,
  commit,
}: {
  openFunds: () => void;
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
  preview: Preview;
  order: (side: Side) => Order;
  prices: Prices;
  setPrices: (value: Prices) => void;
  account: Account;
  quote: Quote;
  now: number;
  commit: Submit;
}) {
  const [invalidSide, setInvalidSide] = useState<Side | null>(null);
  const market = kind === "Market";
  const live = usable(quote, now);
  const free = available(account);
  const amount = Number(margin);

  const buyError = orderError(account, quote, now, order("Long"));
  const sellError = orderError(account, quote, now, order("Short"));
  const error = invalidSide === "Long" ? buyError : invalidSide === "Short" ? sellError : null;

  const { review, warning, cancel } = useTrendWarning(order, now);
  function submit(side: Side, confirm = false) {
    const time = Date.now();
    const input = order(side);
    const issue = orderError(account, quote, time, input);
    if (issue) {
      cancel();
      return setInvalidSide(side);
    }
    setInvalidSide(null);
    if (!review(input, time, confirm)) return;
    const next = placeOrder(account, quote, time, input);
    const pending = next.pending.length > account.pending.length;
    const ticket = quote.symbol + "/USDT · " + side;
    const text = pending
      ? ticket + " limit placed at " + price(next.pending[0].limit) + "."
      : ticket + " opened at " + price(next.positions[0].entry) + ".";
    commit(next, text);
    setInvalidSide(null);
  }
  const hint =
    buyError && sellError
      ? buyError === sellError
        ? buyError
        : "Check your exit prices against the entry and leverage."
      : null;
  return (
    <section
      className={s.box + " " + s.ticket}
      aria-label="Order ticket"
      onChange={() => {
        cancel();
        setInvalidSide(null);
      }}
    >
      <div className={s.row}>
        <h3>Place order</h3>
        <span>Paper trading · USDT</span>
      </div>
      <div className={s.segments} role="group" aria-label="Order type">
        {(["Market", "Limit"] as const).map((k) => (
          <button
            key={k}
            aria-pressed={kind === k}
            onClick={() => {
              cancel();
              setKind(k);
              setInvalidSide(null);
            }}
          >
            {k}
          </button>
        ))}
      </div>
      <div className={s.row + " " + s.quote}>
        <span>{quote.symbol}/USDT · Last price</span>
        <b>{live ? price(quote.price) : "Waiting for quote"}</b>
      </div>
      {!market && (
        <div className={s.field}>
          <div className={s.row}>
            <label htmlFor="limit-price">Limit price (USDT)</label>
            <button
              className={s.link}
              disabled={!live}
              onClick={() => {
                cancel();
                setLimit(String(quote.price));
                setInvalidSide(null);
              }}
            >
              Use last price
            </button>
          </div>
          <input
            id="limit-price"
            inputMode="decimal"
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
            className={s.adjust}
            aria-label={"Adjust demo funds, available " + cash(free) + " USDT"}
            title="Adjust demo funds"
            onClick={() => {
              cancel();
              openFunds();
            }}
          >
            Available <b>{cash(free)}</b> <Pencil size={13} aria-hidden />
          </button>
        </div>
        <input
          id="order-margin"
          type="number"
          min={1}
          max={free}
          step="0.01"
          value={margin}
          onChange={(e) => setMargin(e.target.value)}
        />
      </div>
      <div>
        <div className={s.row}>
          <label htmlFor="leverage">Leverage</label>
          <output htmlFor="leverage" className={s.leverage}>
            {leverage}×
          </output>
        </div>
        <input
          id="leverage"
          type="range"
          min="1"
          max="20"
          step="1"
          value={leverage}
          aria-valuetext={leverage + " times"}
          className={s.slider}
          onChange={(e) => setLeverage(Number(e.target.value))}
        />
        <div className={s.row} aria-hidden>
          <span>1×</span>
          <span>20×</span>
        </div>
      </div>
      <FundingPanel symbol={quote.symbol} now={now} />
      <PriceFields values={prices} change={setPrices} />
      <Estimates prices={levels(prices)} preview={preview} />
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
          Defaults use example Binance USDⓈ-M rates. Resting limits pay maker fees. Immediate fills and
          exits pay taker fees. Enter 0 to simulate no fees.
        </p>
      </details>
      <div className={s.row + " " + s.total}>
        <span>Position size</span>
        <b>{amount > 0 && Number.isFinite(amount * leverage) ? cash(amount * leverage) : "—"} USDT</b>
      </div>
      {live && (
        <OrderPreview
          last={quote.price}
          orders={[...(buyError ? [] : [order("Long")]), ...(sellError ? [] : [order("Short")])]}
        />
      )}
      {warning && (
        <TrendWarning
          message={warning.message}
          cancel={cancel}
          confirm={() => submit(warning.side, true)}
        />
      )}
      <div className={s.actions}>
        <button
          className={s.buy}
          disabled={!live}
          title={buyError ?? kind + " buy"}
          onClick={() => submit("Long")}
        >
          Buy / Long
        </button>
        <button
          className={s.sell}
          disabled={!live}
          title={sellError ?? kind + " sell"}
          onClick={() => submit("Short")}
        >
          Sell / Short
        </button>
      </div>
      {error ? (
        <p role="alert" className={s.note + " " + s.red}>
          {error}
        </p>
      ) : (
        <p className={s.note}>
          {hint ??
            (market
              ? "Each order opens a new position at the last price."
              : "Buys fill at or below the limit. Sells fill at or above it.")}
        </p>
      )}
    </section>
  );
}

function ExitEditor({
  position,
  quote,
  account,
  now,
  commit,
  done,
}: {
  position: Position;
  quote: Quote;
  account: Account;
  now: number;
  commit: Submit;
  done: () => void;
}) {
  const [values, change] = useState<Prices>({
    takeProfit: String(position.takeProfit ?? ""),
    stopLoss: String(position.stopLoss ?? ""),
  });
  const draft = levels(values);
  const issue = exitError(position, quote, now, draft);
  return (
    <form
      className={s.editor}
      onSubmit={(event) => {
        event.preventDefault();
        const time = Date.now();
        if (exitError(position, quote, time, draft)) return;
        const next = updateExits(account, position.id, quote, time, draft);
        if (next === account || commit(next, position.symbol + " exit prices updated.")) done();
      }}
    >
      <PriceFields values={values} change={change} />
      <div className={s.actions}>
        <button className={s.button} disabled={!!issue} type="submit">
          Save TP/SL
        </button>
        <button className={s.link} type="button" onClick={done}>
          Cancel
        </button>
      </div>
      {!issue && <Estimates prices={draft} preview={(_, level) => outcome(position, level)} />}
      <p className={s.note} role="status">
        {issue ?? "Enter prices in USDT. Leave a field blank to remove that exit."}
      </p>
    </form>
  );
}

function Portfolio({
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
        <h3>Demo account · USDT</h3>
        {confirm ? (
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
      {confirm && (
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
                  const next = closePosition(account, p.id, quote, Date.now());
                  if (next !== account)
                    commit(next, p.symbol + " closed for " + signed(next.history[0].profit) + " USDT.");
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
          {editing === p.id && (
            <ExitEditor
              key={[p.id, p.takeProfit, p.stopLoss].join("-")}
              position={p}
              {...{ quote, account, now, commit }}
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
            <button className={s.link} onClick={() => onChart(p)}>
              On chart
            </button>
            <button
              className={s.outline}
              onClick={() =>
                commit(
                  cancelOrder(account, p.id),
                  p.symbol + " limit canceled. " + cash(p.margin) + " USDT released.",
                )
              }
            >
              Cancel order
            </button>
          </div>
          <div className={s.figures}>
            <Stat title="Limit price" value={price(p.limit)} />
            <Stat title="Reserved" value={cash(p.margin)} />
            <Stat title="Take profit" value={p.takeProfit ? price(p.takeProfit) : "—"} />
            <Stat title="Stop loss" value={p.stopLoss ? price(p.stopLoss) : "—"} />
          </div>
        </article>
      ))}
      <p className={s.disclaimer}>
        {privateMode
          ? "Browser storage unavailable. Wait for cloud sync before leaving. "
          : "Changes sync when connected. "}
        Orders run only while signed in with the app open. Exits use the next qualifying quote and can
        skip a price. Isolated margin covers fees and funding. Net equity includes estimated closing
        fees. Losses are capped at each position’s margin. Slippage is excluded.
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
                  "Exit",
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
                  <td>{price(t.exit)}</td>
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
