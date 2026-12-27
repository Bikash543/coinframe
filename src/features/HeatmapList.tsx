import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { price, short } from "@/lib/format";
import type { Ticker } from "@/lib/market";
import { Coin, Delta } from "./Prices";
import { initialHeatmapSort, nextHeatmapSort, sortedHeatmapRows } from "./heatmapSort";
import s from "./heatmapList.module.css";

const columns = [
  ["symbol", "Market", "Market"],
  ["price", "Price (USDT)", "Price (USDT)"],
  ["change", "24h change", "24h %"],
  ["volume", "24h volume (USDT)", "24h vol."],
] as const;

export function MarketList({ rows, select }: { rows: Ticker[]; select: (symbol: string) => void }) {
  const [sort, setSort] = useState(initialHeatmapSort);
  const viewport = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => sortedHeatmapRows(rows, sort), [rows, sort]);

  const focused = useRef<{symbol: string; index: number} | null>(null);
  useLayoutEffect(() => {
    const list = viewport.current;
    const before = focused.current;
    if (!list || !before || !ordered.length) return;
    // A live sort can reparent a row or remove an expired symbol. Restore
    // focus only while the user is still navigating the table.
    if (!list.contains(document.activeElement) && document.activeElement !== document.body) {
      focused.current = null;
      return;
    }
    let index = ordered.findIndex(row=>row.symbol===before.symbol);
    if (index < 0) index = Math.min(before.index, ordered.length-1);
    const button=list.querySelectorAll<HTMLButtonElement>("tbody button")[index];
    if (!button) return;
    if (document.activeElement !== button) button.focus({preventScroll:true});
    if (index !== before.index || ordered[index].symbol !== before.symbol) {
      focused.current = {symbol:ordered[index].symbol, index};
      const box=button.closest("tr")!.getBoundingClientRect();
      const bottom=list.getBoundingClientRect().bottom;
      const top=list.querySelector("thead")!.getBoundingClientRect().bottom;
      if(box.top<top) list.scrollTop+=box.top-top;
      else if (box.bottom > bottom) list.scrollTop+=box.bottom-bottom;
    }
  }, [ordered]);
  return (
    <div className={s.list} ref={viewport} onBlurCapture={(event) => {
      if (event.relatedTarget || event.target.isConnected && !document.hasFocus()) focused.current=null;
      else queueMicrotask(() => {
        if (!viewport.current?.contains(document.activeElement)) focused.current = null;
      });
    }}>
      <table aria-label="Spot markets in the current heatmap selection">
        <thead>
          <tr>
            {columns.map(([column, label, compact]) => {
              const direction = column === sort.column ? sort.direction : undefined;
              const Icon = !direction ? ArrowUpDown : direction === "ascending" ? ArrowUp : ArrowDown;
              const next = nextHeatmapSort(sort, column);
              return (
                <th key={column} scope="col" aria-label={label} aria-sort={direction}>
                  <button
                    type="button"
                    aria-label={label + ", sort " + next.direction}
                    onClick={() => {
                      setSort(next);
                      if (viewport.current) viewport.current.scrollTop = 0;
                    }}
                  >
                    <span className={s.full}>{label}</span>
                    <span className={s.compact}>{compact}</span>
                    <Icon size={13} aria-hidden />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {ordered.map((row, i) => (
            <tr key={row.symbol}>
              <th scope="row">
                <button
                  type="button"
                  aria-label={
                    row.symbol + "/USDT, " + (i + 1) + " of " + ordered.length + ", open chart"
                  }
                  onFocus={() => {focused.current={symbol:row.symbol,index:i};}}
                  onClick={() => select(row.symbol)}
                >
                  <span className={s.position}>{i + 1}</span>
                  <Coin symbol={row.symbol} size={20} />
                  <b>{row.symbol}</b>
                </button>
              </th>
              <td>{price(row.price)}</td>
              <td>
                <Delta value={row.change} />
              </td>
              <td>{short(row.volume)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
