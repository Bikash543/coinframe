import { STEP, targetFor, type ScalpPlan, type RadarRatio } from "@/lib/scalp";
import type { RadarRow } from "@/lib/scalpRanks";
import { venue } from "@/lib/market";
import {
  defaultPaperFees,
  estimateExit,
  orderError,
  placeOrder,
  usable,
  type Quote,
  type Account,
  type Order,
} from "./engine";

export type Candidate = { symbol: string; plan: ScalpPlan };
export type Size = { margin: number; leverage: number };
export type Confirmation = Size & { price: number; expires: number; ratio: RadarRatio; target: number };
export type Decision =
  | { error: string }
  | { ask: Confirmation }
  | { account: Account; entry: number; id: string };

export function sameSetup({ symbol, plan }: Candidate, row: RadarRow) {
  const current = row.read?.plan;
  return (
    !!current &&
    row.asset.symbol === symbol &&
    row.asset.rank >= 1 &&
    row.asset.rank <= 50 &&
    !row.asset.excluded &&
    !row.outcome &&
    row.exchange === venue(symbol) &&
    current.ratio === plan.ratio &&
    current.time === plan.time &&
    current.entry === plan.entry &&
    current.side === plan.side &&
    current.stop === plan.stop &&
    current.target === plan.target &&
    current.leverage === plan.leverage &&
    current.pattern === plan.pattern &&
    current.regime === plan.regime &&
    current.selection?.qualifies === plan.selection?.qualifies &&
    current.focused === plan.focused
  );
}
export function spendableMargin(free: number) {
  // Match the wallet's rounding tolerance, including inputs like 19.99.
  return Math.floor((free + 1e-8) * 100) / 100;
}
export function alreadyAccepted(a: Account, { symbol, plan }: Candidate) {
  return (
    (a.scalpReceipts?.at === plan.time * 1000 && a.scalpReceipts.symbols.includes(symbol)) ||
    a.positions.some((p) => p.symbol === symbol && p.scalpAt === plan.time * 1000) ||
    a.history.some((p) => p.symbol === symbol && p.scalpAt === plan.time * 1000)
  );
}
export function termsForPrice(plan: ScalpPlan, price: number, size: Size, now: number): Confirmation {
  return {
    ...size,
    price,
    expires: Math.min(now + 15000, (plan.time + STEP) * 1000),
    ratio: plan.ratio,
    target: targetFor(plan.side, price, plan.stop, plan.ratio),
  };
}
export function scalpOrder(
  plan: ScalpPlan,
  { margin, leverage }: Size,
  entry = plan.entry,
): Order & { takeProfit: number } {
  return {
    margin,
    side: plan.side,
    leverage,
    stopLoss: plan.stop,
    takeProfit: targetFor(plan.side, entry, plan.stop, plan.ratio),
    fundingEnabled: true,
    entryLiquidity: "Taker",
    feePct: defaultPaperFees.taker,
    exitFeePct: defaultPaperFees.taker,
  };
}

// Run at the final commit, using the wallet's current snapshot and newest
// executable quote. A previous confirmation is good for one exact price only.
export function decideScalp(
  a: Account,
  candidate: Candidate,
  size: Size,
  q: Quote,
  now: number,
  confirmed?: Confirmation,
): Decision {
  const { symbol, plan } = candidate;
  if (alreadyAccepted(a, candidate)) return { error: "You already accepted this setup." };
  if (now < plan.time * 1000 || now >= (plan.time + STEP) * 1000)
    return { error: "This signal has expired." };
  if (
    !usable(q, now) ||
    q.symbol !== symbol ||
    q.asOf < plan.time * 1000 ||
    now - q.asOf > 8000 ||
    q.asOf > now + 2000
  )
    return { error: "Waiting for a fresh price. Try again." };
  if (
    plan.side === "Long"
      ? q.price <= plan.stop || q.price >= plan.target
      : q.price >= plan.stop || q.price <= plan.target
  )
    return { error: "The market has reached the stop or target. No order placed." };
  if (plan.target !== targetFor(plan.side, plan.entry, plan.stop, plan.ratio))
    return { error: "This setup has changed. Refresh the radar." };
  const order = scalpOrder(plan, size, q.price);
  const error = orderError(a, q, now, order);
  if (error) return { error };
  const upside = estimateExit({ ...order, entry: q.price }, order.takeProfit);
  const downside = estimateExit({ ...order, entry: q.price }, plan.stop);
  if (
    !upside ||
    !downside ||
    downside.liquidated ||
    downside.profit >= 0 ||
    upside.profit < -downside.profit * plan.ratio
  )
    return { error: "Cannot maintain the requested risk / reward at this price." };
  if (
    confirmed
      ? confirmed.expires <= now ||
        confirmed.price !== q.price ||
        confirmed.ratio !== plan.ratio ||
        confirmed.target !== order.takeProfit ||
        confirmed.margin !== size.margin ||
        confirmed.leverage !== size.leverage
      : q.price !== plan.entry
  )
    return { ask: termsForPrice(plan, q.price, size, now) };
  const next = placeOrder(a, q, now, order);
  if (next === a) return { error: "No order placed. Recheck your balance and price." };
  const at = plan.time * 1000;
  const position = { ...next.positions[0], scalpAt: at };
  const prior = next.scalpReceipts?.at === at ? next.scalpReceipts.symbols : [];
  if (prior.length >= 50) return { error: "This scan is complete. Wait for the next candle." };
  const scalpReceipts = { at, symbols: [...prior, symbol] };
  return {
    account: { ...next, scalpReceipts, positions: [position, ...next.positions.slice(1)] },
    entry: position.entry,
    id: position.id,
  };
}
