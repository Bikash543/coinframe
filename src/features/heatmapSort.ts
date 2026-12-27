import type { Ticker } from "@/lib/market";

export type HeatmapColumn = "symbol" | "price" | "change" | "volume";
export type HeatmapSort = {
  column: HeatmapColumn;
  direction: "ascending" | "descending";
};

export const initialHeatmapSort: HeatmapSort = { column: "volume", direction: "descending" };

export function nextHeatmapSort(current: HeatmapSort, column: HeatmapColumn): HeatmapSort {
  const ascending = column === current.column ? current.direction === "descending" : column === "symbol";
  return { column, direction: ascending ? "ascending" : "descending" };
}

export function sortedHeatmapRows(rows: readonly Ticker[], { column, direction }: HeatmapSort) {
  const sign = direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (column === "symbol") return sign * a.symbol.localeCompare(b.symbol);
    // A feed update can change the incoming volume order even when the chosen values tie.
    return sign * (a[column] - b[column]) || a.symbol.localeCompare(b.symbol);
  });
}
