import type { Ticker } from "@/lib/market";

export type Scope = "Top 30" | "Top 100" | "All" | "Watchlist";
export type Sizing = "Volume" | "Equal";
export type Rectangle = { x: number; y: number; w: number; h: number };
export type Tile = Rectangle & { symbol: string };

export function isFreshQuote(t: Ticker | undefined, now: number): t is Ticker {
  return (
    !!t &&
    typeof t.symbol === "string" &&
    /^[A-Z0-9]+$/.test(t.symbol) &&
    Number.isFinite(now) &&
    now > 0 &&
    Number.isSafeInteger(t.asOf) &&
    t.asOf > 0 &&
    t.asOf <= now + 5000 &&
    now - t.asOf <= 90_000 &&
    (t.statsAsOf === undefined ||
      (Number.isSafeInteger(t.statsAsOf) && t.statsAsOf > 0 && t.statsAsOf <= t.asOf && now-t.statsAsOf<=90_000)) &&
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
  const watched = scope === "Watchlist" ? new Set(stars) : null;
  const limit = scope === "Top 30" ? 30 : scope === "Top 100" ? 100 : Infinity;
  return freshQuotes(tickers, now)
    .filter((row) => (!watched || watched.has(row.symbol)) && (row.volume > 0 || sizing === "Equal"))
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

// Freeze market order across live rank changes. Only volume weighting needs
// to retain the individual split directions between updates.
type Branch = { symbol: string } | { horizontal: boolean; left: Branch; right: Branch };
type Layout = Branch | { symbols: string[] };

function validSize(width: number, height: number) {
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
}

function volumeWeights(rows: Ticker[]) {
  const weights = new Map<string, number>();
  let largest = 0;
  for (const { symbol, volume } of rows) {
    if (!Number.isFinite(volume) || volume <= 0) continue;
    weights.set(symbol, volume);
    largest = Math.max(largest, volume);
  }
  // Finite volumes can still overflow their sum. Scale only when necessary.
  if (largest >= Number.MAX_VALUE / weights.size) {
    for (const [symbol, value] of weights) weights.set(symbol, value / largest);
  }
  return weights;
}

export function partition(rows: Ticker[], sizing: Sizing, width: number, height: number): Layout | null {
  if (!rows.length || !validSize(width, height)) return null;
  if (sizing === "Equal") return { symbols: rows.map((row) => row.symbol) };

  const weights = volumeWeights(rows);
  if (!weights.size) return null;
  const symbols = Array.from(weights.keys());
  const prefix = [0];
  for (const weight of weights.values()) prefix.push(prefix.at(-1)! + weight);

  function split(start: number, end: number, w: number, h: number): Branch {
    if (end - start === 1) return { symbol: symbols[start] };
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
  return split(0, symbols.length, width, height);
}

// Aim for the 44 x 35 space a short symbol and signed percentage need.
// Columns with one extra market get proportionally more width so every
// market has the same area, even when the count does not divide evenly.
function equalTiles(symbols: string[], width: number, height: number) {
  const n = symbols.length;
  const ideal = Math.sqrt(((width / height) * n * 35) / 44);
  const columns = Math.min(n, Math.max(1, Math.round(ideal)));
  const tiles: Tile[] = [];
  let start = 0,
    x = 0;
  for (let col = 1; col <= columns; col++) {
    const end = Math.round((col * n) / columns);
    const right = (end / n) * width;
    let y = 0;
    for (let i = start; i < end; i++) {
      const bottom = ((i + 1 - start) / (end - start)) * height;
      tiles.push({ symbol: symbols[i], x, y, w: right - x, h: bottom - y });
      y = bottom;
    }
    x = right;
    start = end;
  }
  return tiles;
}

export function marketTiles(
  tree: Layout | null,
  rows: Ticker[],
  sizing: Sizing,
  width: number,
  height: number,
) {
  if (!tree || !validSize(width, height)) return [];
  const layoutSizing = "symbols" in tree ? "Equal" : "Volume";
  if (layoutSizing !== sizing) {
    tree = partition(rows, sizing, width, height);
    if (!tree) return [];
  }
  if ("symbols" in tree) {
    const members = new Set(rows.map((row) => row.symbol));
    return equalTiles(
      tree.symbols.filter((symbol) => members.has(symbol)),
      width,
      height,
    );
  }
  const sizes = volumeWeights(rows);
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
