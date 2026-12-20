import type { Account, Position, Closed } from "./engine";

export type FundingSnapshot = {
  symbol: string;
  asOf: number;
  rate: number;
  nextFundingTime: number;
  history: { time: number; markPrice: number; rate: number }[];
};
export type FundingData = Map<string, FundingSnapshot | "unavailable" | "unsupported">;

export function knownFunding(data: FundingData, symbol: string, now: number) {
  const feed = data.get(symbol);
  if (
    !feed ||
    typeof feed === "string" ||
    feed.symbol !== symbol ||
    !(now > 0) ||
    !(Math.abs(now - feed.asOf) < 120000) ||
    !(feed.nextFundingTime > now) ||
    !Number.isFinite(feed.rate) ||
    Math.abs(feed.rate) >= 1 ||
    !feed.history?.length
  )
    return null;
  return feed;
}

// A positive amount is a cost. Only use settled marks from after the fill.
// The indicative rate never changes a wallet.
function funded(p: Position, feed: FundingSnapshot, now: number): Position | Closed {
  const cursor = p.fundingThrough ?? p.opened;
  let through = cursor;
  let paid = p.fundingPaid ?? 0;
  const incomplete =
    !!p.fundingIncomplete || (feed.history.length >= 100 && feed.history[0].time > through);
  let prior = 0;
  for (const { time, rate, markPrice } of feed.history) {
    if (
      !Number.isSafeInteger(time) ||
      time <= prior ||
      time > now ||
      !(markPrice > 0) ||
      !Number.isFinite(markPrice) ||
      !Number.isFinite(rate) ||
      Math.abs(rate) >= 1
    )
      return p;
    prior = time;
  }
  const notional = p.margin * p.leverage;
  const entryCost = p.entryFee ?? (notional * (p.feePct ?? 0)) / 100;
  const sign = p.side === "Long" ? 1 : -1;
  for (const { time, rate, markPrice } of feed.history) {
    if (time <= cursor || time <= p.opened) continue;
    const value = notional * (markPrice / p.entry);
    const exitRate = (p.exitFeePct ?? p.feePct ?? 0) / 100;
    const exitFee = value * exitRate;
    const delta = value * rate * sign;
    const equity = p.margin + (value - notional) * sign - entryCost - exitFee - paid;
    if (!Number.isFinite(equity) || !Number.isFinite(paid + delta)) return p;
    // A catch-up mark can already be past liquidation. Close at zero
    // equity before applying any new charge or credit in that case.
    if (equity <= 0 || delta >= equity) {
      const exitValue = equity <= 0 ? value - equity / (sign - exitRate) : value;
      const exit = (exitValue / notional) * p.entry;
      if (!(exit > 0) || !Number.isFinite(exit)) return p;
      return {
        ...p,
        closed: time,
        exit,
        exitFee: exitValue * exitRate,
        liquidated: true,
        reason: "Liquidation",
        profit: -p.margin,
        fundingPaid: paid + Math.max(0, equity),
        fundingThrough: time,
        fundingIncomplete: incomplete,
      };
    }
    paid += delta;
    through = time;
  }
  if (through === cursor && incomplete === !!p.fundingIncomplete) return p;
  return { ...p, fundingThrough: through, fundingPaid: paid, fundingIncomplete: incomplete };
}
function isFundingClose(position: Position | Closed): position is Closed {
  return "closed" in position;
}

export function applyFunding(account: Account, data: FundingData, now: number): Account {
  let changed = false;
  const positions: Position[] = [];
  const settled: Closed[] = [];
  for (const p of account.positions) {
    const feed = p.fundingEnabled ? knownFunding(data, p.symbol, now) : null;
    const updated = feed ? funded(p, feed, now) : p;
    if (updated !== p) changed = true;
    if (isFundingClose(updated)) settled.push(updated);
    else positions.push(updated);
  }
  if (!changed) return account;
  if (!settled.length) return { ...account, positions };
  const history = [...settled, ...account.history].sort((a, b) => b.closed - a.closed).slice(0, 100);
  return {
    ...account,
    positions,
    balance: Math.max(0, account.balance - settled.reduce((total, t) => total + t.margin, 0)),
    history,
  };
}

// If the user closes during an outage, do not retroactively change a settled
// wallet. Mark that trade incomplete instead of reporting a verified zero.
export function flagUnverifiedCloses(
  previous: Account | null | undefined,
  next: Account,
  data: FundingData,
): Account {
  if (!previous || previous.history === next.history || !next.history.length) return next;
  const ids = new Set(previous.history.map((t) => t.id));
  let changed = false;
  const history = next.history.map((t) => {
    if (!t.fundingEnabled || t.fundingIncomplete || ids.has(t.id)) return t;
    // A funding liquidation was already verified at its own settlement time.
    if (t.liquidated && t.fundingThrough === t.closed) return t;
    const feed = knownFunding(data, t.symbol, t.closed);
    const latest = feed?.history.at(-1)?.time;
    if (latest && latest <= Math.max(t.opened, t.fundingThrough ?? 0)) return t;
    changed = true;
    return { ...t, fundingIncomplete: true };
  });
  return changed ? { ...next, history } : next;
}
