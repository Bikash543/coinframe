"use client";
import { useEffect, useRef, useState, useMemo } from "react";
import { Search, ArrowRight } from "lucide-react";
import { SYMBOLS, venue, type Ticker } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { matchMarkets } from "./marketComparison";
import { freshQuotes } from "./marketTiles";
export default function MarketSearch({
  tickers,
  stars,
  excluded,
  now,
  select,
}: {
  tickers: Ticker[];
  stars: string[];
  excluded?: string[];
  now: number;
  select: (symbol: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const matching = useMemo(
    () =>
      matchMarkets(
        search,
        SYMBOLS.filter((s) => !excluded?.includes(s)),
        coinNames,
        stars,
      ),
    [search, excluded, stars],
  );
  const results = matching.slice(0, 35);
  const current = Math.min(index, Math.max(0, results.length - 1));
  const active = results[current];
  useEffect(() => {
    if (active)
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const prices = new Map(freshQuotes(tickers, now).map((t) => [t.symbol, t]));
  return (
    <>
      <label className="input-search">
        <Search size={16} />
        <input
          autoFocus
          role="combobox"
          aria-label="Search coin or symbol"
          aria-autocomplete="list"
          aria-expanded
          aria-controls="market-results"
          aria-activedescendant={active ? "market-option-" + current : undefined}
          placeholder="Coin, symbol or USDT pair…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !results.length) return;
            if (e.key === "Enter" && active) {
              e.preventDefault();
              select(active);
            }
            if (e.key === "PageDown" || e.key === "PageUp") {
              e.preventDefault();
              setIndex(
                Math.max(0, Math.min(results.length - 1, current + (e.key === "PageDown" ? 7 : -7))),
              );
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((current + (e.key === "ArrowUp" ? -1 : 1) + results.length) % results.length);
            }
          }}
        />
      </label>
      <div className="results" role="listbox" aria-label="Markets" id="market-results" ref={list}>
        {results.map((s, i) => {
          const t = prices.get(s);
          return (
            <button
              role="option"
              id={"market-option-" + i}
              key={s}
              tabIndex={-1}
              aria-selected={current === i}
              onClick={() => select(s)}
            >
              <Coin symbol={s} size={24} />
              <b>{s}</b>
              <span>
                {coinNames[s]} · {venue(s)}
              </span>
              {t ? (
                <>
                  <strong>{price(t.price)}</strong>
                  <Delta value={t.change} />
                </>
              ) : (
                <strong aria-label="No recent price">—</strong>
              )}
              <ArrowRight size={14} />
            </button>
          );
        })}
      </div>
      <p className="search-note" role="status">
        {!matching.length
          ? "No matching markets. Try the coin name or symbol."
          : matching.length > 35
            ? "Showing 35 of " + matching.length + " markets. Type to narrow the list."
            : "↑ ↓ to navigate · Enter to select"}
      </p>
    </>
  );
}
