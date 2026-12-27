"use client";
import Link from "./IntentLink";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronRight, ClipboardList, Download, X } from "lucide-react";
import { Coin } from "./Prices";
import { price, short } from "@/lib/format";
import type { Account, Closed } from "./engine";
import {
  annotate,
  dateRangeError,
  filteredTrades,
  journalCsv,
  journalSummary,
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
import chart from "./journalCurve.module.css";
import dates from "./journalDates.module.css";
import d from "./journalDialogs.module.css";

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

function Curve({ curve }: Pick<Summary, "curve">) {
  const gradient = useId().replaceAll(":", "");
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const values = [0, ...curve.map((t) => t.value)];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const n = curve.length;
  const x = (idx: number) => (idx / n) * 100;
  const y = (v: number) => (max === min ? 50 : 6 + (88 * (max - v)) / (max - min));
  const line = values.map((v, i) => (i ? "L" : "M") + x(i) + " " + y(v)).join(" ");
  const zero = y(0);
  const index = Math.min(hover ?? selected ?? n, n);
  const point = curve[index - 1];
  const label = point ? "Settlement " + index + " of " + n : "Start";
  const time = point ? timestamp.format(point.closed) + " UTC" : "Before the first close";
  const tick = (v: number) => (v !== 0 && Math.abs(v) < 0.005 ? money(v) : short(v));
  const output = money(values[index]) + " USDT";
  return (
    <div
      className={s.graph + " " + chart.graph}
      role="group"
      aria-label="Cumulative realized profit and loss, oldest first"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setSelected(null);
      }}
    >
      <div className={s.row}>
        <h3>Cumulative P&amp;L</h3>
        <strong className={chart.amount + " " + tone(values[index])}>{output}</strong>
      </div>
      <div className={s.plot}>
        <div className={s.axis + " " + chart.axis} aria-hidden="true">
          {max !== min && (
            <>
              <span>{tick(max)}</span>
              {zero > 20 && zero < 80 && (
                <span className={chart.baseline} style={{ top: zero + "%" }}>0</span>
              )}
              <span>{tick(min)}</span>
            </>
          )}
          {max === min && <span>0</span>}
        </div>
        <div className={s.trace}>
          <svg className={chart.line} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
                <stop offset={zero / 100} stopColor="currentColor" stopOpacity=".025" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".24" />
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
              d={"M0 " + zero + "H100"}
              stroke="var(--muted)"
              strokeWidth="1"
              strokeDasharray="4 5"
              vectorEffect="non-scaling-stroke"
            />
            <path d={line + " L100 " + zero + " H0 Z"} fill={"url(#" + gradient + ")"} />
            <path
              d={line}
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
          </svg>
          <span className={s.cursor + " " + chart.cursor} style={{ left: x(index) + "%" }} />
          <i
            className={s.dot + " " + chart.dot}
            style={{ left: x(index) + "%", top: y(values[index]) + "%" }}
          />
          <input
            type="range"
            min={0}
            max={n}
            value={index}
            aria-label="Inspect cumulative P&L by settlement"
            aria-valuetext={label + " · " + time + " · " + output}
            onPointerMove={(e) => {
              if (e.pointerType !== "mouse" || e.buttons) return;
              const { left, width } = e.currentTarget.getBoundingClientRect();
              setHover(Math.max(0, Math.min(n, Math.round(((e.clientX - left) / width) * n))));
            }}
            onPointerLeave={() => setHover(null)}
            onPointerDown={() => {
              if (hover !== null) setSelected(hover);
              setHover(null);
            }}
            onChange={(e) => {
              setHover(null);
              setSelected(e.target.valueAsNumber);
            }}
          />
        </div>
      </div>
      <div className={chart.steps}>
        <button
          type="button"
          aria-label="Previous settlement"
          aria-disabled={index === 0}
          onClick={() => setSelected(Math.max(0, index - 1))}
        >
          <ChevronRight size={16} aria-hidden />
        </button>
        <span aria-live={hover === null ? "polite" : "off"} aria-atomic="true">
          <b>{label}</b>
          <span>{time}</span>
          <span className="sr-only">{output}</span>
        </span>
        <button
          type="button"
          aria-label="Next settlement"
          aria-disabled={index === n}
          onClick={() => setSelected(Math.min(n, index + 1))}
        >
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
    </div>
  );
}

function SummaryPanel({ rows }: { rows: Closed[] }) {
  const data = useMemo(() => performanceOf(rows), [rows]);
  const { wins, losses, flat, net, winRate, drawdown } = data;
  const share = (count: number) => ((count / rows.length) * 100).toFixed(1) + "%";
  return (
    <section className={"panel " + s.summary} aria-label="Paper trade performance">
      <div className={s.metrics + " " + chart.metrics}>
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
          <span title="Average planned risk to reward">Avg. planned R:R</span>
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
        <Curve curve={data.curve} />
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
            <b className={chart.tally}>
              <small>{share(wins)}</small>
              {wins}
            </b>
          </div>
          <div className={s.row}>
            <span>
              <i className={s.neutral} />
              Break-even
            </span>
            <b className={chart.tally}>
              <small>{share(flat)}</small>
              {flat}
            </b>
          </div>
          <div className={s.row}>
            <span>
              <i className="negative" />
              Losses
            </span>
            <b className={chart.tally}>
              <small>{share(losses)}</small>
              {losses}
            </b>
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

function useJournalDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    const parent = opener?.closest("dialog, section");
    const adjacent = [opener?.nextElementSibling, opener?.previousElementSibling];
    dialog.showModal();
    return () => {
      dialog.close();
      // A saved review can disappear from the filtered list or an open finding.
      const target = opener?.isConnected
        ? opener
        : adjacent.find((item) => item instanceof HTMLButtonElement && item.isConnected) ??
          parent?.querySelector("h2[tabindex], button");
      if (target instanceof HTMLElement) target.focus();
    };
  }, []);
  return ref;
}

type SummaryProps = { account: Account; review: (trade: Closed) => void };
function SummaryButton({ account, review }: SummaryProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="primary"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ClipboardList size={15} aria-hidden /> Summary
      </button>
      {open && <SummaryDialog account={account} dismiss={() => setOpen(false)} review={review} />}
    </>
  );
}

function SummaryDialog({
  account,
  review,
  dismiss,
}: SummaryProps & { dismiss: () => void }) {
  const ref = useJournalDialog();
  const titleId = useId();
  const { history, positions, pending } = account;
  const { performance: p, avgWin, avgLoss, findings } = useMemo(
    () => journalSummary(history),
    [history],
  );
  const count = history.length;
  const remaining = filteredTrades(history, { review: "Needs review" });
  const next = remaining[0];
  return (
    <dialog
      ref={ref}
      className={"popup " + s.dialog + " " + d.modal}
      aria-labelledby={titleId}
      onCancel={dismiss}
    >
      <div className={s.report}>
        <header className={s.row}>
          <h2 id={titleId}>Trade summary</h2>
          <button type="button" className="icon-button" aria-label="Close summary" onClick={dismiss}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <p className={s.note}>
          All {count} saved {count === 1 ? "trade" : "trades"} · Up to 100 closes · Filters ignored
          {(positions.length > 0 || pending.length > 0) && (
            <span>Excluded from results · {positions.length} open · {pending.length} pending</span>
          )}
        </p>
        {count === 0 ? (
          <p className={s.guidance}>
            No closed trades yet. After your first paper trade closes, return here to compare
            its outcome with your entry plan and fees.
          </p>
        ) : (
          <>
            <dl className={s.score}>
              <div>
                <dt>Net P&amp;L</dt>
                <dd className={tone(p.net)}>{money(p.net)}</dd>
              </div>
              <div>
                <dt>Win rate</dt>
                <dd>{((p.wins * 100) / count).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>Avg. win</dt>
                <dd>{avgWin === null ? "—" : money(avgWin)}</dd>
              </div>
              <div>
                <dt>Avg. loss</dt>
                <dd>{avgLoss === null ? "—" : money(-avgLoss)}</dd>
              </div>
            </dl>
            <div className={s.row}>
              <span>
                {p.wins} {p.wins === 1 ? "win" : "wins"} · {p.losses} {p.losses === 1 ? "loss" : "losses"} · {p.flat} flat
              </span>
              <span>USDT · Net of fees and recorded funding</span>
            </div>
            <div className={d.progress}>
              <span role="status">{count - remaining.length} of {count} reviewed</span>
              {next && (
                <button type="button" className="link" aria-haspopup="dialog" onClick={() => review(next)}>
                  Review next · {next.symbol} <ChevronRight size={14} aria-hidden />
                </button>
              )}
            </div>
            <h3>What to review</h3>
            {count < 10 && (
              <p className={s.note}>
                Small sample. Use these findings to review individual trades.
              </p>
            )}
            {findings.length === 0 && (
              <p className={s.guidance}>
                No specific issues stood out in the available records. Compare your planned and
                actual exits, and tag each setup so you can compare similar trades later.
              </p>
            )}
            {findings.map((finding) => {
              const subtotal = performanceOf(finding.trades).net;
              return (
                <article className={s.finding} key={finding.key}>
                  <div className={s.row}>
                    <h4>{finding.title}</h4>
                    <b className={tone(subtotal)}>{money(subtotal)} USDT</b>
                  </div>
                  <p>{finding.evidence}</p>
                  <p>
                    <strong>Suggestion</strong> {finding.suggestion}
                  </p>
                  <details>
                    <summary>
                      View {finding.trades.length} {finding.trades.length === 1 ? "trade" : "trades"}
                      <span className="sr-only"> for {finding.title}</span>
                    </summary>
                    {finding.trades.map((t) => (
                      <button type="button" key={t.id} aria-haspopup="dialog" onClick={() => review(t)}>
                        <span>
                          <span className="sr-only">{remaining.includes(t) ? "Add" : "Edit"} review for </span>
                          {t.symbol} · {t.side} · {t.leverage}×
                        </span>
                        <time>{timestamp.format(t.closed)} UTC</time>
                        <b className={tone(t.profit)}>{money(t.profit)}<span className="sr-only"> USDT</span></b>
                        <ChevronRight size={14} aria-hidden />
                      </button>
                    ))}
                  </details>
                </article>
              );
            })}
            <p className={s.note}>
              {findings.length > 1 && "A trade may appear in multiple findings. Totals overlap. "}
              {findings.some((f) => f.key === "group") &&
                "Group comparisons include markets, sides and tags with at least three trades and two losses, excluding groups covering the entire journal. "}
              Entry plans recorded for {history.filter((t) => t.entryPlan).length} of {count}.
              {" "}Fees recorded for {p.feeCount} of {count}.
              {p.incomplete > 0 && " Some funding records are incomplete."}
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}

function ReviewDialog({
  trade,
  account,
  store,
  privateMode,
  dismiss,
}: { trade: Closed; dismiss: (saved: boolean) => void } & Props) {
  const ref = useJournalDialog();
  const id = useId();
  const original = reviewOf(trade);
  const [note, setNote] = useState(original.note);
  const [text, setText] = useState(original.tags.join(", "));
  const [conflict, setConflict] = useState(false);
  const tags = parseTags(text);
  const tagError =
    tags.length > tagLimit
      ? "You have " + tags.length + " tags. Keep up to " + tagLimit + "."
      : tags.some((t) => t.length > tagLength)
        ? "Shorten each tag to " + tagLength + " characters or fewer."
        : "";
  const changed = note.trim() !== original.note || tags.join(",") !== original.tags.join(",");
  function cancel() {
    if (!changed || window.confirm("Discard unsaved changes to this review?")) dismiss(false);
  }
  const metrics = tradeMetrics(trade);
  const exit = reason(trade);
  const exitQuestion = {
    Liquidation: "How did liquidation compare with your planned exit? What changed after entry?",
    "Stop loss": "Compare the initial stop, final stop and exit price. What explains any difference?",
    "Take profit": "Did you exit at the original target? What would you repeat or change?",
    "Time limit": "This older trade closed on a timer. How did its exit compare with your plan?",
    Manual: "What prompted the manual exit? Did it match the plan you had at entry?",
  }[exit];
  const question =
    trade.entryPlan && trade.entryPlan.stopLoss == null
      ? "No stop was set at entry. What would have told you the setup was no longer valid?"
      : exitQuestion;
  const overview = [
    ["Entry · USDT", price(trade.entry)],
    ["Exit · USDT", price(trade.exit)],
    ["Closed · UTC", timestamp.format(trade.closed)],
    ["Planned risk / reward", ratio(metrics.plannedRR)],
    ["Realized R", realized(metrics.realizedR)],
    ["Net ROI on margin", money(metrics.roiPct) + "%"],
  ];
  const details = [
    ["Opened · UTC", timestamp.format(trade.opened)],
    ["Time held", duration(metrics.durationMs)],
    ["Entry type", trade.entryLiquidity ?? "—"],
    ["Initial stop", trade.entryPlan?.stopLoss ? price(trade.entryPlan.stopLoss) : "—"],
    ["Final stop", trade.stopLoss ? price(trade.stopLoss) : "—"],
    ["Initial risk · USDT", cost(metrics.risk)],
    ["Initial target", trade.entryPlan?.takeProfit ? price(trade.entryPlan.takeProfit) : "—"],
    ["Final target", trade.takeProfit ? price(trade.takeProfit) : "—"],
    ["Planned reward · USDT", cost(metrics.reward)],
    ["Margin · USDT", money(trade.margin, false)],
    ["Entry size · USDT", money(trade.margin * trade.leverage, false)],
    ["Funding paid · USDT", cost(trade.fundingPaid) + (trade.fundingIncomplete ? " · partial" : "")],
    ["Entry fee · USDT", cost(trade.entryFee)],
    ["Exit fee · USDT", cost(trade.exitFee)],
    ["Fees paid · USDT", cost(metrics.fees)],
  ];
  function metricsList(items: string[][]) {
    return (
      <dl className={s.details}>
        {items.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <dialog
      ref={ref}
      className={"popup " + s.dialog + " " + d.modal}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <form
        className={"popup-content " + s.form}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (tagError || !changed) return;
          const next = annotate(account, trade, { note, tags });
          if (next && store(next)) dismiss(true);
          else setConflict(true);
        }}
      >
        <div className={s.row}>
          <h2 id={id}>
            <Coin symbol={trade.symbol} size={24} />
            <span className="sr-only">Trade review for </span>
            {trade.symbol}/USDT
          </h2>
          <button type="button" className="icon-button" aria-label="Close review" onClick={cancel}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className={s.row}>
          <span>
            {trade.side} · {trade.leverage}× · {exit}
          </span>
          <strong className={tone(trade.profit)}>Net P&amp;L {money(trade.profit)} USDT</strong>
        </div>
        {metricsList(overview)}
        <details className={d.more}>
          <summary>Plan, trade details and costs</summary>
          {metricsList(details)}
        </details>
        <label htmlFor={id + "-note"}>Trade note</label>
        <p className={d.prompt} id={id + "-prompt"}>{question}</p>
        <textarea
          id={id + "-note"}
          aria-describedby={id + "-prompt " + id + "-count"}
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={noteLimit}
          placeholder="Record your setup, decision and takeaway."
        />
        <div className={s.row}>
          <span>{privateMode ? "No offline backup" : "Syncs with your demo account"}</span>
          <span id={id + "-count"}>
            {note.length}/{noteLimit}<span className="sr-only"> characters</span>
          </span>
        </div>
        <label>
          Tags
          <input
            placeholder="Breakout, retest, plan followed"
            value={text}
            maxLength={240}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={!!tagError}
            aria-describedby={id + "-tags"}
          />
        </label>
        <small id={id + "-tags"} className={tagError ? "negative" : ""} aria-live="polite">
          {tagError || "Up to " + tagLimit + " comma-separated tags, " + tagLength + " characters each."}
        </small>
        {conflict && (
          <p role="alert" className="negative">
            Couldn’t save the review. Copy your note and tags, then reopen the trade to check for changes.
          </p>
        )}
        {changed && !note.trim() && !tags.length && (
          <p role="status" className={s.note}>Saving empty fields removes this review.</p>
        )}
        <div className={s.buttons}>
          <button className="control" type="button" onClick={cancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!!tagError || !changed}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            title="Save review (Ctrl or ⌘ + Enter)"
          >
            Save review
          </button>
        </div>
      </form>
    </dialog>
  );
}

const dayMs = 86_400_000;
function recentDates(days: number, now: number) {
  // Include today and the preceding N - 1 UTC calendar days.
  const day = (offset: number) => new Date(now - offset * dayMs).toISOString().slice(0, 10);
  return { from: days ? day(days - 1) : "", to: days ? day(0) : "" };
}

function TradeJournal({ account, store, privateMode }: Props) {
  const [filters, setFilters] = useState(noFilters);
  const [editing, setEditing] = useState<Closed | null>(null);
  const [updated, setUpdated] = useState("");
  const errorId = useId();
  const dateFields = useRef<HTMLDivElement>(null);
  const [preset, setPreset] = useState<number | null>(0);
  const [incomplete, setIncomplete] = useState(false);
  useEffect(() => {
    if (!preset) return;
    const days = preset;
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      const range = recentDates(days, now);
      setFilters((current) => current.to === range.to ? current : { ...current, ...range });
      timer = window.setTimeout(refresh, dayMs - (now % dayMs));
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [preset]);
  const rangeError = incomplete
    ? "Complete the date or clear it."
    : dateRangeError(filters.from, filters.to);
  const history = account.history;
  const visible = useMemo(
    () => (rangeError ? [] : filteredTrades(history, filters)),
    [history, filters, rangeError],
  );
  const markets = [...new Set(history.map((t) => t.symbol))].sort();
  const tags = [...new Set(history.flatMap((t) => reviewOf(t).tags))].sort();
  function review(trade: Closed) {
    setUpdated("");
    setEditing(trade);
  }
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
        <div className={s.reportActions}>
          <SummaryButton {...{ account, review }} />
          <Link className="control" href="/paper-trading">
            Go to paper trading <ArrowRight size={15} />
          </Link>
        </div>
      </section>
    );
  function selectRange(next: Filters, days = 0) {
    // Partial dates still have an empty value, so React alone cannot clear their segments.
    dateFields.current?.querySelectorAll<HTMLInputElement>("input:invalid").forEach((input) => {
      input.value = "";
    });
    setFilters(next);
    setIncomplete(false);
    setPreset(days);
    setUpdated("");
  }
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
        </div>
        <div className={s.reportActions}>
          <SummaryButton {...{ account, review }} />
          <button
            className="control"
            onClick={() => download(visible)}
            disabled={!visible.length}
            title="Export matching trades, reviews and tags"
          >
            <Download size={15} /> Export CSV
          </button>
        </div>
        <div
          ref={dateFields}
          className={dates.range}
          role="group"
          aria-label="Closed dates in UTC, both days included"
          onInput={(e) => setIncomplete(!!e.currentTarget.querySelector("input:invalid"))}
          onBlur={(e) => setIncomplete(!!e.currentTarget.querySelector("input:invalid"))}
        >
          <span>Closed · UTC</span>
          {(["from", "to"] as const).map((field) => (
            <label key={field}>
              {field === "from" ? "From" : "To"}
              <input
                className="control"
                type="date"
                value={filters[field]}
                aria-invalid={!!rangeError}
                aria-describedby={rangeError ? errorId : undefined}
                onChange={(e) => {
                  setFilters({ ...filters, [field]: e.target.value });
                  setPreset(null);
                  setUpdated("");
                }}
              />
            </label>
          ))}
          <div className={"intervals " + dates.presets}>
            {[0, 1, 7, 30].map((days) => (
              <button
                type="button"
                key={days}
                aria-pressed={days ? preset === days : !incomplete && !filters.from && !filters.to}
                aria-label={days > 1 ? "Last " + days + " days including today" : undefined}
                onClick={() => selectRange({ ...filters, ...recentDates(days, Date.now()) }, days)}
              >
                {days === 0 ? "All dates" : days === 1 ? "Today" : days + " days"}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={"link " + dates.clear}
            disabled={!incomplete && !Object.values(filters).some(Boolean)}
            onClick={() => selectRange(noFilters)}
          >
            Clear filters
          </button>
          {rangeError && (
            <p className={"negative " + dates.error} role="alert" id={errorId}>
              {rangeError}
            </p>
          )}
        </div>
      </div>
      {privateMode && (
        <p className="offline-note">
          Browser storage unavailable. Wait for cloud sync or export your reviews before leaving.
        </p>
      )}
      {visible.length > 0 && <SummaryPanel rows={visible} />}
      <section className={"panel " + s.history} aria-label="Closed paper trades">
        <div className={s.row}>
          <h2 tabIndex={-1}>
            Closed trades
            <span aria-live="polite" aria-atomic="true">
              {visible.length} of {history.length}
              <span className="sr-only"> closed trades</span>
            </span>
          </h2>
          <span role="status">{updated}</span>
          <span>Newest first · USDT · UTC</span>
        </div>
        {!visible.length && (
          <p className="empty">
            {rangeError
              ? "Check the closed dates to see matching trades."
              : "No trades match. Try clearing your filters."}
          </p>
        )}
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
              onClick={() => review(t)}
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
