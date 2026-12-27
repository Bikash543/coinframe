import type { OutcomeSample } from "./signalOutcomes";

export type RecordFilters = {
  market: string;
  direction: string;
  version: string;
};

export const allSignals: RecordFilters = { market: "", direction: "", version: "" };

export function signalRecord(
  samples: readonly OutcomeSample[],
  minutes: OutcomeSample["minutes"],
  cost: number,
  filters = allSignals,
) {
  const step = minutes * 60_000;
  // A safe integer in browser storage may still exceed the Date range.
  const period = samples.filter(
    (s) => s.minutes === minutes && Number.isFinite(new Date(s.closedAt + 4 * step).getTime()),
  );
  const rows = period
    .filter((s) => !filters.market || s.symbol === filters.market)
    .filter((s) => !filters.direction || s.side === filters.direction)
    .filter((s) => !filters.version || String(s.version ?? 1) === filters.version)
    .sort((a, b) => b.closedAt - a.closedAt)
    .map((s) => {
      const net = s.bps === null ? null : s.bps - cost;
      return {
        ...s,
        version: s.version ?? 1,
        status: s.status ?? (s.bps === null ? "pending" : "completed"),
        // As in delayedGrossBps, skip the active candle and hold three full candles.
        start: s.closedAt + step,
        end: s.closedAt + 4 * step,
        // Use the same break-even tolerance as summarizeOutcomes.
        net: net !== null && Math.abs(net) <= 1e-8 ? 0 : net,
      };
    });

  let completed = 0, pending = 0, expired = 0, hits = 0, wins = 0, totalNet = 0;
  for (const row of rows) {
    if (row.status === "expired") expired++;
    else if (row.net === null || row.bps === null) pending++;
    else {
      completed++;
      if (row.bps > 0) hits++;
      if (row.net > 0) wins++;
      totalNet += row.net;
    }
  }

  return {
    rows,
    markets: [...new Set(period.map((s) => s.symbol))].sort(),
    hasEarlier: period.some((s) => s.version !== 2),
    total: period.length,
    completed,
    pending,
    expired,
    hits,
    wins,
    meanNet: completed ? totalNet / completed : null,
  };
}

type RecordRow = ReturnType<typeof signalRecord>["rows"][number];

function cell(value: string | number | null) {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  // Keep text inert in spreadsheet apps without converting negative returns to text.
  const plain = value.replace(/[\r\n\t]+/g, " ");
  const safe = /^[\s\u200B-\u200F]*[=+@\-＝＋＠－]/u.test(plain) ? "'" + plain : plain;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function signalRecordCsv(rows: readonly RecordRow[], cost: number) {
  const header = [
    "Symbol", "Interval (min)", "Direction", "Signal close (UTC)", "Viewed (UTC)",
    "Hold start (UTC)", "Hold end (UTC)", "Status", "Gross (bps)", "Round trip (bps)",
    "Net (bps)", "Record version", "Expiry reason",
  ];
  const lines = rows.map((r) => [
    r.symbol, r.minutes, r.side === "up" ? "Bullish" : "Bearish",
    new Date(r.closedAt).toISOString(), r.observedAt ? new Date(r.observedAt).toISOString() : null,
    new Date(r.start).toISOString(), new Date(r.end).toISOString(), r.status,
    r.bps, cost, r.net, r.version, r.expiryReason ?? null,
  ]);
  return [header, ...lines].map((line) => line.map(cell).join(",")).join("\r\n");
}
