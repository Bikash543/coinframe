import { maxLeverage, validLeverage } from "./simulationLimits.mjs";
import type { Candle } from "@/lib/market";

export const startingCash = 10_000;
export const rankedCash = 500;
export const maxStartingBalance = 10_000_000;
export const leverages = Array.from({ length: maxLeverage }, (_, i) => i + 1);
export type Side = "Long" | "Short";
export type Exits = { takeProfit?: number; stopLoss?: number };
// Per-side simulated fee in percentage points (0.1 means 0.1% of notional).
export const maxPaperFee = 1;
export const defaultPaperFees = { maker: 0.02, taker: 0.05 };
type Terms = Exits & {
  side: Side;
  margin: number;
  leverage: number;
  feePct?: number;
  exitFeePct?: number;
  entryLiquidity?: "Maker" | "Taker";
  fundingEnabled?: boolean;
};
export type Order = Terms & { limit?: number };
type Ticket = Terms & { id: string; symbol: string; asOf?: number };
export type Pending = Ticket & { placed: number; limit: number };
export type Position = Ticket & {
  entry: number;
  opened: number;
  scalpAt?: number; // UTC millisecond opening of the accepted 5-minute setup.
  entryFee?: number;
  fundingPaid?: number; // Cumulative USDT. Credits are negative.
  fundingThrough?: number;
  fundingIncomplete?: boolean;
  // Recorded only at fill. Missing on legacy trades, including those with edited exits.
  entryPlan?: Exits & { risk?: number; reward?: number };
};
// "Time limit" is read-only for historical journal entries from older clients.
const reasons = ["Manual", "Stop loss", "Take profit", "Liquidation", "Time limit"] as const;
type Reason = (typeof reasons)[number];
export type Closed = Position & {
  exit: number;
  exitFee?: number;
  profit: number; // Settled P&L, net of fees and recorded funding.
  closed: number;
  liquidated: boolean;
  reason?: Reason;
};
export type Account = {
  rankedRun?: string;
  // Keep only the current five-minute setup IDs. The journal can roll over
  // before a signal expires when several groups of orders close together.
  scalpReceipts?: { at: number; symbols: string[] };
  startingBalance?: number;
  balance: number;
  positions: Position[];
  pending: Pending[];
  history: Closed[];
};
export const blank: Account = { balance: startingCash, positions: [], pending: [], history: [] };
export type Quote = { symbol: string; price: number | null; asOf: number };

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function usable(q: Quote, now: number): q is Quote & { price: number } {
  return (
    typeof q.symbol === "string" && !!q.symbol.trim() && positive(q.price) &&
    Number.isSafeInteger(q.asOf) && q.asOf > 0 && positive(now) &&
    now >= q.asOf - 5000 && now - q.asOf < 30_000
  );
}

// Keep neutral ticks in the current workspace only. Persisting every quote would
// turn a market feed into thousands of unnecessary account writes.
export function acceptQuote(
  watermarks: Map<string, number>,
  q: Quote,
  now: number,
): q is Quote & { price: number } {
  if (!usable(q, now) || q.asOf < (watermarks.get(q.symbol) ?? 0)) return false;
  watermarks.set(q.symbol, q.asOf);
  return true;
}

// After reload, a newer fill, edit or close also protects sibling tickets.
// Separate prints may share an exchange millisecond.
function currentQuote(a: Account, q: Quote, now: number): q is Quote & { price: number } {
  if (!usable(q, now)) return false;
  const newer = (t: Ticket) => t.symbol === q.symbol && (t.asOf ?? 0) > q.asOf;
  return !a.positions.some(newer) && !a.pending.some(newer) && !a.history.some(newer);
}

// Isolated margin covers losses and fees. The whole amount is unavailable while
// reserved. Settle the net result once at close, never debit the opening fee twice.
function reserved(a: Pick<Account, "positions" | "pending">) {
  const sum = (cents: number, t: Ticket) => cents + Math.round(t.margin * 100);
  return (a.positions.reduce(sum, 0) + a.pending.reduce(sum, 0)) / 100;
}

export function available(a: Account): number {
  return Math.max(0, a.balance - reserved(a));
}

export function validStartingBalance(value: number) {
  return (
    Number.isFinite(value) &&
    value >= 1 &&
    value <= maxStartingBalance &&
    Number(value.toFixed(2)) === value
  );
}

// Never sum the retained 100 closes to reconstruct lifetime results.
export function realizedProfit(a: Account) {
  return a.balance - (a.startingBalance ?? startingCash);
}

export function minimumStartingBalance(a: Account) {
  // Round up to whole cents, tolerating only the existing margin epsilon.
  return Math.max(1, Math.ceil((reserved(a) - realizedProfit(a) - 1e-8) * 100) / 100);
}

export function adjustFunds(a: Account, value: number): Account | null {
  if (a.rankedRun || !validStartingBalance(value) || value < minimumStartingBalance(a)) return null;
  if (value === (a.startingBalance ?? startingCash)) return a;
  const balance = value + realizedProfit(a);
  if (!Number.isFinite(balance) || balance < reserved(a) - 1e-8) return null;
  const next: Account = { ...a, startingBalance: value, balance: Math.max(0, balance) };
  if (value === startingCash) delete next.startingBalance;
  return next;
}

function termsError(t: Terms): string | null {
  if (t.side !== "Long" && t.side !== "Short") return "Choose Buy or Sell.";
  if (!positive(t.margin) || t.margin < 1 || Number(t.margin.toFixed(2)) !== t.margin)
    return "Enter at least 1 USDT with up to two decimal places.";
  if (!validLeverage(t.leverage)) return "Choose whole-number leverage from 1× to " + maxLeverage + "×.";
  if (
    [t.feePct, t.exitFeePct].some(
      (v) => v !== undefined && (!Number.isFinite(v) || v < 0 || v > maxPaperFee),
    )
  )
    return "Enter a fee from 0 to " + maxPaperFee + "% per side.";
  return null;
}

function direction(side: Side) {
  return side === "Long" ? 1 : -1;
}

export function openingFee(t: Pick<Terms, "margin" | "leverage" | "feePct">) {
  return t.margin * t.leverage * ((t.feePct ?? 0) / 100);
}

export function liquidation(t: Terms & Pick<Position, "entryFee" | "fundingPaid">, entry: number) {
  const d = direction(t.side);
  const costs = (t.entryFee ?? openingFee(t)) + (t.fundingPaid ?? 0);
  const exitRate = (t.exitFeePct ?? t.feePct ?? 0) / 100;
  if (!costs && !exitRate) return entry - d * (entry / t.leverage);
  // Solve net P&L = -margin. Only the exit fee varies with the exit price.
  const remaining = (t.margin - costs) / (t.margin * t.leverage);
  return Math.max(0, entry * ((d - remaining) / (d - exitRate)));
}

// A decimal touch can fall a couple of floating-point units on the safe
// side of the computed price. Scale the tolerance to the market price.
function reachedLiquidation(side: Side, price: number, limit: number) {
  return direction(side) * (price - limit) <= 2 * Number.EPSILON * limit;
}

function levelsError(
  t: Terms,
  entry: number,
  current: number,
  { takeProfit, stopLoss }: Exits,
  stored = false,
): string | null {
  const d = direction(t.side);
  if (takeProfit !== undefined) {
    if (!positive(takeProfit)) return "Enter a positive take-profit price.";
    if (!estimateExit({ ...t, entry }, takeProfit)) return "Choose a smaller take-profit price.";
    if (d * (takeProfit - current) <= 0 || d * (takeProfit - entry) <= 0)
      return (
        "Set take profit " +
        (d > 0 ? "above " : "below ") +
        (d * (current - entry) > 0 ? "the current price." : "the entry price.")
      );
  }
  if (stopLoss !== undefined) {
    if (!positive(stopLoss)) return "Enter a positive stop-loss price.";
    if (d * (stopLoss - current) >= 0)
      return (
        "Set stop loss " +
        (d > 0 ? "below " : "above ") +
        (current === entry ? "the entry price." : "the current price.")
      );
    const limit = liquidation(t, entry);
    // Continue reading older orders accepted under the strict comparison.
    if (stored ? d * (stopLoss - limit) <= 0 : reachedLiquidation(t.side, stopLoss, limit))
      return d > 0 ? "Set stop loss above liquidation." : "Set stop loss below liquidation.";
  }
  return null;
}

function validTicket(t: Ticket) {
  return (
    typeof t.id === "string" &&
    !!t.id &&
    typeof t.symbol === "string" &&
    !!t.symbol &&
    (t.asOf === undefined || positive(t.asOf)) &&
    (t.entryLiquidity === undefined || t.entryLiquidity === "Maker" || t.entryLiquidity === "Taker") &&
    (t.fundingEnabled === undefined || typeof t.fundingEnabled === "boolean") &&
    !termsError(t)
  );
}

function validFee(value?: number) {
  return value === undefined || (Number.isFinite(value) && value >= 0);
}

function validPosition(p: Position) {
  const d = direction(p.side);
  return (
    validTicket(p) &&
    positive(p.entry) &&
    positive(p.opened) &&
    (p.scalpAt === undefined || (Number.isSafeInteger(p.scalpAt) && p.scalpAt > 0 && p.scalpAt % 300000 === 0 && p.opened >= p.scalpAt && p.opened < p.scalpAt + 300000)) &&
    validFee(p.entryFee) &&
    (p.fundingPaid === undefined || Number.isFinite(p.fundingPaid)) &&
    (p.fundingThrough === undefined || positive(p.fundingThrough)) &&
    (p.fundingIncomplete === undefined || typeof p.fundingIncomplete === "boolean") &&
    (p.entryPlan === undefined ||
      (p.entryPlan &&
        typeof p.entryPlan === "object" &&
        !Array.isArray(p.entryPlan) &&
        [p.entryPlan.stopLoss, p.entryPlan.takeProfit, p.entryPlan.risk, p.entryPlan.reward].every(
          (v) => v === undefined || positive(v),
        ))) &&
    (p.takeProfit === undefined || (positive(p.takeProfit) && d * (p.takeProfit - p.entry) > 0)) &&
    (p.stopLoss === undefined ||
      // Funding may move liquidation through a previously valid stop.
      (positive(p.stopLoss) &&
        (p.fundingThrough !== undefined ||
          !!p.fundingPaid ||
          d * (p.stopLoss - liquidation(p, p.entry)) > 0))) &&
    (p.stopLoss === undefined || p.takeProfit === undefined || d * (p.takeProfit - p.stopLoss) > 0)
  );
}

export function parseAccount(raw: string | null): Account | null {
  if (!raw) return blank;
  try {
    const data = JSON.parse(raw);
    // The original storage key held a single position. Keep the same IDs on each tab and reload.
    const a: Account =
      "position" in data && !("positions" in data) && !("pending" in data)
        ? {
            balance: data.balance,
            positions: data.position === null ? [] : [{ ...data.position, id: "legacy-position" }],
            pending: [],
            history: data.history.map((t: Closed, i: number) => ({
              ...t,
              id: "legacy-history-" + i,
              reason: t.liquidated ? "Liquidation" : "Manual",
            })),
          }
        : data;
    if (
      (a.scalpReceipts !== undefined &&
        (!a.scalpReceipts || !Number.isSafeInteger(a.scalpReceipts.at) ||
          a.scalpReceipts.at <= 0 || a.scalpReceipts.at % 300000 !== 0 ||
          !Array.isArray(a.scalpReceipts.symbols) || a.scalpReceipts.symbols.length > 50 ||
          !a.scalpReceipts.symbols.every((s) => typeof s === "string" && /^[A-Z0-9]{1,20}$/.test(s)) ||
          new Set(a.scalpReceipts.symbols).size !== a.scalpReceipts.symbols.length)) ||
      (a.rankedRun !== undefined &&
        (typeof a.rankedRun !== "string" ||
          !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(a.rankedRun) ||
          a.startingBalance !== rankedCash)) ||
      (a.startingBalance !== undefined && !validStartingBalance(a.startingBalance)) ||
      !Number.isFinite(a.balance) ||
      a.balance < 0 ||
      !Array.isArray(a.positions) ||
      !a.positions.every(validPosition) ||
      !Array.isArray(a.pending) ||
      !a.pending.every(
        (t) =>
          validTicket(t) && positive(t.limit) && positive(t.placed) &&
          !levelsError(t, t.limit, t.limit, t, true),
      ) ||
      !Array.isArray(a.history) ||
      !a.history.every(
        (t) =>
          validPosition(t) &&
          positive(t.exit) &&
          validFee(t.exitFee) &&
          positive(t.closed) &&
          Number.isFinite(t.profit) &&
          typeof t.liquidated === "boolean" &&
          (t.reason === undefined || reasons.includes(t.reason)),
      ) ||
      reserved(a) - a.balance > 1e-8
    )
      return null;
    const ids = [...a.positions, ...a.pending, ...a.history].map((t) => t.id);
    return new Set(ids).size === ids.length ? a : null;
  } catch {
    // Let the user explicitly reset an unreadable account.
    return null;
  }
}

function crosses(side: Side, price: number, limit: number) {
  return side === "Long" ? price <= limit : price >= limit;
}

// The simulator fills an order in one pass. A crossing limit takes liquidity
// immediately. Only a resting limit earns maker pricing. All exits are market fills.
export function paperFees(
  side: Side,
  limit: number | undefined,
  market: number,
  rates = defaultPaperFees,
) {
  const rests = limit !== undefined && !crosses(side, market, limit);
  return {
    feePct: rests ? rates.maker : rates.taker,
    exitFeePct: rates.taker,
    entryLiquidity: rests ? ("Maker" as const) : ("Taker" as const),
  };
}

export function expectedEntry({ side, limit }: Order, market: number): number {
  return limit !== undefined && !crosses(side, market, limit) ? limit : market;
}

export function orderError(a: Account, q: Quote, now: number, order: Order): string | null {
  if (!currentQuote(a, q, now)) return "Wait for a fresh market price.";
  const error = termsError(order);
  if (error) return error;
  if (order.margin - available(a) > 1e-8) return "Margin exceeds the available balance.";
  const { limit } = order;
  if (limit !== undefined && !positive(limit)) return "Enter a positive limit price.";
  const liquidity = limit !== undefined && !crosses(order.side, q.price, limit) ? "Maker" : "Taker";
  if (order.entryLiquidity !== undefined && order.entryLiquidity !== liquidity)
    return "The fill type changed. Review the updated price and fee.";
  const entry = expectedEntry(order, q.price);
  const roundTripPct = (order.feePct ?? 0) + (order.exitFeePct ?? order.feePct ?? 0);
  if (roundTripPct * order.leverage >= 100)
    return "Fees would consume all margin at entry. Reduce the leverage or simulated fees.";
  if (!Number.isFinite(liquidation(order, entry)) || !positive(order.margin * order.leverage / entry))
    return "Choose an entry price within the supported range.";
  return levelsError(order, entry, entry, order);
}

function terms(t: Terms): Terms {
  const { side, leverage, margin, takeProfit, stopLoss } = t;
  return {
    side,
    leverage,
    margin,
    ...(t.feePct !== undefined && { feePct: t.feePct }),
    ...(t.exitFeePct !== undefined && { exitFeePct: t.exitFeePct }),
    ...(t.entryLiquidity && { entryLiquidity: t.entryLiquidity }),
    ...(t.fundingEnabled !== undefined && { fundingEnabled: t.fundingEnabled }),
    ...(takeProfit !== undefined && { takeProfit }),
    ...(stopLoss !== undefined && { stopLoss }),
  };
}

function fill(ticket: Ticket, q: Quote & { price: number }, now: number): Position {
  const position: Position = {
    ...terms(ticket),
    id: ticket.id,
    symbol: q.symbol,
    asOf: q.asOf,
    entry: q.price,
    opened: now,
    feePct: ticket.feePct ?? 0,
    exitFeePct: ticket.exitFeePct ?? ticket.feePct ?? 0,
    entryFee: openingFee(ticket),
    ...(ticket.fundingEnabled && { fundingPaid: 0 }),
  };
  const plan: NonNullable<Position["entryPlan"]> = {};
  const { stopLoss, takeProfit } = ticket;
  if (stopLoss !== undefined) {
    plan.stopLoss = stopLoss;
    // A limit can fill through its stop. There is no valid initial risk in that case.
    if (direction(ticket.side) * (q.price - stopLoss) > 0) {
      const risk = -exitResult(position, stopLoss).profit;
      if (positive(risk)) plan.risk = risk;
    }
  }
  if (takeProfit !== undefined) {
    plan.takeProfit = takeProfit;
    const reward = exitResult(position, takeProfit).profit;
    if (positive(reward)) plan.reward = reward;
  }
  return { ...position, entryPlan: plan };
}

export function placeOrder(a: Account, q: Quote, now: number, order: Order): Account {
  if (!usable(q, now) || orderError(a, q, now, order)) return a;
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const ticket = { ...terms(order), id, symbol: q.symbol, asOf: q.asOf };
  if (order.limit !== undefined && !crosses(order.side, q.price, order.limit)) {
    const pending = { ...ticket, placed: now, limit: order.limit };
    return { ...a, pending: [pending, ...a.pending] };
  }
  return { ...a, positions: [fill(ticket, q, now), ...a.positions] };
}

export function openPosition(
  a: Account,
  q: Quote,
  now: number,
  margin: number,
  leverage: number,
  side: Side,
) {
  return placeOrder(a, q, now, { side, margin, leverage });
}

export function pendingActionError(p: Pending, q: Quote, now: number): string | null {
  if (!matches(p, q) || !usable(q, now)) return "Wait for a fresh price for this market.";
  if (crosses(p.side, q.price, p.limit)) return "The market has already reached this limit.";
  return null;
}

// A cancellation removes the ticket, and closes eventually leave history.
// Keep their quote time on surviving tickets without writing on neutral ticks.
function rememberQuote<T extends Ticket>(tickets: T[], symbol: string, asOf: number) {
  const older = (t: T) => t.symbol === symbol && (t.asOf ?? 0) < asOf;
  return tickets.some(older) ? tickets.map((t) => (older(t) ? { ...t, asOf } : t)) : tickets;
}

export function cancelOrder(a: Account, id: string, q?: Quote, now?: number): Account {
  const p = a.pending.find((t) => t.id === id);
  if (!p || (q && (!currentQuote(a, q, now ?? 0) || pendingActionError(p, q, now ?? 0)))) return a;
  const pending = a.pending.filter((t) => t.id !== id);
  const asOf = q?.asOf ?? p.asOf ?? 0;
  return {
    ...a,
    positions: rememberQuote(a.positions, p.symbol, asOf),
    pending: rememberQuote(pending, p.symbol, asOf),
  };
}

export function pendingExitError(p: Pending, exits: Exits, q?: Quote, now?: number): string | null {
  if (q) {
    const issue = pendingActionError(p, q, now ?? 0);
    if (issue) return issue;
  }
  return levelsError(p, p.limit, p.limit, exits);
}

export function updatePendingExits(
  a: Account, id: string, exits: Exits, q?: Quote, now?: number,
): Account {
  const p = a.pending.find((t) => t.id === id);
  if (!p || (q && !currentQuote(a, q, now ?? 0)) || pendingExitError(p, exits, q, now)) return a;
  if (p.takeProfit === exits.takeProfit && p.stopLoss === exits.stopLoss) return a;
  const updated = q ? { ...p, asOf: q.asOf } : { ...p };
  for (const key of ["stopLoss", "takeProfit"] as const) {
    if (exits[key] === undefined) delete updated[key];
    else updated[key] = exits[key];
  }
  return { ...a, pending: a.pending.map((t) => (t.id === id ? updated : t)) };
}

function matches(t: Ticket, q: Quote) {
  return t.symbol === q.symbol && q.asOf >= (t.asOf ?? 0);
}

export type ExitBasis = Pick<
  Position,
  "side" | "margin" | "leverage" | "entry" | "feePct" | "exitFeePct" | "entryFee" | "fundingPaid"
>;

// Solve net P&L = 0 at the exit price. Recorded funding can move the
// break-even point in either direction, including below entry for a long.
export function breakEven(p: ExitBasis): number | null {
  const d = direction(p.side);
  const costs = (p.entryFee ?? openingFee(p)) + (p.fundingPaid ?? 0);
  const exitRate = (p.exitFeePct ?? p.feePct ?? 0) / 100;
  const level = p.entry * ((d + costs / (p.margin * p.leverage)) / (d - exitRate));
  return positive(level) ? level : null;
}

function exitResult(p: ExitBasis, price: number) {
  const limit = liquidation(p, p.entry);
  const liquidated = reachedLiquidation(p.side, price, limit);
  const exit = liquidated && limit > 0 ? limit : price;
  const move = p.side === "Long" ? exit - p.entry : p.entry - exit;
  const gross = p.margin * p.leverage * (move / p.entry);
  const entryFee = p.entryFee ?? openingFee(p);
  const exitFee = p.margin * p.leverage * (exit / p.entry) * ((p.exitFeePct ?? p.feePct ?? 0) / 100);
  const net = gross - entryFee - exitFee - (p.fundingPaid ?? 0);
  const profit = liquidated ? -p.margin : Math.max(-p.margin, net);
  return { profit, liquidated, exit, exitFee };
}

export function estimateExit(order: ExitBasis, price: number) {
  if (termsError(order) || !positive(order.entry) || !positive(price)) return null;
  const { profit, liquidated } = exitResult(order, price);
  if (!Number.isFinite(profit)) return null;
  return { profit, roi: profit / order.margin, liquidated };
}

export function mark(p: Position, q: Quote, now: number) {
  if (!matches(p, q) || !usable(q, now)) return null;
  const result = exitResult(p, q.price);
  return Number.isFinite(result.profit) && Number.isFinite(result.exitFee) ? result : null;
}

function trigger(p: Position, result: NonNullable<ReturnType<typeof mark>>): Exclude<Reason, "Manual" | "Time limit"> | null {
  if (result.liquidated) return "Liquidation";
  const d = direction(p.side);
  if (p.stopLoss !== undefined && d * (result.exit - p.stopLoss) <= 0) return "Stop loss";
  if (p.takeProfit !== undefined && d * (result.exit - p.takeProfit) >= 0) return "Take profit";
  return null;
}

export function exitError(p: Position, q: Quote, now: number, exits: Exits): string | null {
  const result = mark(p, q, now);
  if (!result) return "Wait for a fresh price for this market.";
  if (trigger(p, result)) return "This position has already reached an exit price.";
  return levelsError(p, p.entry, result.exit, exits);
}

export function updateExits(a: Account, id: string, q: Quote, now: number, exits: Exits): Account {
  const p = a.positions.find((t) => t.id === id);
  if (!p || !currentQuote(a, q, now) || exitError(p, q, now, exits)) return a;
  if (p.takeProfit === exits.takeProfit && p.stopLoss === exits.stopLoss) return a;
  // Keep fill costs, funding cursor and initial risk even when exits are cleared.
  const updated = { ...p, asOf: q.asOf };
  for (const key of ["stopLoss", "takeProfit"] as const) {
    if (exits[key] === undefined) delete updated[key];
    else updated[key] = exits[key];
  }
  return { ...a, positions: a.positions.map((t) => (t.id === id ? updated : t)) };
}

// Settle every eligible position in one pass. A manual close only affects the requested ID.
function settle(a: Account, q: Quote, now: number, manualId?: string): Account {
  const closed: Closed[] = [];
  let balance = a.balance;
  let rounding = 0;
  const positions = a.positions.filter((p) => {
    if (manualId !== undefined && manualId !== p.id) return true;
    const result = mark(p, q, now);
    if (!result) return true;
    // The signal's timestamp identifies the setup. A filled position has no expiry.
    const reason = trigger(p, result) ?? (manualId !== undefined ? "Manual" : null);
    if (!reason) return true;
    // Compensated addition keeps many small fills from eroding a large reserve.
    const delta = result.profit - rounding;
    const next = balance + delta;
    if (!Number.isFinite(next)) return true;
    rounding = (next - balance) - delta;
    balance = next;
    closed.push({ ...p, ...result, reason, closed: now, asOf: q.asOf });
    return false;
  });
  if (!closed.length) return a;
  // Ranked sync needs every receipt before reducing the journal to its last 100 closes.
  const history = [...closed, ...a.history];
  return {
    ...a,
    // Each loss is capped at its own margin, even across separate ticks.
    balance: Math.max(reserved({ positions, pending: a.pending }), balance),
    positions: rememberQuote(positions, q.symbol, q.asOf),
    pending: rememberQuote(a.pending, q.symbol, q.asOf),
    history: a.rankedRun ? history : history.slice(0, 100),
  };
}

export function closePosition(a: Account, id: string, q: Quote, now: number): Account {
  return currentQuote(a, q, now) ? settle(a, q, now, id) : a;
}

export function processQuote(a: Account, q: Quote, now: number): Account {
  if (!currentQuote(a, q, now)) return a;
  const fills: Position[] = [];
  const pending = a.pending.filter((t) => {
    if (!matches(t, q) || !crosses(t.side, q.price, t.limit)) return true;
    if (!Number.isFinite(liquidation(t, q.price)) || !positive(t.margin * t.leverage / q.price))
      return true;
    fills.push(fill(t, q, now));
    return false;
  });
  // A gap can cross both an entry limit and its stop. Check the new fills on this same tick.
  const filled = fills.length ? { ...a, pending, positions: [...fills, ...a.positions] } : a;
  return settle(filled, q, now);
}

export type Settings = { mode: "sma" | "breakout"; fast: number; slow: number; fee: number };
type Trade = { entry: number; exit: number; from: number; to: number; profit: number; final: boolean };

export function runTest(bars: Candle[], minutes: number, settings: Settings, now: number) {
  const { fast, slow, mode, fee } = settings;
  if (
    !Number.isInteger(fast) ||
    !Number.isInteger(slow) ||
    fast < 2 ||
    slow <= fast ||
    slow > 500 ||
    !Number.isFinite(fee) ||
    fee < 0 ||
    fee > 5
  )
    throw Error("Use periods from 2 to 500, fast below slow, and a fee from 0 to 5%.");
  const duration = minutes * 60;
  const data = bars.filter((b) => b.time + duration <= now / 1000);
  if (data.length < slow + 2)
    throw Error("Need at least " + (slow + 2) + " closed candles. Try shorter periods.");
  if (
    data.some(
      (b, i) =>
        ![b.time, b.open, b.high, b.low, b.close].every(positive) ||
        b.high < Math.max(b.open, b.close) ||
        b.low > Math.min(b.open, b.close) ||
        (i && b.time <= data[i - 1].time),
    )
  )
    throw Error("The candle history is incomplete or out of order. Reload the market.");
  const trades: Trade[] = [];
  const curve: number[] = [startingCash];
  let cash = startingCash;
  let held: { entry: number; from: number; units: number } | null = null;
  let high = cash;
  let drawdown = 0;
  const rate = fee / 100;
  function sell(position: NonNullable<typeof held>, exit: number, time: number, final: boolean) {
    const amount = position.units * exit * (1 - rate);
    trades.push({
      entry: position.entry,
      exit,
      from: position.from,
      to: time,
      profit: amount - cash,
      final,
    });
    cash = amount;
  }
  function mean(end: number, length: number) {
    return data.slice(end - length, end).reduce((n, b) => n + b.close, 0) / length;
  }
  // The signal sees only candles through i-1. Its fill is at candle i's open.
  for (let i = slow + 1; i < data.length; i++) {
    const b = data[i];
    const signal = data[i - 1].close;
    let enter: boolean;
    let leave: boolean;
    if (mode === "sma") {
      const delta = mean(i, fast) - mean(i, slow);
      const previous = mean(i - 1, fast) - mean(i - 1, slow);
      enter = previous <= 0 && delta > 0;
      leave = previous >= 0 && delta < 0;
    } else {
      enter = signal > Math.max(...data.slice(i - 1 - slow, i - 1).map((c) => c.high));
      leave = signal < Math.min(...data.slice(i - 1 - fast, i - 1).map((c) => c.low));
    }
    if (!held && enter) {
      held = { from: b.time, entry: b.open, units: cash / (b.open * (1 + rate)) };
    } else if (held && leave) {
      sell(held, b.open, b.time, false);
      held = null;
    }
    if (held && i === data.length - 1) {
      sell(held, b.close, b.time + duration, true);
      held = null;
    }
    const equity = held ? held.units * b.close : cash;
    curve.push(equity);
    high = Math.max(high, equity);
    drawdown = Math.max(drawdown, (high - equity) / high);
  }
  return {
    trades,
    curve,
    cash,
    drawdown,
    count: data.length,
    start: data[0].time,
    end: data[data.length - 1].time + duration,
  };
}
