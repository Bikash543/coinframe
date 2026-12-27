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
import Link from "./IntentLink";
import { SYMBOLS, venue, type Ticker } from "@/lib/market";
import { clock, price, short } from "@/lib/format";
import { coinNames } from "@/lib/sections";
import { Coin, Delta, Spark } from "./Prices";
import { freshQuotes, marketSummary } from "./marketTiles";
import { matchMarkets } from "./marketComparison";
import { initialSnapshot, spotSymbols, startMarketStrip } from "./marketStrip";
import { overviewMovers } from "./overviewMovers";
import cards from "./overviewCards.module.css";
import s from "./watchlist.module.css";
import savedTable from "./savedMarkets.module.css";

type BaseProps = { tickers: Ticker[]; select: (s: string) => void };
function quoteDescription(t: Ticker) {
  return (
    (t.source ?? venue(t.symbol)) +
    " " +
    price(t.price) +
    " USDT at " +
    clock(t.asOf) +
    " UTC, 24h change " +
    t.change.toFixed(2) +
    "%"
  );
}

export const Cards = memo(function Cards({
  tickers,
  select,
  symbol,
  loading,
}: BaseProps & { symbol: string; loading?: boolean }) {
  const [{ lines, offline }, setSnapshot] = useState(initialSnapshot);
  useEffect(() => startMarketStrip(setSnapshot, { chartsOnly: true }).stop, []);

  return (
    <section className="panel summary-cards" aria-label="Featured spot markets">
      {spotSymbols.map((pair) => {
        const quote = offline ? undefined : tickers.find((t) => t.symbol === pair);
        const chart =
          quote && (!quote.source || quote.source === venue(pair)) ? lines?.[pair] : undefined;
        const points = chart?.prices;
        const description = quote ? quoteDescription(quote) : "No recent price";
        const chartTime = chart
          ? " · Hourly chart through " + clock(chart.endTime).slice(0, 5) + " UTC"
          : "";
        return (
          <button
            type="button"
            key={pair}
            className={"asset-card " + cards.card}
            aria-pressed={pair === symbol}
            onClick={() => select(pair)}
            aria-label={
              "Show " + coinNames[pair] + " chart, " + pair + "/USDT, " + description + chartTime
            }
            title={pair + "/USDT · " + description + chartTime}
          >
            <span className="asset-label">
              <Coin symbol={pair} size={25} />
              <b>
                {pair}
                <span className={cards.unit}>/USDT</span>
              </b>
              {(!quote?.source || quote.source === venue(pair)) && coinNames[pair] !== pair && (
                <small>{coinNames[pair]}</small>
              )}
              <span className={cards.compactPeriod}>24h</span>
              {quote?.source && quote.source !== venue(pair) && (
                <span className="quote-venue">{quote.source}</span>
              )}
              {points && (
                <span className={cards.plot} data-flat={points[24] === points[0]}>
                  <Spark data={points} down={points[24] < points[0]} />
                </span>
              )}
            </span>
            <span className={cards.value}>
              {quote ? (
                <>
                  <strong>{price(quote.price)}</strong>
                  <span className="asset-change">
                    <Delta value={quote.change} />
                    <span className={cards.period}>24h</span>
                  </span>
                </>
              ) : loading ? (
                <span className="price-placeholder" aria-label="Loading price" />
              ) : (
                <span className={cards.missing}>No recent price</span>
              )}
            </span>
          </button>
        );
      })}
    </section>
  );
});

export const Movers = memo(function Movers({ tickers, select, symbol }: BaseProps & { symbol: string }) {
  const [up, setUp] = useState(true);
  const { rows, gainers, losers, empty } = overviewMovers(tickers, up);
  return (
    <section className={"panel movers " + cards.movers} aria-label="Top movers">
      <div className="panel-heading">
        <h2>Top movers</h2>
        <span className="subtle">24h · USDT</span>
      </div>
      <div className="seg" role="group" aria-label="24h direction">
        <button type="button" aria-pressed={up} onClick={() => setUp(true)}>
          Gainers {tickers.length > 0 && <span>{gainers}</span>}
        </button>
        <button type="button" aria-pressed={!up} onClick={() => setUp(false)}>
          Losers {tickers.length > 0 && <span>{losers}</span>}
        </button>
      </div>
      <div className="mover-list">
        {rows.map((t) => (
          <button
            type="button"
            className="mover"
            key={t.symbol}
            onClick={() => select(t.symbol)}
            aria-pressed={t.symbol === symbol}
            aria-label={"Show " + t.symbol + "/USDT chart, " + quoteDescription(t)}
            title={
              t.symbol + "/USDT · " + clock(t.asOf) + " UTC · 24h volume " + short(t.volume) + " USDT"
            }
          >
            <Coin symbol={t.symbol} size={24} />
            <span className={cards.pair}>
              <b>{t.symbol}</b>
              <span>
                {price(t.price)}
                {t.source && t.source !== venue(t.symbol) && (
                  <small className="quote-venue"> {t.source}</small>
                )}
              </span>
            </span>
            <Delta value={t.change} />
          </button>
        ))}
        {empty && (
          <p className="empty" role="status">
            {empty}
          </p>
        )}
      </div>
      <Link href="/signal" scroll={false} className="panel-more">
        Open Signal <ChevronRight size={14} aria-hidden="true" />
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
  // Overview already supplies the same validated list to all of its panels.
  const quotes = home ? tickers : freshQuotes(tickers, now);
  const followed = new Set(stars);
  const saved = quotes.filter((t) => followed.has(t.symbol));
  const available = new Set(saved.map((t) => t.symbol));
  const summary = marketSummary(saved);
  const matches = search.trim()
    ? new Set(matchMarkets(search, watch ? stars : quotes.map((q) => q.symbol), coinNames))
    : null;
  const missing = watch
    ? stars.filter((symbol) => !available.has(symbol) && (!matches || matches.has(symbol)))
    : [];
  const quoteFilters = !!(minVolume || minChange || tab !== "All");
  const filtered = !!matches || quoteFilters;
  function sortBy(col: Column) {
    setPage(0);
    setDescending(sort === col ? !descending : col !== "symbol");
    setSort(col);
  }
  function hasRange(t: Ticker, col: "high" | "low") {
    return (
      Number.isFinite(t[col]) && (col === "high" ? t.high >= t.price : t.low > 0 && t.low <= t.price)
    );
  }
  function resetFilters() {
    setPage(0);
    setMove(0);
    setMin(0);
    setTab("All");
    setSearch("");
  }
  function toggleMarket(symbol: string) {
    if (watch && stars.length === 1) resetFilters();
    toggle(symbol);
  }
  const list = quotes
    .filter((t) => {
      if ((watch || tab === "Watchlist") && !followed.has(t.symbol)) return false;
      if ((tab === "Gainers" && t.change <= 0) || (tab === "Losers" && t.change >= 0)) return false;
      if (t.volume < minVolume || Math.abs(t.change) < minChange) return false;
      return !matches || matches.has(t.symbol);
    })
    .sort((a, b) => {
      if (watch && (sort === "high" || sort === "low")) {
        const validA = hasRange(a, sort);
        const validB = hasRange(b, sort);
        if (!validA || !validB)
          return Number(validB) - Number(validA) || a.symbol.localeCompare(b.symbol);
      }
      const diff = sort === "symbol" ? a.symbol.localeCompare(b.symbol) : a[sort] - b[sort];
      return diff * (descending ? -1 : 1) || (watch ? a.symbol.localeCompare(b.symbol) : 0);
    });
  const size = 25;
  const pageCount = Math.ceil(list.length / size);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  const paginated = !home || expanded;
  const visibleRows = paginated ? list.slice(current * size, (current + 1) * size) : list.slice(0, 6);
  const filters = watch ? ["All", "Gainers", "Losers"] : ["All", "Gainers", "Losers", "Watchlist"];
  const cols = columns.filter(([col]) => !home || !["high", "low"].includes(col));
  const Direction = descending ? ArrowDown : ArrowUp;
  if (watch && !stars.length) {
    return (
      <section className={"panel table-panel " + savedTable.empty}>
        <Star size={24} aria-hidden />
        <h2>Your watchlist is empty.</h2>
        <p>Save a market to follow its USDT price and 24h change here.</p>
        <button type="button" className="control" onClick={addMarket}>
          <Plus size={16} aria-hidden /> Add a market
        </button>
      </section>
    );
  }
  return (
    <section className={"panel table-panel" + (watch ? " " + savedTable.panel : "")}>
      {watch ? (
        <>
          <div className="watch-actions">
            <span>
              <b>{stars.length} saved</b>
              <span className={savedTable.coverage}>
                {saved.length} USDT {saved.length === 1 ? "quote" : "quotes"}
              </span>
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
                    <button
                      onClick={() => select(row.symbol)}
                      title={"Open " + row.symbol + "/USDT chart · " + (row.source ?? venue(row.symbol))}
                    >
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
            {watch ? "24h volume (USDT)" : "24h volume"}{" "}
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
            {watch ? "Absolute 24h move" : "Absolute move"}{" "}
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
          {!watch && (
            <button className="link" onClick={resetFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}
      {watch && filtered && (
        <div className={savedTable.results}>
          <span role="status">
            {list.length} of {saved.length} recent {saved.length === 1 ? "quote" : "quotes"}
          </span>
          <button className="link" onClick={resetFilters}>
            Clear filters
          </button>
        </div>
      )}
      {!!missing.length && (
        <details className={s.missing} open={!!matches || !saved.length}>
          <summary>
            {missing.length} saved {missing.length === 1 ? "market has" : "markets have"} no recent quote
          </summary>
          <p>Totals and price filters use only recent prices and 24h data.</p>
          <ul>
            {missing.map((symbol) => (
              <li key={symbol}>
                <button className="link" onClick={() => select(symbol)}>
                  {symbol}/USDT
                </button>
                <button
                  aria-label={"Remove " + symbol + " from watchlist"}
                  onClick={() => toggleMarket(symbol)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {watch && list.length > 0 && (
        <div className={savedTable.sort}>
          <label>
            Sort by
            <select
              className="control"
              value={sort}
              onChange={(event) => sortBy(event.target.value as Column)}
            >
              {columns.map(([col, label]) => (
                <option key={col} value={col}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="control"
            title={descending ? "Sort ascending" : "Sort descending"}
            onClick={() => sortBy(sort)}
          >
            <Direction size={14} aria-hidden /> {descending ? "Descending" : "Ascending"}
          </button>
        </div>
      )}
      <div className="table-scroll">
        {(!watch || list.length > 0) && (
          <table
            className={home ? "compact-table" : ""}
            aria-label={watch ? "Saved markets in USDT" : undefined}
          >
            <thead>
              <tr>
                {cols.map(([col, label]) => {
                  const Icon = sort === col ? (descending ? ArrowDown : ArrowUp) : ArrowUpDown;
                  return (
                    <th
                      key={col}
                      aria-sort={sort !== col ? "none" : descending ? "descending" : "ascending"}
                    >
                      <button onClick={() => sortBy(col)}>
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
                        className={"fav icon-button" + (followed.has(t.symbol) ? " starred" : "")}
                        aria-pressed={watch ? undefined : followed.has(t.symbol)}
                        onClick={() => toggleMarket(t.symbol)}
                        aria-label={
                          watch ? "Remove " + t.symbol + " from watchlist" : "Watch " + t.symbol
                        }
                        title={watch ? "Remove " + t.symbol + " from watchlist" : undefined}
                      >
                        <Star size={15} />
                      </button>
                      <button
                        className="asset-name"
                        data-long={watch && t.symbol.length > 5 ? true : undefined}
                        onClick={() => select(t.symbol)}
                        title={
                          watch
                            ? "Open " + coinNames[t.symbol] + " chart · " + t.symbol + "/USDT"
                            : undefined
                        }
                      >
                        {watch && <span className="sr-only">Open chart for </span>}
                        <Coin symbol={t.symbol} size={24} />
                        {watch ? (
                          <span className={savedTable.identity}>
                            <b>{t.symbol}</b>
                            {coinNames[t.symbol] !== t.symbol && <small>{coinNames[t.symbol]}</small>}
                            <span className={savedTable.source}>{t.source ?? venue(t.symbol)}</span>
                          </span>
                        ) : (
                          <>
                            <b>{t.symbol}</b>
                            <small>{coinNames[t.symbol]}</small>
                          </>
                        )}
                      </button>
                    </div>
                  </td>
                  <td>
                    {watch && <span className="sr-only">Price in USDT </span>}
                    {price(t.price)}
                    {!watch && t.source && t.source !== venue(t.symbol) && (
                      <small className="quote-source">{t.source}</small>
                    )}
                    {watch && <span className={savedTable.time}>{clock(t.asOf)} UTC</span>}
                  </td>
                  <td>
                    <Delta value={t.change} />
                    {watch && <span className={savedTable.label}>24h change</span>}
                  </td>
                  {!home && (
                    <>
                      <td>
                        {watch && <span className={savedTable.label}>24h high</span>}
                        {hasRange(t, "high") ? price(t.high) : "—"}
                      </td>
                      <td>
                        {watch && <span className={savedTable.label}>24h low</span>}
                        {hasRange(t, "low") ? price(t.low) : "—"}
                      </td>
                    </>
                  )}
                  <td>
                    {watch && <span className={savedTable.label}>24h volume</span>}
                    {short(t.volume)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!list.length && (!watch || !missing.length || quoteFilters) && (
          <p className="empty" role="status">
            {watch ? (
              "No recent quotes match your filters."
            ) : tab === "Watchlist" && !stars.length ? (
              "Use the star next to a market to follow it here."
            ) : !quotes.length ? (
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
