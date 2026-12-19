"use client";
import Link from "next/link";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, BookOpenText, ChevronRight, Download, NotebookPen, X } from "lucide-react";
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
            setCursor(Math.max(0, Math.min(n, Math.round(((event.clientX - box.left) / box.width) * n))));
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
          <span>Realized P&amp;L · USDT</span>
          <b className={tone(net)}>{money(net)}</b>
        </div>
        <div>
          <span>Win rate</span>
          <b>{winRate === null ? "—" : (winRate * 100).toFixed(1) + "%"}</b>
        </div>
        <div>
          <span>Avg. P&amp;L · USDT</span>
          <b className={tone(net)}>{money(net / rows.length)}</b>
        </div>
        <div>
          <span>Max drawdown · USDT</span>
          <b>{money(drawdown, false)}</b>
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
  const details = [
    ["Opened · UTC", timestamp.format(trade.opened)],
    ["Closed · UTC", timestamp.format(trade.closed)],
    ["Entry · USDT", price(trade.entry)],
    ["Exit · USDT", price(trade.exit)],
    ["Take profit", trade.takeProfit ? price(trade.takeProfit) : "—"],
    ["Stop loss", trade.stopLoss ? price(trade.stopLoss) : "—"],
    ["Margin · USDT", money(trade.margin, false)],
    ["Return on margin", ((trade.profit / trade.margin) * 100).toFixed(2) + "%"],
  ];
  return (
    <dialog ref={ref} className="popup" aria-label="Trade review" onCancel={() => dismiss(false)}>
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
          <strong className={tone(trade.profit)}>{money(trade.profit)} USDT</strong>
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
        <BookOpenText size={35} strokeWidth={1.6} />
        <h2>Start your trade journal</h2>
        <p>
          {account.positions.length
            ? "You have open positions. Close a paper trade to review it here."
            : "Open and close a paper trade to see your results, tag your setup and record what you learned."}
        </p>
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
      <div className={s.row}>
        <div className={s.filters}>
          {filter("market", "All markets", markets)}
          {filter("side", "Both sides", ["Long", "Short"])}
          {filter("outcome", "All outcomes", ["Win", "Loss", "Flat"])}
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
            Closed trades{" "}
            <span>
              {visible.length} of {history.length}
            </span>
          </h2>
          <span role="status">{updated}</span>
          <span>Newest first · UTC</span>
        </div>
        {!visible.length && <p className="empty">No trades match. Try clearing your filters.</p>}
        {visible.length > 0 && (
          <div className={s.columns} aria-hidden="true">
            <span>Market</span>
            <span>Closed</span>
            <span>Side</span>
            <span>Exit reason</span>
            <span>P&amp;L · USDT</span>
            <span>Review</span>
          </div>
        )}
        {visible.map((t) => {
          const { note, tags } = reviewOf(t);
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
                <b>
                  {t.symbol}
                  <small>/USDT</small>
                </b>
              </span>
              <time>{timestamp.format(t.closed)}</time>
              <span className={s.side}>
                {t.side} · {t.leverage}×
              </span>
              <span className={s.reason}>{reason(t)}</span>
              <b className={s.pnl + " " + tone(t.profit)}>
                {money(t.profit)}
                <span className="sr-only"> USDT</span>
              </b>
              <span className={s.review}>
                {note || tags.length ? (
                  <>
                    <NotebookPen size={15} />
                    <span className="sr-only">Edit review</span>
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
        Results use matching trades from your last 100 closed paper trades. Drawdown measures the largest
        drop from a cumulative P&amp;L peak. Fees, funding and slippage are excluded. CSV includes your
        notes and tags.
      </p>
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
