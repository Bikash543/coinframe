import type { Account, Closed } from "./engine";

export type Review = { note: string; tags: string[] };
type JournalEntry = Closed & { review?: unknown };
export const noteLimit = 1200;
export const tagLimit = 5;
export const tagLength = 24;

export function parseTags(value: string) {
  return [
    ...new Set(
      value
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function reviewOf(trade: JournalEntry): Review {
  const saved = trade.review;
  const note =
    saved && typeof saved === "object" && "note" in saved && typeof saved.note === "string"
      ? saved.note.slice(0, noteLimit)
      : "";
  const tags =
    saved && typeof saved === "object" && "tags" in saved && Array.isArray(saved.tags)
      ? saved.tags
          .filter((t): t is string => typeof t === "string" && t.length <= tagLength)
          .slice(0, tagLimit)
      : [];
  return { note, tags };
}

// A review lives on its own paper fill. It shares the account's storage, reset and retention policy.
export function annotate(account: Account, original: Closed, draft: Review): Account | null {
  const current = account.history.find((t) => t.id === original.id);
  if (!current || JSON.stringify(reviewOf(current)) !== JSON.stringify(reviewOf(original))) return null;
  const review = { note: draft.note.trim(), tags: parseTags(draft.tags.join(",")) };
  if (
    review.note.length > noteLimit ||
    review.tags.length > tagLimit ||
    review.tags.some((t) => t.length > tagLength)
  )
    return null;
  const entry: JournalEntry = { ...current };
  if (review.note || review.tags.length) entry.review = review;
  else delete entry.review;
  return { ...account, history: account.history.map((t) => (t === current ? entry : t)) };
}

export const noFilters = {
  market: "",
  side: "",
  outcome: "",
  tag: "",
  exit: "",
  review: "",
  from: "",
  to: "",
};
export type Filters = typeof noFilters;
export const reason = (t: Closed) => t.reason ?? (t.liquidated ? "Liquidation" : "Manual");

function utcMidnight(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000")) return NaN;
  const time = Date.parse(date + "T00:00:00Z");
  // Date.parse can silently advance an impossible date into the next month.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : NaN;
}

function closeWindow(from = "", to = "") {
  const start = from ? utcMidnight(from) : -Infinity;
  const end = to ? utcMidnight(to) : Infinity;
  const error =
    Number.isNaN(start) || Number.isNaN(end)
      ? "Enter a valid UTC date."
      : start > end
        ? "The end date must be on or after the start date."
        : null;
  // Both selected days are inclusive. UTC days are independent of the browser's time zone.
  return { start, until: end + 86_400_000, error };
}

export function dateRangeError(from: string, to: string) {
  return closeWindow(from, to).error;
}

export function filteredTrades(history: Closed[], filters: Partial<Filters>) {
  const { start, until, error } = closeWindow(filters.from, filters.to);
  if (error) return [];
  return history
    .filter((t) => {
      if (!validTime(t.closed) || t.closed < start || t.closed >= until) return false;
      const review = reviewOf(t);
      const status = review.note.trim() || review.tags.length ? "Reviewed" : "Needs review";
      const outcome = t.profit > 0 ? "Win" : t.profit < 0 ? "Loss" : "Flat";
      return (
        (!filters.market || filters.market === t.symbol) &&
        (!filters.side || filters.side === t.side) &&
        (!filters.outcome || filters.outcome === outcome) &&
        (!filters.exit || reason(t) === filters.exit) &&
        (!filters.review || filters.review === status) &&
        (!filters.tag || review.tags.includes(filters.tag))
      );
    })
    .sort((a, b) => b.closed - a.closed);
}

function validTime(time: number) {
  return Number.isSafeInteger(time) && Math.abs(time) <= 8_640_000_000_000_000;
}

function positiveAmount(value?: number) {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function ratio(amount: number, base: number) {
  const value = amount / base;
  return base > 0 && Number.isFinite(value) ? value : null;
}

// profit is already net at settlement. Dividing by posted margin includes leverage
// once. Never reconstruct entry risk from an exit that may have been moved later.
export function tradeMetrics(t: Closed) {
  const fees =
    t.entryFee != null && t.entryFee >= 0 && t.exitFee != null && t.exitFee >= 0
      ? t.entryFee + t.exitFee
      : null;
  const risk = positiveAmount(t.entryPlan?.risk);
  const reward = positiveAmount(t.entryPlan?.reward);
  return {
    fees: Number.isFinite(fees) ? fees : null,
    risk,
    reward,
    roiPct: (t.profit / t.margin) * 100,
    plannedRR: risk && reward ? ratio(reward, risk) : null,
    realizedR: risk ? ratio(t.profit, risk) : null,
    durationMs:
      validTime(t.closed) && validTime(t.opened) && t.closed >= t.opened ? t.closed - t.opened : null,
  };
}

// Compensated addition retains small fills and funding credits between offsetting
// large trades. Count only recorded amounts, including explicit zeroes.
class Total {
  private sum = 0;
  private correction = 0;
  private largest = 0;
  count = 0;

  add(value?: number | null) {
    if (value == null || !Number.isFinite(value)) return;
    const next = this.sum + value;
    this.correction +=
      Math.abs(this.sum) >= Math.abs(value) ? this.sum - next + value : value - next + this.sum;
    this.sum = next;
    this.largest = Math.max(this.largest, Math.abs(value));
    this.count++;
  }

  get value() {
    const result = this.sum + this.correction;
    // Decimal cancellation can otherwise turn a flat settlement into a tiny loss.
    return Math.abs(result) < Math.min(1e-10, Number.EPSILON * this.largest) ? 0 : result;
  }

  get average() {
    return this.count ? this.value / this.count : null;
  }
}

export function performanceOf(rows: Closed[]) {
  const margin = new Total(),
    fees = new Total(),
    funding = new Total();
  const realized = new Total(),
    planned = new Total();
  const gains = new Total(),
    lost = new Total(),
    pnl = new Total();
  let incomplete = 0,
    drawdown = 0;
  let sincePeak = new Total();
  const curve: { closed: number; value: number }[] = [];
  // All closes from one quote settle together. Their array order must not create a fictitious dip.
  const sorted = [...rows].sort((a, b) => a.closed - b.closed);
  for (const [i, t] of sorted.entries()) {
    if (t.profit > 0) gains.add(t.profit);
    else if (t.profit < 0) lost.add(-t.profit);
    pnl.add(t.profit);
    sincePeak.add(t.profit);
    margin.add(positiveAmount(t.margin));
    const metrics = tradeMetrics(t);
    fees.add(metrics.fees);
    funding.add(t.fundingPaid);
    if (t.fundingIncomplete) incomplete++;
    realized.add(metrics.realizedR);
    planned.add(metrics.plannedRR);
    if (sorted[i + 1]?.closed === t.closed) continue;
    // Measure declines directly so a small drawdown survives even after a large peak.
    if (sincePeak.value >= 0) sincePeak = new Total();
    else drawdown = Math.max(drawdown, -sincePeak.value);
    curve.push({ closed: t.closed, value: pnl.value });
  }
  return {
    wins: gains.count,
    losses: lost.count,
    flat: rows.length - gains.count - lost.count,
    net: pnl.value,
    roiPct: margin.count === rows.length && margin.value ? (pnl.value / margin.value) * 100 : null,
    fees: fees.count ? fees.value : null,
    feeCount: fees.count,
    funding: funding.count ? funding.value : null,
    fundingCount: funding.count,
    incomplete,
    avgRealizedR: realized.average,
    avgPlannedRR: planned.average,
    rCount: realized.count,
    rrCount: planned.count,
    profitFactor: ratio(gains.value, lost.value),
    winRate: rows.length ? gains.count / rows.length : null,
    drawdown,
    curve,
  };
}

function cell(value: string | number) {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : '""';
  // Preserve numeric cells. Treat formula-like user content as text in spreadsheet apps.
  const plain = value.replace(/[\u0000-\u001f\u007f]+/g, " ");
  const text = /^[\s\u200B-\u200F]*[=+@\-＝＋＠－]/u.test(plain) ? "'" + plain : plain;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function journalCsv(rows: Closed[]) {
  const header = [
    "Trade ID",
    "Symbol",
    "Side",
    "Opened (UTC)",
    "Closed (UTC)",
    "Entry (USDT)",
    "Exit (USDT)",
    "Margin (USDT)",
    "Leverage",
    "Stop loss",
    "Take profit",
    "Exit reason",
    "Net P&L (USDT)",
    "Net ROI on margin (%)",
    "Tags",
    "Note",
    "Entry notional (USDT)",
    "Duration (seconds)",
    "Entry liquidity",
    "Entry fee (%)",
    "Exit fee (%)",
    "Entry fee (USDT)",
    "Exit fee (USDT)",
    "Fees paid (USDT)",
    "Recorded funding paid (USDT / negative = credit)",
    "Funding coverage",
    "Initial stop loss",
    "Initial take profit",
    "Initial risk (USDT)",
    "Planned reward (USDT)",
    "Planned reward / risk",
    "Realized R",
  ];
  const trades = rows.map((t) => {
    const { note, tags } = reviewOf(t);
    const m = tradeMetrics(t);
    return [
      t.id,
      t.symbol,
      t.side,
      validTime(t.opened) ? new Date(t.opened).toISOString() : "",
      validTime(t.closed) ? new Date(t.closed).toISOString() : "",
      t.entry,
      t.exit,
      t.margin,
      t.leverage,
      t.stopLoss ?? "",
      t.takeProfit ?? "",
      reason(t),
      t.profit,
      m.roiPct,
      tags.join(", "),
      note,
      t.margin * t.leverage,
      m.durationMs == null ? "" : m.durationMs / 1000,
      t.entryLiquidity ?? "",
      t.feePct ?? "",
      t.exitFeePct ?? "",
      t.entryFee ?? "",
      t.exitFee ?? "",
      m.fees ?? "",
      t.fundingPaid ?? "",
      t.fundingIncomplete ? "Incomplete" : Number.isFinite(t.fundingPaid) ? "Recorded" : "",
      t.entryPlan?.stopLoss ?? "",
      t.entryPlan?.takeProfit ?? "",
      m.risk ?? "",
      m.reward ?? "",
      m.plannedRR ?? "",
      m.realizedR ?? "",
    ];
  });
  return [header, ...trades].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// Review every retained closure, including rows filtered out of the journal table.
// Each flag retains its supporting trades so the user can inspect the evidence.
export function journalSummary(rows: Closed[]) {
  const performance = performanceOf(rows);
  const losses = rows.filter((t) => t.profit < 0);
  const wins = rows.filter((t) => t.profit > 0);
  const sum = (trades: Closed[]) => {
    const total = new Total();
    for (const trade of trades) total.add(trade.profit);
    return total.value;
  };
  const avgLoss = losses.length ? -sum(losses) / losses.length : null;
  const avgWin = wins.length ? sum(wins) / wins.length : null;
  const plans = rows.filter((t) => t.entryPlan != null);
  const riskKnown = plans.filter((t) => tradeMetrics(t).realizedR !== null);
  const findings: {
    key: string;
    title: string;
    evidence: string;
    suggestion: string;
    trades: Closed[];
  }[] = [];

  const liquidations = rows.filter((t) => t.liquidated || reason(t) === "Liquidation");
  if (liquidations.length)
    findings.push({
      key: "liquidation",
      title: "Liquidations",
      evidence: liquidations.length + " of " + rows.length + " closed by liquidation.",
      suggestion:
        "Compare the liquidation price with the original stop. Replay the same entry at lower leverage in the simulator and compare the drawdown.",
      trades: liquidations,
    });

  // Legacy trades have no entryPlan. An empty recorded plan means no initial stop.
  const unprotected = plans.filter((t) => t.entryPlan?.stopLoss == null);
  if (unprotected.length)
    findings.push({
      key: "missing-stop",
      title: "No stop at entry",
      evidence:
        unprotected.length + " of " + plans.length + " recorded entry plans omitted a stop.",
      suggestion:
        "Write down where the setup would fail before entering. Compare that level with the stop you set in the simulator.",
      trades: unprotected,
    });

  const overRisk = riskKnown.filter((t) => (tradeMetrics(t).realizedR ?? 0) < -1.1 - 1e-9);
  if (overRisk.length)
    findings.push({
      key: "over-risk",
      title: "Losses beyond the plan",
      evidence:
        overRisk.length + " of " + riskKnown.length + " trades with recorded risk lost more than planned by over 10%.",
      suggestion:
        "Compare initial and final stops with the exit price. Check for price gaps and funding charges too.",
      trades: overRisk,
    });

  // Settled profit includes funding and fees. Add back only known fees to
  // isolate their effect. A liquidation may have capped losses at the margin.
  const comparable = rows.filter((t) => !liquidations.includes(t) && tradeMetrics(t).fees !== null);
  const feeFlips = comparable.filter((t) => {
    const fees = tradeMetrics(t).fees ?? 0;
    return t.profit <= 0 && t.profit + fees > 4 * Number.EPSILON * fees;
  });
  if (feeFlips.length)
    findings.push({
      key: "fees",
      title: "Fees erased gains",
      evidence:
        feeFlips.length + " of " + comparable.length + " non-liquidated trades with recorded fees went from positive to flat or negative after fees.",
      suggestion:
        "Compare the exit with the break-even price including both fees and recorded funding. Did the original target cover those costs?",
      trades: feeFlips,
    });

  if (
    avgWin !== null && avgLoss !== null &&
    wins.length >= 2 && losses.length >= 2 &&
    avgLoss > avgWin * (1 + 4 * Number.EPSILON)
  )
    findings.push({
      key: "payoff",
      title: "Losses outweighed wins on average",
      evidence:
        "The average loss was " + (avgLoss / avgWin).toFixed(2) + "× the average win across " + losses.length + " losses and " + wins.length + " wins.",
      suggestion:
        "Compare position sizes and realized R on your largest losses with those on your winners. Check whether size or exit timing explains the gap.",
      trades: losses,
    });

  // A tagged trade can belong to more than one group. Compare groups, never add them.
  const groups = new Map<string, Closed[]>();
  for (const t of rows) {
    const names = [t.symbol + "/USDT", t.side + " trades", ...reviewOf(t).tags.map((tag) => "#" + tag)];
    for (const label of new Set(names)) {
      const group = groups.get(label) ?? [];
      group.push(t);
      groups.set(label, group);
    }
  }
  const weakest = [...groups]
    .filter(([, group]) => group.length >= 3 && group.length < rows.length)
    .map(([label, trades]) => ({
      label,
      trades,
      net: sum(trades),
      lost: trades.filter((t) => t.profit < 0).length,
    }))
    .filter(({ net, lost }) => net < 0 && lost >= 2)
    .sort((a, b) => a.net - b.net)[0];
  if (weakest)
    findings.push({
      key: "group",
      title: "Review " + weakest.label,
      evidence:
        weakest.lost + " losses across " + weakest.trades.length + " trades. This group had the largest net loss among the groups reviewed.",
      suggestion:
        "Compare these entries with the rest of your journal. Check whether one large position explains most of the loss.",
      trades: weakest.trades,
    });

  // A first loss can be worth annotating even when there is no repeatable pattern.
  if (!findings.length && losses.length) {
    const unreviewed = losses.filter((t) => {
      const { note, tags } = reviewOf(t);
      return !note.trim() && !tags.length;
    });
    if (unreviewed.length)
      findings.push({
        key: "unreviewed",
        title: "Losses awaiting review",
        evidence:
          unreviewed.length + " of " + losses.length + " losing trades have no notes or tags.",
        suggestion:
          "Open a trade below and record why you entered, what changed and whether you followed your plan.",
        trades: unreviewed,
      });
  }
  return { performance, avgWin, avgLoss, findings };
}
