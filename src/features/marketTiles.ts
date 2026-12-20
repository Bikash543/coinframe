import type { Ticker } from "@/lib/market";

export type Scope = "Top 30" | "Top 100" | "All" | "Watchlist";
export type Sizing = "Volume" | "Equal";
export type Rectangle = { x: number; y: number; w: number; h: number };
export type Tile = Rectangle & { symbol: string };

export function isFreshQuote(t: Ticker | undefined, now: number): t is Ticker {
  return (
    !!t &&
    !!t.symbol &&
    Number.isFinite(now) &&
    now > 0 &&
    Number.isFinite(t.asOf) &&
    t.asOf > 0 &&
    t.asOf <= now + 5000 &&
    now - t.asOf <= 90_000 &&
    Number.isFinite(t.price) &&
    t.price > 0 &&
    Number.isFinite(t.change) &&
    Number.isFinite(t.volume) &&
    t.volume >= 0
  );
}

export function freshQuotes(tickers: Ticker[], now: number) {
  const latest = new Map<string, Ticker>();
  for (const row of tickers) {
    if (isFreshQuote(row, now) && (latest.get(row.symbol)?.asOf ?? 0) < row.asOf)
      latest.set(row.symbol, row);
  }
  return Array.from(latest.values());
}

// Same quote age limits as the overview. A zero-volume market has no area
// under volume weighting but can still be inspected in equal-size mode.
export function heatmapRows(
  tickers: Ticker[],
  now: number,
  scope: Scope,
  stars: string[],
  sizing: Sizing,
) {
  const watched = new Set(stars);
  const rows = freshQuotes(tickers, now).filter(
    (row) => scope !== "Watchlist" || watched.has(row.symbol),
  );
  const limit = scope === "Top 30" ? 30 : scope === "Top 100" ? 100 : Infinity;
  return rows
    .filter((row) => row.volume > 0 || sizing === "Equal")
    .sort((a, b) => b.volume - a.volume || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
}

export function marketSummary(rows: Ticker[]) {
  let up = 0,
    down = 0,
    volume = 0;
  let gainer: Ticker | undefined, loser: Ticker | undefined;
  for (const row of rows) {
    volume += row.volume;
    if (row.change > 0) {
      up++;
      if (!gainer || row.change > gainer.change) gainer = row;
    } else if (row.change < 0) {
      down++;
      if (!loser || row.change < loser.change) loser = row;
    }
  }
  return { volume, up, down, flat: rows.length - up - down, gainer, loser };
}

export function heatBand(change: number) {
  const n = Math.abs(change);
  return change === 0 ? 0 : Math.sign(change) * (n >= 5 ? 3 : n >= 2 ? 2 : 1);
}

// Freeze the split directions and the market assigned to each leaf until the
// membership or viewport changes. Only the boundaries move on volume updates.
type Branch = { symbol: string } | { horizontal: boolean; left: Branch; right: Branch };

export function partition(rows: Ticker[], sizing: Sizing, width: number, height: number): Branch | null {
  if (!rows.length || width <= 0 || height <= 0) return null;
  const prefix = [0];
  for (const row of rows) prefix.push(prefix.at(-1)! + (sizing === "Volume" ? row.volume : 1));

  function split(start: number, end: number, w: number, h: number): Branch {
    if (end - start === 1) return { symbol: rows[start].symbol };
    const total = prefix[end] - prefix[start];
    const midpoint = prefix[start] + total / 2;
    // The nearest cumulative weight to one half gives two balanced rectangles.
    let i = start + 1;
    while (i < end - 1 && prefix[i] < midpoint) i++;
    if (i > start + 1 && midpoint - prefix[i - 1] < prefix[i] - midpoint) i--;
    const share = (prefix[i] - prefix[start]) / total;
    const horizontal = w >= h;
    const leftW = horizontal ? w * share : w;
    const leftH = horizontal ? h : h * share;
    return {
      horizontal,
      left: split(start, i, leftW, leftH),
      right: split(i, end, horizontal ? w - leftW : w, horizontal ? h : h - leftH),
    };
  }
  return split(0, rows.length, width, height);
}

export function marketTiles(
  tree: Branch | null,
  rows: Ticker[],
  sizing: Sizing,
  width: number,
  height: number,
) {
  if (!tree || width <= 0 || height <= 0) return [];
  const sizes = new Map(rows.map((r) => [r.symbol, sizing === "Volume" ? r.volume : 1]));
  const sums = new Map<Branch, number>();
  function weigh(branch: Branch): number {
    const weight =
      "symbol" in branch ? (sizes.get(branch.symbol) ?? 0) : weigh(branch.left) + weigh(branch.right);
    sums.set(branch, weight);
    return weight;
  }
  const result: Tile[] = [];
  function place(branch: Branch, x: number, y: number, w: number, h: number) {
    const total = sums.get(branch)!;
    if (!total) return;
    if ("symbol" in branch) {
      result.push({ symbol: branch.symbol, x, y, w, h });
      return;
    }
    const share = sums.get(branch.left)! / total;
    if (branch.horizontal) {
      const split = w * share;
      place(branch.left, x, y, split, h);
      place(branch.right, x + split, y, w - split, h);
    } else {
      const split = h * share;
      place(branch.left, x, y, w, split);
      place(branch.right, x, y + split, w, h - split);
    }
  }
  weigh(tree);
  place(tree, 0, 0, width, height);
  return result;
}

// Move across a shared edge, preferring the neighbor nearest the center
// of that edge. Each tile remains a native button for screen readers.
export function neighbor(tiles: Tile[], current: Tile, key: string) {
  const across = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  let best: Tile | undefined;
  let score = Infinity;
  for (const tile of tiles) {
    const gap = across
      ? sign > 0
        ? tile.x - (current.x + current.w)
        : current.x - (tile.x + tile.w)
      : sign > 0
        ? tile.y - (current.y + current.h)
        : current.y - (tile.y + tile.h);
    if (Math.abs(gap) > 0.000001) continue;
    const start = across ? current.y : current.x;
    const end = start + (across ? current.h : current.w);
    const from = across ? tile.y : tile.x;
    const to = from + (across ? tile.h : tile.w);
    if (Math.min(end, to) - Math.max(start, from) < 0.000001) continue;
    const midpoint = (start + end) / 2;
    const distance = Math.max(from - midpoint, midpoint - to, 0);
    if (distance < score) {
      score = distance;
      best = tile;
    }
  }
  return best;
}
