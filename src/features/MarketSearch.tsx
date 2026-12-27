"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PanelsTopLeft, ArrowRight, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { SYMBOLS, venue, type Ticker } from "@/lib/market";
import { coinNames, navigation } from "@/lib/sections";
import { price } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { matchMarkets } from "./marketComparison";
import { freshQuotes } from "./marketTiles";

const pageSize = 35;
const tools = navigation.flatMap(group=> group.items.map(item=>({
  key:"/"+item.slug,name:item.name,group:group.label,slug:item.slug,
  text:[item.name,item.slug.replaceAll("-"," "),item.title].join(" ").toLowerCase()
})));
const byKey = new Map(tools.map(t=>[t.key,t]));

export default function MarketSearch({
  tickers,
  stars,
  excluded,
  now,
  select,
  openTool,
}: {
  tickers: Ticker[];
  stars: string[];
  excluded?: string[];
  now: number;
  select: (symbol: string) => void;
  openTool?:(slug:string)=>void;
}) {
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState<number | null>(null);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const includeTools=!!openTool;
  const { matching, notice } = useMemo(() => {
    const all = matchMarkets(search, SYMBOLS, coinNames, stars);
    const hidden = new Set(excluded);
    const first = all[0];
    const matching = all.filter((symbol) => !hidden.has(symbol));
    const query=search.trim().toLowerCase().replace(/[-_\s]+/g," ");
    if (includeTools && !excluded && query.length>=2) {
      const found=tools.filter(tool=>tool.text.includes(query)).map(tool=>tool.key);
      const exact=first && matchMarkets(query,[first],coinNames,[],"exact").length;
      matching.splice(exact?1:0,0,...found);
    }
    if (
      search.trim() &&
      hidden.has(first) &&
      (all.length === 1 || matchMarkets(search, [first], coinNames, [], "exact").length)
    )
      return { matching, notice: first + " is already selected." };
    return {
      matching,
      notice: all.length && !matching.length ? "All matching markets are already selected." : "",
    };
  }, [search, excluded, stars, includeTools]);

  // Don't default to a related market when the requested one has already been added.
  const count = matching.length;
  const current = Math.min(index ?? (notice ? -1 : 0), count - 1);
  const active = matching[current];
  const start = Math.floor(Math.max(0, current) / pageSize) * pageSize;
  const results = matching.slice(start, start + pageSize);
  const end = start + results.length;
  const paged = count > pageSize;
  const prices = new Map(freshQuotes(tickers, now).map((t) => [t.symbol, t]));

  useEffect(() => {
    // The parent calls showModal after mount, when the native autofocus target must exist.
    if (input.current) input.current.autofocus = true;
  }, []);
  useEffect(() => {
    if (active)
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    else if (list.current) list.current.scrollTop = 0;
  }, [active, search]);

  function pick(key:string){
    const tool=byKey.get(key);
    if(tool)openTool?.(tool.slug);
    else select(key);
  }
  function statusText() {
    if(openTool&&search.trim()&&!count)return "No matches. Try a coin symbol or tool name.";
    if(openTool&&matching.some(k=>byKey.has(k)))return count+" "+(count===1?"result":"results")+" · ↑ ↓ to navigate · Enter to open";
    if (notice && !active) return notice;
    if (!count) return "No matching markets. Try the coin name or symbol.";
    if (paged) return start + 1 + "–" + end + " of " + count + " markets";
    return count + (count === 1 ? " market" : " markets") + " · ↑ ↓ to navigate · Enter to select";
  }

  function filter(value: string) {
    setSearch(value);
    setIndex(null);
  }
  function jump(position: number) {
    setIndex(position);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <div className="input-search">
        <Search size={16} aria-hidden />
        <input
          ref={input}
          role="combobox"
          aria-label="Search coin or symbol"
          aria-autocomplete="list"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={active ? id + "-" + active : undefined}
          placeholder={openTool?"Try BTC, Scalp radar or Journal…":"Coin, symbol or USDT pair…"}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={search}
          onChange={(e) => filter(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !count || e.altKey || e.metaKey || e.shiftKey) return;
            if ((e.key === "Home" || e.key === "End") && (!search || e.ctrlKey)) {
              e.preventDefault();
              setIndex(e.key === "Home" ? 0 : count - 1);
            }
            if (e.ctrlKey) return;
            if (e.key === "Enter" && active) {
              e.preventDefault();
              pick(active);
            } else if (e.key === "PageDown" || e.key === "PageUp") {
              e.preventDefault();
              setIndex(Math.max(0, Math.min(count - 1, current + (e.key === "PageDown" ? 7 : -7))));
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const previous = current <= 0 ? count - 1 : current - 1;
              setIndex(e.key === "ArrowDown" ? (current + 1) % count : previous);
            }
          }}
        />
        {search && (
          <button
            type="button"
            className="icon-button"
            aria-label="Clear search"
            onClick={() => {
              filter("");
              input.current?.focus();
            }}
          >
            <X size={16} aria-hidden />
          </button>
        )}
      </div>
      <div className="results" role="listbox" aria-label="Markets" id={id} ref={list}>
        {results.map((s, i) => {
          const t = prices.get(s);
          const tool=byKey.get(s);
          return (
            <button
              type="button"
              role="option"
              id={id + "-" + s}
              key={s}
              tabIndex={-1}
              aria-setsize={count}
              aria-posinset={start + i + 1}
              aria-selected={active === s}
              onClick={() => pick(s)}
            >
              {tool?<><i className="tool-symbol"><PanelsTopLeft size={16} aria-hidden/></i>
                <b>{tool.name}</b><span>{tool.group}</span><strong>Open</strong></>:<>
              <Coin symbol={s} size={24} />
              <b>{s}</b>
              <span>
                {coinNames[s]} · {t?.source ?? venue(s)}
              </span>
              {t ? (
                <>
                  <strong>{price(t.price)}{t.source && t.source!==venue(s) && <small className="quote-source">{t.source}</small>}</strong>
                  <Delta value={t.change} />
                </>
              ) : (
                <strong aria-label="No recent price">—</strong>
              )}
              </>}
              <ArrowRight size={14} aria-hidden />
            </button>
          );
        })}
      </div>
      <div className="search-note flex items-center justify-center gap-2">
        {paged && (
          <button
            type="button"
            className="icon-button"
            aria-label="Previous markets"
            disabled={!start}
            onClick={() => jump(start - pageSize)}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
        )}
        <span role="status">{statusText()}</span>
        {paged && (
          <button
            type="button"
            className="icon-button"
            aria-label="Next markets"
            disabled={end === count}
            onClick={() => jump(end)}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        )}
      </div>
    </>
  );
}
