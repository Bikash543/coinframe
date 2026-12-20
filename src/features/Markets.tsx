"use client";

import { useEffect, useState, memo } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Search,
  Star,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import { SYMBOLS, type Ticker } from "@/lib/market";
import { price, short } from "@/lib/format";
import { coinNames } from "@/lib/sections";
import { Coin, Delta, Spark } from "./Prices";
import { freshQuotes, marketSummary } from "./marketTiles";
import { matchMarkets } from "./marketComparison";
import s from "./watchlist.module.css";

type BaseProps = { tickers: Ticker[]; select: (s: string) => void };
export const Cards = memo(function Cards({ tickers, select, symbol }: BaseProps & { symbol: string }) {
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  useEffect(() => {
    const request = new AbortController();
    const refresh = () =>
      fetch("/api/markets/sparks", { signal: request.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.sparks) setSparks(data.sparks);
        })
        .catch(() => {});
    void refresh();
    const interval = setInterval(refresh, 120000);
    return () => {
      request.abort();
      clearInterval(interval);
    };
  }, []);
  return (
    <section className="panel summary-cards" aria-label="Leading cryptocurrencies">
      {SYMBOLS.slice(0, 4).map((s) => {
        const t = tickers.find((t) => t.symbol === s);
        return (
          <button
            key={s}
            className="asset-card"
            aria-pressed={s === symbol}
            onClick={() => select(s)}
            aria-label={"Show " + coinNames[s] + " chart"}
          >
            <span className="asset-label">
              <Coin symbol={s} size={25} />
              <b>{coinNames[s]}</b>
              {coinNames[s] !== s && <small>{s}</small>}
            </span>
            <strong>{t ? "$" + price(t.price) : "—"}</strong>
            <span className="asset-change">
              {t && <Delta value={t.change} />} <small>24h</small>
            </span>
            <Spark data={sparks[s]} down={!!t && t.change < 0} />
          </button>
        );
      })}
    </section>
  );
});
export const Movers = memo(function Movers({ tickers, select }: BaseProps) {
  const [up, setUp] = useState(true);
  const result = tickers
    .filter((t) => (up ? t.change > 0 : t.change < 0))
    .sort((a, b) => (up ? b.change - a.change : a.change - b.change))
    .slice(0, 6);
  return (
    <section className="panel movers">
      <div className="panel-heading">
        <h2>Top movers</h2>
        <span className="subtle">24h</span>
      </div>
      <div className="seg">
        <button aria-pressed={up} onClick={() => setUp(true)}>
          Gainers
        </button>
        <button aria-pressed={!up} onClick={() => setUp(false)}>
          Losers
        </button>
      </div>
      <div className="mover-list">
        {result.map((t) => (
          <button className="mover" key={t.symbol} onClick={() => select(t.symbol)}>
            <Coin symbol={t.symbol} size={24} />
            <b>{t.symbol}</b>
            <span>{"$" + price(t.price)}</span>
            <Delta value={t.change} />
          </button>
        ))}
        {!result.length && (
          <p className="empty">
            {tickers.length ? "No matching moves in these markets." : "Waiting for prices…"}
          </p>
        )}
      </div>
      <Link href="/signal" scroll={false} className="panel-more">
        Open Signal <ChevronRight size={14} />
      </Link>
    </section>
  );
});

type Column = "symbol" | "price" | "change" | "high" | "low" | "volume";
const columns: Array<[Column, string]> = [
  ["symbol", "Asset"],
  ["price", "Price"],
  ["change", "24h change"],
  ["high", "24h high"],
  ["low", "24h low"],
  ["volume", "24h volume"],
];
export const MarketTable = memo(function MarketTable({
  tickers,
  select,
  stars,
  addMarket,
  toggle,
  mode,
  now,
}: {
  now: number;
  stars: string[];
  addMarket: () => void;
  toggle: (s: string) => void;
  mode: string;
} & BaseProps) {
  const home = mode === "",
    watch = mode === "watchlist";
  const [showFilters, setShowFilters] = useState(false);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("All");
  const [sort, setSort] = useState<Column>("volume");
  const [descending, setDescending] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [minVolume, setMin] = useState(0);
  const [minChange, setMove] = useState(0);
  const quotes = freshQuotes(tickers, now);
  const followed = new Set(stars);
  const saved = quotes.filter((t) => followed.has(t.symbol));
  const available = new Set(saved.map((t) => t.symbol));
  const missing = stars.filter((symbol) => !available.has(symbol));
  const summary = marketSummary(saved);
  const matches = search.trim()
    ? new Set(
        matchMarkets(
          search,
          quotes.map((q) => q.symbol),
          coinNames,
        ),
      )
    : null;
  const filtered = !!(search.trim() || minVolume || minChange || tab !== "All");
  function resetFilters() {
    setPage(0);
    setMove(0);
    setMin(0);
    setTab("All");
    setSearch("");
  }
  const list = quotes
    .filter((t) => {
      if ((watch || tab === "Watchlist") && !followed.has(t.symbol)) return false;
      if ((tab === "Gainers" && t.change <= 0) || (tab === "Losers" && t.change >= 0)) return false;
      if (t.volume < minVolume || Math.abs(t.change) < minChange) return false;
      return !matches || matches.has(t.symbol);
    })
    .sort(
      (a, b) =>
        (sort === "symbol" ? a.symbol.localeCompare(b.symbol) : a[sort] - b[sort]) *
        (descending ? -1 : 1),
    );
  const size = 25;
  const pageCount = Math.ceil(list.length / size);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  const paginated = !home || expanded;
  const visibleRows = paginated ? list.slice(current * size, (current + 1) * size) : list.slice(0, 6);
  const filters = watch ? ["All", "Gainers", "Losers"] : ["All", "Gainers", "Losers", "Watchlist"];
  const cols = columns.filter(([col]) => !home || !["high", "low"].includes(col));
  return (
    <section className="panel table-panel">
      {watch ? (
        <>
          <div className="watch-actions">
            <span>
              <b>{stars.length} saved</b> · {list.length} showing · USDT
            </span>
            <button className="control" disabled={stars.length >= SYMBOLS.length} onClick={addMarket}>
              <Plus size={16} /> Add market
            </button>
          </div>
          {saved.length > 0 && (
            <div
              className={s.summary}
              role="group"
              aria-label="All watchlist markets with recent prices"
            >
              <div>
                <span>24h breadth</span>
                <strong>
                  <span className="positive">{summary.up} up</span> · {summary.flat} flat ·{" "}
                  <span className="negative">{summary.down} down</span>
                </strong>
              </div>
              <div>
                <span>24h volume · USDT</span>
                <strong>{short(summary.volume)}</strong>
              </div>
              {(
                [
                  ["Top gainer", summary.gainer],
                  ["Top loser", summary.loser],
                ] as const
              ).map(([title, row]) => (
                <div key={title}>
                  <span>{title}</span>
                  {row ? (
                    <button onClick={() => select(row.symbol)}>
                      <Coin symbol={row.symbol} size={17} />
                      {row.symbol} <Delta value={row.change} />
                    </button>
                  ) : (
                    <strong>—</strong>
                  )}
                </div>
              ))}
            </div>
          )}
          {!!missing.length && (
            <details className={s.missing}>
              <summary>
                {missing.length} saved {missing.length === 1 ? "market has" : "markets have"} no recent
                quote
              </summary>
              <ul>
                {missing.map((symbol) => (
                  <li key={symbol}>
                    <button className="link" onClick={() => select(symbol)}>
                      {symbol}/USDT
                    </button>
                    <button
                      aria-label={"Remove " + symbol + " from watchlist"}
                      onClick={() => toggle(symbol)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      ) : (
        <div className="panel-heading">
          <h2>{home ? "Markets" : "Spot markets"}</h2>
          {home ? (
            <button
              className="link"
              onClick={() => {
                setPage(0);
                setSearch("");
                setExpanded(!expanded);
              }}
            >
              {expanded ? "Show less" : "View all " + list.length} <ChevronRight size={14} />
            </button>
          ) : (
            <span className="subtle">{list.length} pairs · USDT</span>
          )}
        </div>
      )}
      <div className="filters">
        <div className="tabs">
          {filters.map((f) => (
            <button
              aria-pressed={f === tab}
              key={f}
              onClick={() => {
                setPage(0);
                setTab(f);
              }}
            >
              {f}
            </button>
          ))}
        </div>
        {paginated && (
          <label className="input-search">
            <Search size={15} />
            <input
              type="search"
              aria-label="Filter markets"
              placeholder="Filter markets"
              value={search}
              onChange={(e) => {
                setPage(0);
                setSearch(e.target.value);
              }}
            />
          </label>
        )}
        {!home && (
          <button
            className="control more-filters"
            aria-expanded={showFilters}
            onClick={() => setShowFilters(!showFilters)}
          >
            <SlidersHorizontal size={15} /> Filters{" "}
            {(minVolume > 0 || minChange > 0) &&
              "(" + [minVolume, minChange].filter(Boolean).length + ")"}
          </button>
        )}
      </div>
      {!home && showFilters && (
        <div className="filter-grid">
          <label>
            24h volume{" "}
            <select
              value={minVolume}
              onChange={(e) => {
                setPage(0);
                setMin(+e.target.value);
              }}
            >
              {[0, 1e6, 10e6, 50e6, 100e6, 500e6].map((v) => (
                <option key={v} value={v}>
                  {v ? "≥ " + short(v) : "Any"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Absolute move{" "}
            <select
              value={minChange}
              onChange={(e) => {
                setPage(0);
                setMove(+e.target.value);
              }}
            >
              {[0, 1, 2, 5, 10].map((v) => (
                <option key={v} value={v}>
                  {v ? "≥ " + v + "%" : "Any"}
                </option>
              ))}
            </select>
          </label>
          <button className="link" onClick={resetFilters}>
            Clear filters
          </button>
        </div>
      )}
      <div className="table-scroll">
        <table className={home ? "compact-table" : ""}>
          <thead>
            <tr>
              {cols.map(([col, label]) => {
                const Icon = sort === col ? (descending ? ArrowDown : ArrowUp) : ArrowUpDown;
                return (
                  <th
                    key={col}
                    aria-sort={sort !== col ? "none" : descending ? "descending" : "ascending"}
                  >
                    <button
                      onClick={() => {
                        setPage(0);
                        setDescending(sort === col ? !descending : col !== "symbol");
                        setSort(col);
                      }}
                    >
                      {label}
                      <Icon size={12} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((t) => (
              <tr key={t.symbol}>
                <td>
                  <div className="asset-cell">
                    <button
                      className={"fav icon-button" + (stars.includes(t.symbol) ? " starred" : "")}
                      aria-pressed={stars.includes(t.symbol)}
                      onClick={() => toggle(t.symbol)}
                      aria-label={"Watch " + t.symbol}
                    >
                      <Star size={15} />
                    </button>
                    <button className="asset-name" onClick={() => select(t.symbol)}>
                      <Coin symbol={t.symbol} size={24} />
                      <b>{t.symbol}</b>
                      <small>{coinNames[t.symbol]}</small>
                    </button>
                  </div>
                </td>
                <td>{price(t.price)}</td>
                <td>
                  <Delta value={t.change} />
                </td>
                {!home && (
                  <>
                    <td>{Number.isFinite(t.high) && t.high >= t.price ? price(t.high) : "—"}</td>
                    <td>{t.low > 0 && t.low <= t.price ? price(t.low) : "—"}</td>
                  </>
                )}
                <td>{short(t.volume)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && (
          <p className="empty" role="status">
            {(watch || tab === "Watchlist") && !stars.length ? (
              <>
                {watch ? (
                  <>
                    Your watchlist is empty.{" "}
                    <button className="link" onClick={addMarket}>
                      Add a market
                    </button>
                  </>
                ) : (
                  "Use the star next to a market to follow it here."
                )}
              </>
            ) : !quotes.length || (watch && !saved.length) ? (
              "Waiting for recent market quotes…"
            ) : (
              <>
                No pairs match your filters.{" "}
                {filtered && (
                  <button className="link" onClick={resetFilters}>
                    Clear filters
                  </button>
                )}
              </>
            )}
          </p>
        )}
      </div>
      {paginated && pageCount > 1 && (
        <div className="pager">
          <span>
            {current * size + 1}–{Math.min((current + 1) * size, list.length)} of {list.length}
          </span>
          <button className="control" disabled={!current} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <button
            className="control"
            disabled={current + 1 >= pageCount}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
});
