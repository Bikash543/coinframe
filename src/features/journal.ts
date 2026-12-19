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

export const noFilters = { market: "", side: "", outcome: "", tag: "" };
export type Filters = typeof noFilters;
export const reason = (t: Closed) => t.reason ?? (t.liquidated ? "Liquidation" : "Manual");
export function filteredTrades(history: Closed[], filters: Filters) {
  return history.filter((t) => {
    const outcome = t.profit > 0 ? "Win" : t.profit < 0 ? "Loss" : "Flat";
    return (
      (!filters.market || filters.market === t.symbol) &&
      (!filters.side || filters.side === t.side) &&
      (!filters.outcome || filters.outcome === outcome) &&
      (!filters.tag || reviewOf(t).tags.includes(filters.tag))
    );
  });
}

export function performanceOf(rows: Closed[]) {
  let wins = 0,
    losses = 0,
    net = 0,
    peak = 0,
    drawdown = 0;
  const curve: { closed: number; value: number }[] = [];
  // All closes from one quote settle together. Their array order must not create a fictitious dip.
  const sorted = [...rows].sort((a, b) => a.closed - b.closed);
  for (const [i, t] of sorted.entries()) {
    if (t.profit > 0) wins++;
    if (t.profit < 0) losses++;
    net += t.profit;
    if (sorted[i + 1]?.closed === t.closed) continue;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
    curve.push({ closed: t.closed, value: net });
  }
  return {
    wins,
    losses,
    flat: rows.length - wins - losses,
    net,
    winRate: rows.length ? wins / rows.length : null,
    drawdown,
    curve,
  };
}

function cell(value: string | number) {
  if (typeof value === "number") return String(value);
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
    "Profit (USDT)",
    "Return on margin (%)",
    "Tags",
    "Note",
  ];
  const trades = rows.map((t) => {
    const { note, tags } = reviewOf(t);
    return [
      t.id,
      t.symbol,
      t.side,
      new Date(t.opened).toISOString(),
      new Date(t.closed).toISOString(),
      t.entry,
      t.exit,
      t.margin,
      t.leverage,
      t.stopLoss ?? "",
      t.takeProfit ?? "",
      reason(t),
      t.profit,
      (100 * t.profit) / t.margin,
      tags.join(", "),
      note,
    ];
  });
  return [header, ...trades].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
