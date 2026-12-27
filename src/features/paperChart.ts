import type { Account, Exits } from "./engine";

type Fill = { time: number; buy: boolean; count: number };
type Tone = "buy" | "sell" | "neutral";
type Level = { price: number; title: string; tone: Tone };
export type PaperChart = { fills: Fill[]; levels: Level[] };

const labels = ["Long", "Short", "Buy limit", "Sell limit", "TP", "SL"] as const;
type Label = (typeof labels)[number];
type Counts = Partial<Record<Label, number>>;

// Keep shared entry and exit labels in the same order when tickets close or reorder.
function title(counts: Counts) {
  let text = "";
  for (const label of labels) {
    const n = counts[label];
    if (!n) continue;
    if (text) text += " / ";
    text += n > 1 ? label + " ×" + n : label;
  }
  return text;
}

export function paperChart(
  account: Account,
  symbol: string,
  interval: number,
  focusedId?: string,
): PaperChart {
  const fills = new Map<number, Fill>();
  const levels = new Map<number, { counts: Counts; tone: Tone }>();
  const span = interval * 60_000;
  const validInterval = Number.isSafeInteger(interval) && interval > 0 && Number.isSafeInteger(span);

  function fill(ms: number, buy: boolean) {
    if (!validInterval || !Number.isSafeInteger(ms) || ms < 0) return;
    // One arrow per direction per UTC candle, even for simultaneous entries and exits.
    const candle = Math.floor(ms / span);
    const key = candle * 2 + Number(buy);
    const existing = fills.get(key);
    if (existing) existing.count++;
    else fills.set(key, { time: candle * interval * 60, buy, count: 1 });
  }

  function level(price: number | undefined, name: Label, tone: Tone) {
    if (price === undefined || !Number.isFinite(price) || price <= 0) return;
    let group = levels.get(price);
    if (!group) {
      group = { counts: {}, tone };
      levels.set(price, group);
    } else if (group.tone !== tone) group.tone = "neutral";
    group.counts[name] = (group.counts[name] ?? 0) + 1;
  }

  function exits(order: Exits) {
    level(order.takeProfit, "TP", "buy");
    level(order.stopLoss, "SL", "sell");
  }

  for (const trade of account.history) {
    if (trade.symbol !== symbol) continue;
    fill(trade.opened, trade.side === "Long");
    fill(trade.closed, trade.side === "Short");
  }
  // All positions contribute fills. Only the selected ticket contributes editable levels.
  const all = focusedId === undefined;
  let levelsComplete = focusedId === "new";
  for (const position of account.positions) {
    if (position.symbol !== symbol) continue;
    fill(position.opened, position.side === "Long");
    if (levelsComplete || (!all && position.id !== focusedId)) continue;
    level(position.entry, position.side, "neutral");
    exits(position);
    if (!all) levelsComplete = true;
  }
  if (!levelsComplete) {
    for (const order of account.pending) {
      if (order.symbol !== symbol || (!all && order.id !== focusedId)) continue;
      const buy = order.side === "Long";
      level(order.limit, buy ? "Buy limit" : "Sell limit", buy ? "buy" : "sell");
      exits(order);
      if (!all) break;
    }
  }

  return {
    fills: Array.from(fills.values()).sort((a, b) => a.time - b.time || Number(a.buy) - Number(b.buy)),
    levels: Array.from(levels, ([price, { counts, tone }]) => ({ price, tone, title: title(counts) })),
  };
}
