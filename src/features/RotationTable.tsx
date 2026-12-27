import { venue } from "@/lib/market";
import { useRef, useState } from "react";
import { ChartNoAxesCombined, ChevronDown, ChevronUp, Search, Star } from "lucide-react";
import { short } from "@/lib/format";
import { coinNames } from "@/lib/sections";
import { matchMarkets } from "./marketComparison";
import { Coin, Delta } from "./Prices";
import { spreadText, type RotationGroup } from "./rotation";
import s from "./rotationTable.module.css";

type Props = {
  group: RotationGroup;
  select: (symbol: string) => void;
  toggle: (symbol: string) => void;
  stars: string[];
};

const step = 12;

export default function RotationTable({ group, select, toggle, stars }: Props) {
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("leaders");
  const [limit, setLimit] = useState(step);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const matches = search.trim()
    ? new Set(
        matchMarkets(
          search,
          group.rows.map((row) => row.symbol),
          coinNames,
        ),
      )
    : null;
  const ordered = group.rows.filter((row) => !matches || matches.has(row.symbol));
  ordered.sort((a, b) => {
    if (order === "market") return a.symbol.localeCompare(b.symbol, "en");
    if (order === "volume") return a.rank - b.rank;
    return (order === "leaders" ? b.spread - a.spread : a.spread - b.spread) || a.rank - b.rank;
  });
  const visible = ordered.slice(0, limit);
  const remaining = ordered.length - visible.length;
  const saved = new Set(stars);
  // Keep the zero line and scale fixed when searching, reordering or showing more.
  const extent = group.rows.reduce((max, row) => Math.max(max, Math.abs(row.spread)), 0);
  const marketSort = order === "market" ? "ascending" : undefined;
  const volumeSort = order === "volume" ? "descending" : undefined;
  const direction = order === "leaders" ? "descending" : order === "laggards" ? "ascending" : undefined;

  function showRows(next: number, keyboard: boolean) {
    setLimit(next);
    if (keyboard) {
      // The new rows precede the button in tab order.
      const index = next > limit ? visible.length : 0;
      requestAnimationFrame(() => body.current?.rows[index]?.querySelector("button")?.focus());
    }
  }

  function filter(value: string) {
    setSearch(value);
    setLimit(step);
  }

  return (
    <section className={"panel " + s.panel} aria-label={"Leaders and laggards in " + group.label}>
      <div className="panel-heading">
        <div>
          <h2>Leaders &amp; laggards</h2>
          <p className="subtle" role="status">
            {remaining > 0 && visible.length + " of "}
            {ordered.length} {ordered.length === 1 ? "market" : "markets"} · 24h · USDT
          </p>
        </div>
        <div className={s.tools}>
          <label className="input-search">
            <Search size={15} aria-hidden />
            <input
              ref={input}
              type="search"
              placeholder="Symbol or name"
              aria-label="Filter by symbol or name"
              value={search}
              onChange={(event) => filter(event.target.value)}
            />
          </label>
          <select
            className="control"
            aria-label="Sort markets"
            value={order}
            onChange={(event) => {
              setOrder(event.target.value);
              setLimit(step);
            }}
          >
            <option value="leaders">Leaders first</option>
            <option value="laggards">Laggards first</option>
            <option value="volume">Highest volume</option>
            <option value="market">Market A–Z</option>
          </select>
        </div>
      </div>
      {!visible.length ? (
        <p className="empty">
          No markets match your search.{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              filter("");
              input.current?.focus();
            }}
          >
            Clear search
          </button>
        </p>
      ) : (
        <table aria-label={group.label + " compared with Bitcoin over 24 hours"}>
          <thead>
            <tr>
              <th scope="col" className={s.full} aria-sort={marketSort}>
                Market
              </th>
              <th scope="col" className={s.volume} aria-sort={volumeSort}>
                24h volume
              </th>
              <th
                scope="col"
                className={s.compact}
                aria-sort={marketSort ?? volumeSort}
                aria-label={
                  volumeSort ? "24h volume in USDT by market" : "Market and 24h volume in USDT"
                }
              >
                Market / vol.
              </th>
              <th scope="col">
                24h<span className={s.full}> change</span>
              </th>
              <th
                scope="col"
                aria-sort={direction}
                aria-label="24h change minus BTC change in percentage points"
              >
                vs BTC
              </th>
            </tr>
          </thead>
          <tbody ref={body}>
            {visible.map((row) => {
              const { symbol, spread } = row;
              const watched = saved.has(symbol);
              const name = coinNames[symbol] !== symbol ? coinNames[symbol] : undefined;
              const chart = "Open " + symbol + "/USDT chart" + (name ? ", " + name : "");
              const width = extent ? (50 * Math.abs(spread)) / extent : 0;
              const volume = short(row.volume);
              return (
                <tr key={symbol}>
                  <th scope="row">
                    <div className={s.asset}>
                      <button
                        type="button"
                        className={"icon-button fav " + s.star + (watched ? " starred" : "")}
                        aria-pressed={watched}
                        aria-label={"Watch " + symbol}
                        title={watched ? "Remove from watchlist" : "Add to watchlist"}
                        onClick={() => toggle(symbol)}
                      >
                        <Star size={15} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={s.chart}
                        onClick={() => select(symbol)}
                        aria-label={chart + ", volume rank " + row.rank + ", " + volume + " USDT"}
                        title={chart}
                      >
                        <Coin symbol={symbol} size={23} />
                        <span className={s.name}>
                          <b>
                            {symbol}
                            <ChartNoAxesCombined size={14} aria-hidden />
                          </b>
                          {row.source && row.source!==venue(row.symbol) ? <small className="quote-source">{row.source}</small> : name && <small className={s.full}>{name}</small>}
                          <small className={s.compact}>
                            #{row.rank} · {volume}
                          </small>
                        </span>
                      </button>
                    </div>
                  </th>
                  <td className={s.volume}>
                    {volume}
                    <small>Rank {row.rank}</small>
                  </td>
                  <td>
                    <Delta value={row.change} />
                  </td>
                  <td>
                    <div
                      className={
                        s.spread + (spread > 0 ? " positive" : spread < 0 ? " negative" : " neutral")
                      }
                    >
                      <span className={s.track} aria-hidden>
                        <span
                          style={{
                            width: width + "%",
                            marginLeft: (spread < 0 ? 50 - width : 50) + "%",
                          }}
                        />
                      </span>
                      <b>{spreadText(spread)}</b>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {ordered.length > step && (
        <div className={s.more}>
          {remaining > 0 && (
            <button
              type="button"
              className="link"
              onClick={(event) => showRows(limit + step, event.detail === 0)}
            >
              Show {Math.min(step, remaining)} more <ChevronDown size={14} aria-hidden />
            </button>
          )}
          {limit > step && (
            <button
              type="button"
              className="link"
              onClick={(event) => showRows(step, event.detail === 0)}
            >
              Show fewer <ChevronUp size={14} aria-hidden />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
