"use client";

import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { LayoutGrid, List, Star } from "lucide-react";
import Link from "next/link";
import { coinNames } from "@/lib/sections";
import { venue, type Ticker } from "@/lib/market";
import { clock, price, short } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import {
  heatBand,
  heatmapRows,
  marketSummary,
  marketTiles,
  neighbor,
  partition,
  type Scope,
  type Sizing,
  type Tile,
} from "./marketTiles";
import s from "./marketHeatmap.module.css";

type Select = (symbol: string) => void;

function percent(n: number) {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(2) + "%";
}

function Leader({ name, row, select }: { name: string; row?: Ticker; select: Select }) {
  return (
    <div>
      <span>{name}</span>
      {row ? (
        <button className={s.leader} onClick={() => select(row.symbol)}>
          <Coin symbol={row.symbol} size={19} />
          <b>{row.symbol}</b>
          <Delta value={row.change} />
        </button>
      ) : (
        <b>—</b>
      )}
    </div>
  );
}

function Summary({ rows, select }: { rows: Ticker[]; select: Select }) {
  const { volume, up, down, flat, gainer, loser } = marketSummary(rows);
  return (
    <div className={s.stats}>
      <div>
        <span>
          {rows.length} {rows.length === 1 ? "market" : "markets"} · 24h volume
        </span>
        <b>{rows.length ? short(volume) + " USDT" : "—"}</b>
      </div>
      <div className={s.breadth}>
        <div>
          <b className="positive">{up} up</b>
          <span>{flat} flat</span>
          <b className="negative">{down} down</b>
        </div>
        <div className={s.strip} aria-hidden>
          <i style={{ flex: up }} />
          <i style={{ flex: flat }} />
          <i style={{ flex: down }} />
        </div>
      </div>
      <Leader name="Top gainer" row={gainer} select={select} />
      <Leader name="Top loser" row={loser} select={select} />
    </div>
  );
}

const Cell = memo(function Cell({
  symbol,
  spot,
  change,
  x,
  y,
  w,
  h,
  select,
  active,
  details,
  inspect,
}: Tile & {
  spot: number;
  change: number;
  select: Select;
  active: boolean;
  details: boolean;
  inspect: (symbol: string) => void;
}) {
  const band = heatBand(change);
  const label = percent(change);
  const size = Math.floor(Math.min(38, h * 0.36, (w - 9) / (0.82 * symbol.length)));
  const showChange = h >= 35 && w > label.length * 6 + 7 && size >= 10;
  const icon = size >= 20 && h >= 120 && w >= 95;
  return (
    <button
      className={s.tile}
      data-band={band}
      data-small={w < 10 || h < 10 ? "true" : undefined}
      tabIndex={active ? 0 : -1}
      aria-label={symbol + " " + label + " over 24 hours, open chart"}
      aria-describedby={details ? "heatmap-details" : undefined}
      style={{ left: x, top: y, width: Math.max(w, 1), height: Math.max(h, 1) }}
      onClick={() => select(symbol)}
      onFocus={() => inspect(symbol)}
      onPointerEnter={() => inspect(symbol)}
    >
      {icon && <Coin symbol={symbol} size={Math.min(size, 32)} />}
      {size >= 10 && <strong style={{ fontSize: size }}>{symbol}</strong>}
      {icon && h > 165 && w > 155 && <small className={s.spot}>{price(spot)} USDT</small>}
      {showChange && (
        <span
          style={{ fontSize: Math.max(10, Math.min(19, size * 0.61, (w - 7) / (label.length * 0.7))) }}
        >
          {label}
        </span>
      )}
    </button>
  );
});

type MapProps = { rows: Ticker[]; select: Select; sizing: Sizing };

function Tiles({ rows, select, sizing, width, height }: MapProps & { width: number; height: number }) {
  const [tree] = useState(() => partition(rows, sizing, width, height));
  const [highlight, inspect] = useState("");
  const tiles = useMemo(
    () => marketTiles(tree, rows, sizing, width, height),
    [tree, rows, sizing, width, height],
  );
  const indexed = new Map(rows.map((row) => [row.symbol, row]));
  const info = indexed.get(highlight);
  const rect = info && tiles.find((t) => t.symbol === highlight);
  const active = info?.symbol ?? tiles[0]?.symbol;
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const buttons = event.currentTarget.querySelectorAll("button");
    const i = Array.prototype.indexOf.call(buttons, event.target);
    if (i < 0) return;
    let target: Tile | undefined;
    if (event.key.startsWith("Arrow")) target = neighbor(tiles, tiles[i], event.key);
    else if (event.key === "Home") target = tiles[0];
    else if (event.key === "End") target = tiles.at(-1);
    else if (event.key === "Escape") inspect("");
    else return;
    event.preventDefault();
    if (target) buttons[tiles.indexOf(target)].focus({ preventScroll: true });
  }
  return (
    <div
      className={s.tiles}
      role="group"
      aria-label="Market tiles. Use arrow keys to move, Enter to open a chart, Escape to dismiss details."
      onKeyDown={move}
      onPointerLeave={() => inspect("")}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) inspect("");
      }}
    >
      {tiles.map(({ symbol, x, y, w, h }) => (
        <Cell
          key={symbol}
          symbol={symbol}
          active={active === symbol}
          details={highlight === symbol}
          inspect={inspect}
          x={Math.round(x)}
          y={Math.round(y)}
          w={Math.round(x + w) - Math.round(x)}
          h={Math.round(y + h) - Math.round(y)}
          spot={indexed.get(symbol)!.price}
          change={indexed.get(symbol)!.change}
          select={select}
        />
      ))}
      {rect && info && (
        <div
          role="tooltip"
          id="heatmap-details"
          className={s.tip}
          style={{
            [rect.x + rect.w / 2 > width / 2 ? "left" : "right"]: 10,
            [rect.y + rect.h / 2 > height / 2 ? "top" : "bottom"]: 10,
          }}
        >
          <div>
            <Coin symbol={info.symbol} size={21} />
            <b>{info.symbol}/USDT</b>
            <Delta value={info.change} />
          </div>
          <p>
            {coinNames[info.symbol]} · {venue(info.symbol)}
          </p>
          <p>
            Price <b>{price(info.price)}</b>
          </p>
          <p>
            24h volume <b>{short(info.volume)} USDT</b>
          </p>
          <p>
            Updated <b>{clock(info.asOf)} UTC</b>
          </p>
        </div>
      )}
    </div>
  );
}

function Treemap(props: MapProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [{ width, height }, resize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      resize({
        width: Math.floor(entry.contentRect.width),
        height: Math.floor(entry.contentRect.height),
      });
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  // Price and rank changes do not move a symbol to a different part of the map.
  const members = useMemo(
    () =>
      props.rows
        .map((r) => r.symbol)
        .sort()
        .join(","),
    [props.rows],
  );
  const layout = [members, props.sizing, width >= height].join("/");
  return (
    <div ref={frame} className={s.frame}>
      {width > 0 && height > 0 && <Tiles key={layout} {...props} width={width} height={height} />}
    </div>
  );
}

function MarketList({ rows, select }: { rows: Ticker[]; select: Select }) {
  return (
    <div className={s.list}>
      <div>
        <span>Market</span>
        <span>Price</span>
        <span>24h move</span>
        <span>24h vol.</span>
      </div>
      {rows.map((row) => (
        <button key={row.symbol} onClick={() => select(row.symbol)}>
          <b>
            <Coin symbol={row.symbol} size={20} />
            {row.symbol}
          </b>
          <span>{price(row.price)}</span>
          <Delta value={row.change} />
          <span>{short(row.volume)}</span>
        </button>
      ))}
    </div>
  );
}

export default memo(function MarketHeatmap({
  tickers,
  stars,
  select,
  now,
  status,
}: {
  tickers: Ticker[];
  stars: string[];
  select: Select;
  now: number;
  status: string;
}) {
  const [scope, setScope] = useState<Scope>("Top 30");
  const [sizing, setSizing] = useState<Sizing>("Volume");
  const [list, setList] = useState(false);
  const [move, setMove] = useState("All moves");
  const options = ["All moves", "Gainers", "Losers", "±5% or more"] as const;
  const selection = useMemo(
    () => heatmapRows(tickers, now, scope, stars, list ? "Equal" : sizing),
    [tickers, now, scope, stars, list, sizing],
  );
  const rows = useMemo(
    () =>
      move === "All moves"
        ? selection
        : selection.filter((row) =>
            move === "Gainers"
              ? row.change > 0
              : move === "Losers"
                ? row.change < 0
                : Math.abs(row.change) >= 5,
          ),
    [move, selection],
  );
  const noMoves = !rows.length && selection.length > 0;
  const missing =
    scope === "Watchlist" ? stars.length - heatmapRows(tickers, now, scope, stars, "Equal").length : 0;
  const noStars = scope === "Watchlist" && !stars.length;
  const zeroOnly =
    !selection.length &&
    !list &&
    sizing === "Volume" &&
    heatmapRows(tickers, now, scope, stars, "Equal").length > 0;
  return (
    <section className={"panel " + s.panel} aria-label="24-hour spot heatmap">
      <div className={s.controls}>
        <div className="tabs" role="group" aria-label="Markets by 24-hour volume">
          {(["Top 30", "Top 100", "All", "Watchlist"] as const).map((option) => (
            <button key={option} aria-pressed={scope === option} onClick={() => setScope(option)}>
              {option === "Watchlist" && <Star size={13} />} {option}
            </button>
          ))}
        </div>
        <label className={s.filter}>
          <select
            aria-label="Filter by 24-hour move"
            value={move}
            onChange={(event) => setMove(event.target.value)}
          >
            {options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        <div className={s.switches} data-list={list}>
          {!list && (
            <div className={"seg " + s.segment} role="group" aria-label="Tile area">
              {(["Volume", "Equal"] as const).map((option) => (
                <button key={option} aria-pressed={sizing === option} onClick={() => setSizing(option)}>
                  {option === "Volume" ? "24h volume" : "Equal size"}
                </button>
              ))}
            </div>
          )}
          <div className={"seg " + s.segment} role="group" aria-label="View">
            <button aria-label="Map view" aria-pressed={!list} onClick={() => setList(false)}>
              <LayoutGrid size={15} />
            </button>
            <button aria-label="List view" aria-pressed={list} onClick={() => setList(true)}>
              <List size={16} />
            </button>
          </div>
        </div>
      </div>
      {missing > 0 && (
        <p className={s.absent}>
          {missing} of {stars.length} saved markets without recent prices.
        </p>
      )}
      {rows.length ? (
        <>
          <Summary rows={rows} select={select} />
          {list ? (
            <MarketList rows={rows} select={select} />
          ) : (
            <>
              <Treemap rows={rows} sizing={sizing} select={select} />
              <div className={s.legend}>
                <span>24h change</span>
                <div>
                  {["≤−5%", "≤−2%", "<0%", "0%", ">0%", "≥+2%", "≥+5%"].map((label, i) => (
                    <span key={label} data-band={i - 3}>
                      {label}
                    </span>
                  ))}
                </div>
                <span>Choose a market to open its chart</span>
              </div>
            </>
          )}
        </>
      ) : (
        <div role="status" className={"empty " + s.empty}>
          {noMoves ? (
            <>
              <span>No markets match this move.</span>
              <button className="link" onClick={() => setMove("All moves")}>
                Show all moves
              </button>
            </>
          ) : noStars ? (
            <span>
              Star a coin in the{" "}
              <Link href="/overview" className="link">
                overview
              </Link>{" "}
              to see it here.
            </span>
          ) : zeroOnly ? (
            "No trading volume in this selection."
          ) : status === "offline" ? (
            "No recent prices. Reconnect the market feed to update the map."
          ) : !now || !tickers.length ? (
            "Waiting for spot prices…"
          ) : (
            "No recent quotes for this selection."
          )}
          {zeroOnly && (
            <button className="link" onClick={() => setSizing("Equal")}>
              Include zero volume
            </button>
          )}
        </div>
      )}
    </section>
  );
});
