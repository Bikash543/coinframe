"use client";
import Link from "next/link";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronRight, Download, X } from "lucide-react";
import { Coin } from "./Prices";
import { price, short } from "@/lib/format";
import type { Account, Closed } from "./engine";
import {
  annotate,
  filteredTrades,
  journalCsv,
  noFilters,
  noteLimit,
  parseTags,
  performanceOf,
  reason,
  reviewOf,
  tagLimit,
  tagLength,
  tradeMetrics,
  type Filters,
} from "./journal";
import s from "./journal.module.css";

type Props = { account: Account; privateMode: boolean; store: (account: Account) => boolean };
const tone = (v: number) => (v > 0 ? "positive" : v < 0 ? "negative" : "");
const cash = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});
function money(v: number, signed = true) {
  if (Math.abs(v) < 1e-10) return "0.00";
  return (v < 0 ? "−" : signed ? "+" : "") + (Math.abs(v) < 0.005 ? "<0.01" : cash.format(Math.abs(v)));
}
const feeNumber = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 5 });
function cost(amount?: number | null) {
  if (amount == null) return "—";
  const value = Math.abs(amount);
  return (amount < 0 ? "−" : "") + (value > 0 && value < 0.00001 ? "<0.00001" : feeNumber.format(value));
}
function duration(ms: number | null) {
  if (ms === null) return "—";
  const minutes = Math.floor(ms / 60000);
  if (!minutes) return Math.floor(ms / 1000) + "s";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + (minutes % 60) + "m";
  return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}
const ratio = (r: number | null) => (r === null ? "—" : "1 : " + money(r, false));
const realized = (r: number | null) => (r === null ? "—" : money(r) + "R");

function download(rows: Closed[]) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob(["\ufeff", journalCsv(rows)], { type: "text/csv;charset=utf-8;" }),
  );
  link.download = "coinframe-paper-trades-" + new Date().toISOString().slice(0, 10) + ".csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
type Summary = ReturnType<typeof performanceOf>;

function Curve({ curve, net }: Summary) {
  const gradient = useId().replaceAll(":", "");
  const [cursor, setCursor] = useState<number | null>(null);
  const values = [0, ...curve.map((t) => t.value)];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const n = curve.length;
  const x = (idx: number) => (idx / n) * 100;
  const y = (v: number) => (max === min ? 50 : 6 + (88 * (max - v)) / (max - min));
  const line = values.map((v, i) => (i ? "L" : "M") + x(i) + " " + y(v)).join(" ");
  const index = cursor === null ? n : Math.min(cursor, n);
  const point = curve[index - 1];
  const label = point ? timestamp.format(point.closed) + " UTC" : "Start";
  const output = money(values[index]) + " USDT";
  return (
    <div className={s.graph} role="group" aria-label="Cumulative realized profit and loss">
      <div className={s.row}>
        <h3>Cumulative P&amp;L</h3>
        <span>
          {label} <strong className={tone(values[index])}>{output}</strong>
        </span>
      </div>
      <div className={s.plot}>
        <div className={s.axis}>
          {max !== min && (
            <>
              <span>{short(max)}</span>
              <span>{short(min)}</span>
            </>
          )}
          {max === min && <span>0</span>}
        </div>
        <div
          className={s.trace}
          onPointerLeave={() => setCursor(null)}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setCursor(
              Math.max(0, Math.min(n, Math.round(((event.clientX - box.left) / box.width) * n))),
            );
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className={tone(net)}>
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="currentColor" stopOpacity=".18" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
              </linearGradient>
            </defs>
            {[6, 28, 50, 72, 94].map((v) => (
              <path
                key={v}
                d={"M0 " + v + "H100"}
                stroke="var(--line)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <path
              d={"M0 " + y(0) + "H100"}
              stroke="var(--muted)"
              strokeWidth="1"
              strokeDasharray="4 5"
              vectorEffect="non-scaling-stroke"
            />
            <path d={line + " L100 100 H0 Z"} fill={"url(#" + gradient + ")"} />
            <path
              d={line}
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
          </svg>
          <span className={s.cursor} style={{ left: x(index) + "%" }} />
          <i
            className={s.dot + " " + tone(net)}
            style={{ left: x(index) + "%", top: y(values[index]) + "%" }}
          />
          <input
            type="range"
            min={0}
            max={n}
            value={index}
            aria-label="Inspect cumulative P&L by close"
            aria-valuetext={label + " · " + output}
            onChange={(e) => setCursor(Number(e.target.value))}
            onBlur={() => setCursor(null)}
          />
        </div>
      </div>
      <div className={s.row}>
        <span>Start · 0 USDT</span>
        <span>
          {n} {n === 1 ? "settlement" : "settlements"} · oldest first
        </span>
      </div>
    </div>
  );
}

function SummaryPanel({ rows }: { rows: Closed[] }) {
  const data = performanceOf(rows);
  const { wins, losses, flat, net, winRate, drawdown } = data;
  return (
    <section className={"panel " + s.summary} aria-label="Paper trade performance">
      <div className={s.metrics}>
        <div>
          <span>Net P&amp;L · USDT</span>
          <b className={tone(net)}>{money(net)}</b>
        </div>
        <div>
          <span>Net ROI on margin</span>
          <b className={tone(net)}>{data.roiPct === null ? "—" : money(data.roiPct) + "%"}</b>
        </div>
        <div>
          <span>Win rate</span>
          <b>{winRate === null ? "—" : (winRate * 100).toFixed(1) + "%"}</b>
        </div>
        <div>
          <span>Max drawdown · USDT</span>
          <b>{money(drawdown, false)}</b>
        </div>
        <div>
          <span>Fees paid · USDT</span>
          <b>{cost(data.fees)}</b>
          {data.feeCount < rows.length && (
            <small>
              {data.feeCount} of {rows.length} recorded
            </small>
          )}
        </div>
        <div>
          <span>Funding paid · USDT</span>
          <b>{cost(data.funding)}</b>
          {data.incomplete > 0 ? (
            <small>Partial funding history</small>
          ) : (
            data.fundingCount < rows.length && (
              <small>
                {data.fundingCount} of {rows.length} recorded
              </small>
            )
          )}
        </div>
        <div>
          <span>Avg. planned risk / reward</span>
          <b>{ratio(data.avgPlannedRR)}</b>
          {data.rrCount < rows.length && <small>{data.rrCount} valid plans</small>}
        </div>
        <div>
          <span>Avg. realized R</span>
          <b className={tone(data.avgRealizedR ?? 0)}>{realized(data.avgRealizedR)}</b>
          {data.rCount < rows.length && <small>{data.rCount} with initial risk</small>}
        </div>
      </div>
      <div className={s.analytics}>
        <Curve {...data} />
        <div className={s.outcomes}>
          <div className={s.row}>
            <h3>Outcomes</h3>
            <span>
              {rows.length} {rows.length === 1 ? "trade" : "trades"}
            </span>
          </div>
          <div className={s.distribution} aria-hidden="true">
            <i style={{ flex: wins, background: "var(--green)" }} />
            <i style={{ flex: flat, background: "var(--muted)" }} />
            <i style={{ flex: losses, background: "var(--red)" }} />
          </div>
          <div className={s.row}>
            <span>
              <i className="positive" />
              Wins
            </span>
            <b>{wins}</b>
          </div>
          <div className={s.row}>
            <span>
              <i className={s.neutral} />
              Break-even
            </span>
            <b>{flat}</b>
          </div>
          <div className={s.row}>
            <span>
              <i className="negative" />
              Losses
            </span>
            <b>{losses}</b>
          </div>
          <div className={s.row}>
            <span title="Net wins divided by absolute net losses. Requires a loss.">Profit factor</span>
            <b>{data.profitFactor === null ? "—" : money(data.profitFactor, false)}</b>
          </div>
          <div className={s.row}>
            <span>Avg. net P&amp;L</span>
            <b className={tone(net)}>{money(net / rows.length)} USDT</b>
          </div>
        </div>
      </div>
    </section>
  );
}

function ReviewDialog({
  trade,
  account,
  store,
  privateMode,
  dismiss,
}: { trade: Closed; dismiss: (saved: boolean) => void } & Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const original = reviewOf(trade);
  const [note, setNote] = useState(original.note);
  const [text, setText] = useState(original.tags.join(", "));
  const [conflict, setConflict] = useState(false);
  const tags = parseTags(text);
  const invalid = tags.length > tagLimit || tags.some((t) => t.length > tagLength);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = old;
    };
  }, []);
  const metrics = tradeMetrics(trade);
  const details = [
    ["Opened · UTC", timestamp.format(trade.opened)],
    ["Closed · UTC", timestamp.format(trade.closed)],
    ["Time held", duration(metrics.durationMs)],
    ["Entry · USDT", price(trade.entry)],
    ["Exit · USDT", price(trade.exit)],
    ["Net ROI on margin", money(metrics.roiPct) + "%"],
    ["Margin · USDT", money(trade.margin, false)],
    ["Entry size · USDT", money(trade.margin * trade.leverage, false)],
    ["Entry type", trade.entryLiquidity ?? "—"],
    ["Initial stop", trade.entryPlan?.stopLoss ? price(trade.entryPlan.stopLoss) : "—"],
    ["Initial target", trade.entryPlan?.takeProfit ? price(trade.entryPlan.takeProfit) : "—"],
    ["Planned risk / reward", ratio(metrics.plannedRR)],
    ["Initial risk · USDT", cost(metrics.risk)],
    ["Planned reward · USDT", cost(metrics.reward)],
    ["Realized R", realized(metrics.realizedR)],
    ["Final stop", trade.stopLoss ? price(trade.stopLoss) : "—"],
    ["Final target", trade.takeProfit ? price(trade.takeProfit) : "—"],
    ["Funding paid · USDT", cost(trade.fundingPaid) + (trade.fundingIncomplete ? " · partial" : "")],
    ["Entry fee · USDT", cost(trade.entryFee)],
    ["Exit fee · USDT", cost(trade.exitFee)],
    ["Fees paid · USDT", cost(metrics.fees)],
  ];
  return (
    <dialog
      ref={ref}
      className={"popup " + s.dialog}
      aria-label="Trade review"
      onCancel={() => dismiss(false)}
    >
      <form
        className={"popup-content " + s.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (invalid) return;
          const next = annotate(account, trade, { note, tags });
          if (next && store(next)) dismiss(true);
          else setConflict(true);
        }}
      >
        <div className={s.row}>
          <h2>
            <Coin symbol={trade.symbol} size={24} />
            {trade.symbol}/USDT
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close review"
            onClick={() => dismiss(false)}
          >
            <X size={18} />
          </button>
        </div>
        <div className={s.row}>
          <span>
            {trade.side} · {trade.leverage}× · {reason(trade)}
          </span>
          <strong className={tone(trade.profit)}>Net P&amp;L {money(trade.profit)} USDT</strong>
        </div>
        <dl className={s.details}>
          {details.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <label>
          Tags
          <input
            placeholder="Breakout, retest, plan followed"
            value={text}
            maxLength={240}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={invalid}
            aria-describedby="tag-hint"
          />
        </label>
        <small id="tag-hint" className={invalid ? "negative" : ""}>
          Up to {tagLimit} comma-separated tags, {tagLength} characters each.
        </small>
        <label>
          Trade note
          <textarea
            rows={4}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={noteLimit}
            placeholder="What was your setup? What would you change?"
          />
        </label>
        <div className={s.row}>
          <span>{privateMode ? "No offline backup" : "Syncs with your demo account"}</span>
          <span>
            {note.length}/{noteLimit}
          </span>
        </div>
        {conflict && (
          <p role="alert" className="negative">
            The account changed elsewhere. Copy your note and reopen the trade to review it.
          </p>
        )}
        <div className={s.buttons}>
          <button className="control" type="button" onClick={() => dismiss(false)}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={invalid}>
            Save review
          </button>
        </div>
      </form>
    </dialog>
  );
}

function TradeJournal({ account, store, privateMode }: Props) {
  const [filters, setFilters] = useState(noFilters);
  const [editing, setEditing] = useState<Closed | null>(null);
  const [updated, setUpdated] = useState("");
  const history = account.history;
  const visible = useMemo(() => filteredTrades(history, filters), [history, filters]);
  const markets = [...new Set(history.map((t) => t.symbol))].sort();
  const tags = [...new Set(history.flatMap((t) => reviewOf(t).tags))].sort();
  if (!history.length)
    return (
      <section className={"panel " + s.empty}>
        <div>
          <h2>No closed trades yet</h2>
          <p>
            {account.positions.length
              ? "Your open positions will appear here when they close."
              : "After a paper trade closes, you can review its return and add notes and tags."}
          </p>
        </div>
        <Link className="primary" href="/paper-trading">
          Go to paper trading <ArrowRight size={15} />
        </Link>
      </section>
    );
  function filter(field: keyof Filters, label: string, options: string[]) {
    return (
      <select
        className="control"
        aria-label={"Filter by " + field}
        value={filters[field]}
        onChange={(e) => {
          setFilters({ ...filters, [field]: e.target.value });
          setUpdated("");
        }}
      >
        <option value="">{label}</option>
        {filters[field] && !options.includes(filters[field]) && <option>{filters[field]}</option>}
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  }
  return (
    <div className={s.workspace}>
      <div className={s.toolbar}>
        <div className={s.filters}>
          {filter("market", "All markets", markets)}
          {filter("side", "Both sides", ["Long", "Short"])}
          {filter("outcome", "All outcomes", ["Win", "Loss", "Flat"])}
          {filter("exit", "All exits", [...new Set(history.map(reason))].sort())}
          {filter("review", "All reviews", ["Needs review", "Reviewed"])}
          {(tags.length > 0 || filters.tag) && filter("tag", "All tags", tags)}
          {Object.values(filters).some(Boolean) && (
            <button
              className="link"
              onClick={() => {
                setFilters(noFilters);
                setUpdated("");
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        <button
          className="control"
          onClick={() => download(visible)}
          disabled={!visible.length}
          title="Export matching trades, reviews and tags"
        >
          <Download size={15} /> Export CSV
        </button>
      </div>
      {privateMode && (
        <p className="offline-note">
          Browser storage unavailable. Wait for cloud sync or export your reviews before leaving.
        </p>
      )}
      {visible.length > 0 && <SummaryPanel rows={visible} />}
      <section className={"panel " + s.history} aria-label="Closed paper trades">
        <div className={s.row}>
          <h2>
            Closed trades
            <span>
              {visible.length} of {history.length}
            </span>
          </h2>
          <span role="status">{updated}</span>
          <span>Newest first · USDT · UTC</span>
        </div>
        {!visible.length && <p className="empty">No trades match. Try clearing your filters.</p>}
        {visible.length > 0 && (
          <div className={s.columns} aria-hidden="true">
            <span>Market</span>
            <span>Closed · UTC</span>
            <span>Planned R:R</span>
            <span>Realized R</span>
            <span>Fees paid</span>
            <span>Funding paid</span>
            <span>Net ROI</span>
            <span>Net P&amp;L</span>
            <span>Review</span>
          </div>
        )}
        {visible.map((t) => {
          const { note, tags } = reviewOf(t);
          const m = tradeMetrics(t);
          return (
            <button
              key={t.id}
              className={s.entry}
              aria-haspopup="dialog"
              onClick={() => {
                setUpdated("");
                setEditing(t);
              }}
            >
              <span className={s.market}>
                <Coin symbol={t.symbol} size={23} />
                <span>
                  <b>
                    {t.symbol}
                    <small>/USDT</small>
                  </b>
                  <small className={s.sub}>
                    {t.side} · {t.leverage}×
                  </small>
                </span>
              </span>
              <span className={s.closed}>
                <time>{timestamp.format(t.closed)}</time>
                <small className={s.sub}>
                  {reason(t)} · {duration(m.durationMs)}
                </small>
              </span>
              <span className={s.value}>
                <small>Planned R:R</small>
                {ratio(m.plannedRR)}
              </span>
              <span className={s.value}>
                <small>Realized R</small>
                {realized(m.realizedR)}
              </span>
              <span className={s.value}>
                <small>Fees paid</small>
                {cost(m.fees)}
              </span>
              <span className={s.value}>
                <small>Funding paid</small>
                {cost(t.fundingPaid)}
                {t.fundingIncomplete ? "*" : ""}
              </span>
              <span className={s.returns}>
                <b className={s.roi + " " + tone(t.profit)}>
                  <span className="sr-only">Net ROI </span>
                  {money(m.roiPct)}%
                </b>
                <b className={s.pnl + " " + tone(t.profit)}>
                  <span className="sr-only">Net P&amp;L </span>
                  {money(t.profit)}
                  <span className="sr-only"> USDT</span>
                </b>
              </span>
              <span className={s.review}>
                {note || tags.length ? (
                  <>
                    <span>Edit</span>
                    <span className="sr-only"> review</span>
                  </>
                ) : (
                  <span>
                    Add<span className="sr-only"> review</span>
                  </span>
                )}
                <ChevronRight size={15} />
              </span>
              {tags.length > 0 && (
                <span className={s.tags}>
                  {tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </section>
      <p className={s.note}>
        Net ROI divides net P&amp;L by total margin on the matching trades from your last 100 closes.
        Fees and recorded funding are already included. Negative funding means a credit. A dash means
        unavailable. An asterisk marks incomplete funding.
      </p>
      <details className={s.note}>
        <summary>How to read these metrics</summary>
        <p>
          Profit factor divides the sum of net wins by absolute net losses. It requires at least one
          loss. Planned risk and reward use the stop and target at entry, including trading fees. A 1 : 2
          plan targets twice the initial risk. Realized R divides net P&amp;L by that initial risk. Later
          edits never change the plan. Averages skip trades without the required levels.
        </p>
      </details>
      {editing && history.some((trade) => trade.id === editing.id) && (
        <ReviewDialog
          trade={editing}
          {...{ account, privateMode, store }}
          dismiss={(saved) => {
            setEditing(null);
            if (saved) setUpdated(editing.symbol + " review saved");
          }}
        />
      )}
    </div>
  );
}
export default memo(TradeJournal);
