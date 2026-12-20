import type { Account } from "./engine";

type Fill = { time: number; buy: boolean; count: number };
type Tone = "buy" | "sell" | "neutral";
type Level = { price: number; title: string; tone: Tone };
export type PaperChart = { fills: Fill[]; levels: Level[] };

export function paperChart(
  account: Account,
  symbol: string,
  interval: number,
  focusedId?: string,
): PaperChart {
  const fills = new Map<string, Fill>();
  const levels = new Map<number, { names: Map<string, number>; tone: Tone }>();

  function fill(ms: number, buy: boolean) {
    // Match useMarket's candle start in UTC seconds. Opposite sides use opposite arrows.
    const time = Math.floor(ms / (interval * 60000)) * interval * 60;
    const key = time + "-" + buy;
    const existing = fills.get(key);
    if (existing) existing.count++;
    else fills.set(key, { time, buy, count: 1 });
  }

  function level(price: number | undefined, name: string, tone: Tone) {
    if (!price) return;
    const group = levels.get(price) ?? { names: new Map<string, number>(), tone };
    if (group.tone !== tone) group.tone = "neutral";
    group.names.set(name, (group.names.get(name) ?? 0) + 1);
    levels.set(price, group);
  }

  for (const trade of account.history) {
    if (trade.symbol !== symbol) continue;
    fill(trade.opened, trade.side === "Long");
    fill(trade.closed, trade.side === "Short");
  }
  for (const order of [...account.positions, ...account.pending]) {
    if (order.symbol !== symbol) continue;
    const buy = order.side === "Long";
    if ("entry" in order) fill(order.opened, buy);
    // Keep every fill marker, but never merge another ticket into a managed exit.
    if (focusedId !== undefined && order.id !== focusedId) continue;
    if ("entry" in order) {
      level(order.entry, order.side, "neutral");
    } else {
      level(order.limit, buy ? "Buy limit" : "Sell limit", buy ? "buy" : "sell");
    }
    level(order.takeProfit, "TP", "buy");
    level(order.stopLoss, "SL", "sell");
  }

  return {
    fills: Array.from(fills.values()).sort((a, b) => a.time - b.time),
    levels: Array.from(levels, ([price, { names, tone }]) => ({
      price,
      tone,
      title: Array.from(names, ([name, n]) => (n > 1 ? name + " ×" + n : name)).join(" / "),
    })),
  };
}
