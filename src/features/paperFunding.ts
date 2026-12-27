import type { Account, Position, Closed } from "./engine";
import type { DerivativesSnapshot } from "@/lib/derivatives";

export type FundingSnapshot = {
  symbol: string;
  asOf: number;
  rate: number;
  nextFundingTime: number;
  history: { time: number; markPrice: number; rate: number }[];
};
type FundingState = FundingSnapshot | "unavailable" | "unsupported";
export type FundingData = Map<string, FundingState>;
type Reference = DerivativesSnapshot["funding"];
const maxInterval = 8 * 3_600_000 + 5000;

function validTime(time: number) {
  return Number.isSafeInteger(time) && time > 0 && time <= 8_640_000_000_000_000;
}

function validRate(rate: number) {
  return Number.isFinite(rate) && Math.abs(rate) < 1;
}

// Check the whole response before displaying it, assessing fees or verifying a close.
// The history and gap limits mirror the funding route.
function snapshot(feed: FundingState | undefined, symbol: string, now: number) {
  if (
    !symbol ||
    !feed ||
    typeof feed === "string" ||
    feed.symbol !== symbol ||
    !validTime(now) ||
    !validTime(feed.asOf) ||
    feed.asOf > now + 5000 ||
    now - feed.asOf >= 120_000 ||
    !validTime(feed.nextFundingTime) ||
    feed.nextFundingTime <= Math.max(now, feed.asOf) ||
    feed.nextFundingTime - feed.asOf > maxInterval ||
    !validRate(feed.rate) ||
    !Array.isArray(feed.history) ||
    !feed.history.length ||
    feed.history.length > 100
  )
    return null;
  let prior = 0;
  for (const row of feed.history) {
    if (
      !row ||
      !validTime(row.time) ||
      row.time <= prior ||
      row.time > now ||
      (prior && row.time - prior > maxInterval) ||
      !Number.isFinite(row.markPrice) ||
      row.markPrice <= 0 ||
      !validRate(row.rate)
    )
      return null;
    prior = row.time;
  }
  return feed.nextFundingTime - prior <= maxInterval ? feed : null;
}

export function knownFunding(data: FundingData | undefined, symbol: string, now: number) {
  return snapshot(data?.get(symbol), symbol, now);
}

// Preserve the retry deadline and in-flight request for each unchanged market.
// Each source has a separate cache. Only the settlement feed reaches the wallet.
function createPoll<T>(
  report: (values: Map<string, T>) => void,
  read: (symbol: string, signal: AbortSignal) => Promise<T>,
  unavailable: T,
  nextCheck: (value: T, now: number, prior?: T) => number,
) {
  const values = new Map<string, T>();
  const retry = new Map<string, number>();
  const pending = new Map<string, AbortController>();
  let selected = new Set<string>();
  let timer: ReturnType<typeof setTimeout>;

  async function load(symbol: string) {
    const controller = new AbortController();
    pending.set(symbol, controller);
    const value = await read(symbol, controller.signal).catch(() => unavailable);
    if (controller.signal.aborted) return;
    pending.delete(symbol);
    const prior = values.get(symbol);
    const now = Date.now();
    // Guard against a response arriving within milliseconds of expiry.
    retry.set(symbol, Math.max(now + 1000, nextCheck(value, now, prior)));
    if (prior !== value) {
      values.set(symbol, value);
      for (const key of values.keys()) {
        if (values.size <= 32) break;
        if (!selected.has(key)) {
          values.delete(key);
          retry.delete(key);
        }
      }
      report(new Map(values));
    }
    refresh();
  }

  function refresh() {
    clearTimeout(timer);
    const paused = document.hidden || navigator.onLine === false;
    for (const [symbol, controller] of pending) {
      if (!paused && selected.has(symbol)) continue;
      controller.abort();
      pending.delete(symbol);
    }
    if (paused) return;
    const now = Date.now();
    let next = Infinity;
    for (const symbol of selected) {
      if (pending.size >= 3) break;
      if (pending.has(symbol)) continue;
      const due = retry.get(symbol) ?? 0;
      if (due > now) next = Math.min(next, due);
      else void load(symbol);
    }
    if (Number.isFinite(next)) timer = setTimeout(refresh, next - now);
  }

  function stop() {
    selected = new Set();
    clearTimeout(timer);
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("online", refresh);
    window.removeEventListener("offline", refresh);
  }

  return {
    select(symbols: string[]) {
      if (!symbols.length) return stop();
      const current = new Set(symbols);
      selected = current;
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("online", refresh);
      window.addEventListener("offline", refresh);
      queueMicrotask(() => {
        if (selected === current) refresh();
      });
    },
    stop,
  };
}

export function createFundingFeed(
  report: (values: FundingData) => void,
  venue: (symbol: string) => string,
) {
  return createPoll<FundingState>(
    report,
    async (symbol, signal) => {
      // The route rejects other venues before requesting a contract.
      if (venue(symbol) !== "Binance") return "unsupported";
      const response = await fetch("/api/funding?symbol=" + encodeURIComponent(symbol), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(13_000)]),
        cache: "no-store",
      });
      if (response.status === 404) return "unsupported";
      if (!response.ok) return "unavailable";
      return snapshot(await response.json(), symbol, Date.now()) ?? "unavailable";
    },
    "unavailable",
    (value, now, prior) => {
      if (value === "unsupported") return now + 600_000;
      if (value === "unavailable") {
        // A new settlement may still be publishing. Retry once after the route's failure cache expires.
        return now + (typeof prior === "object" && prior.nextFundingTime <= now ? 5000 : 30_000);
      }
      return Math.min(now + 60_000, value.nextFundingTime + 1000, value.asOf + 120_000);
    },
  );
}

export function knownReference(estimate: Reference | undefined, now: number) {
  return estimate &&
    validTime(now) &&
    validTime(estimate.asOf) &&
    estimate.asOf <= now + 5000 &&
    now - estimate.asOf < 60_000 &&
    validTime(estimate.next) &&
    estimate.next > Math.max(now, estimate.asOf) &&
    validRate(estimate.rate)
    ? estimate
    : null;
}

export function createGateReferences(report: (values: Map<string, Reference>) => void) {
  return createPoll<Reference>(
    report,
    async (symbol, signal) => {
      const response = await fetch(
        "/api/derivatives?view=funding&symbol=" + encodeURIComponent(symbol),
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          cache: "no-store",
        },
      );
      if (!response.ok) return null;
      const result: DerivativesSnapshot = await response.json();
      return result?.symbol === symbol && result.contract
        ? knownReference(result.funding, Date.now())
        : null;
    },
    null,
    (value, now) =>
      value ? Math.min(now + 30_000, value.next + 1000, value.asOf + 60_000) : now + 30_000,
  );
}

// A positive amount is a cost. Only use settled marks from after the fill.
// The indicative rate never changes a wallet.
function funded(p: Position, feed: FundingSnapshot): Position | Closed {
  const cursor = p.fundingThrough ?? p.opened;
  let through = cursor;
  let paid = p.fundingPaid ?? 0;
  const incomplete =
    !!p.fundingIncomplete || (feed.history.length >= 100 && feed.history[0].time > through);
  if (feed.history[feed.history.length - 1].time <= cursor) return p;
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
    const updated = feed ? funded(p, feed) : p;
    if (updated !== p) changed = true;
    if (isFundingClose(updated)) settled.push(updated);
    else positions.push(updated);
  }
  if (!changed) return account;
  if (!settled.length) return { ...account, positions };
  // A late liquidation can be older than the entire journal but still changes ranked cash.
  const history = [...settled, ...account.history].sort((a, b) => b.closed - a.closed);
  return {
    ...account,
    positions,
    balance: Math.max(0, account.balance - settled.reduce((total, t) => total + t.margin, 0)),
    history: account.rankedRun ? history : history.slice(0, 100),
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
