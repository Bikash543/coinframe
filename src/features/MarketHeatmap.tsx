"use client";

import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { LayoutGrid, List, Star } from "lucide-react";
import Link from "./IntentLink";
import { coinNames } from "@/lib/sections";
import { venue, type Ticker } from "@/lib/market";
import { clock, price, short } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { MarketList } from "./HeatmapList";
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
  details?: string;
  inspect: (symbol: string) => void;
}) {
  const band = heatBand(change);
  const label = percent(change);
  const size = Math.floor(Math.min(38, h * 0.36, (w - 9) / (0.82 * symbol.length)));
  const showChange = h >= 35 && w > label.length * 6 + 7 && size >= 10;
  const icon = size >= 20 && h >= 120 && w >= 95;
  return (
    <button
      type="button"
      value={symbol}
      className={s.tile}
      data-band={band}
      data-small={w < 10 || h < 10 ? "true" : undefined}
      tabIndex={active ? 0 : -1}
      aria-label={symbol + "/USDT, " + label + " over 24 hours, open chart"}
      aria-describedby={details}
      style={{
        left: x,
        top: y,
        width: Math.max(w, 1),
        height: Math.max(h, 1),
        touchAction: "manipulation",
      }}
      onClick={() => select(symbol)}
      onPointerEnter={(event) => {
        if (event.isPrimary) inspect(symbol);
      }}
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
  const detailsId = useId();
  const [active, setActive] = useState(rows[0].symbol);
  const [showFocus, setShowFocus] = useState(false);
  const [hovered, inspect] = useState("");
  const highlight = hovered || (showFocus ? active : "");
  const tiles = useMemo(
    () => marketTiles(tree, rows, sizing, width, height),
    [tree, rows, sizing, width, height],
  );
  const indexed = useMemo(() => new Map(rows.map((row) => [row.symbol, row])), [rows]);
  const info = indexed.get(highlight);
  const rect = info && tiles.find((t) => t.symbol === highlight);

  // Escape also dismisses a pointer preview when keyboard focus is outside the map.
  const visible = !!info;
  useEffect(() => {
    if (!visible) return;
    function dismiss(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        inspect("");
        setShowFocus(false);
      }
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [visible]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const symbol = event.target.value;
    const i = tiles.findIndex((tile) => tile.symbol === symbol);
    if (i < 0) return;
    let target: Tile | undefined;
    if (event.key.startsWith("Arrow")) target = neighbor(tiles, tiles[i], event.key);
    else if (event.key === "Home") target = tiles[0];
    else if (event.key === "End") target = tiles.at(-1);
    else if (/^[a-z0-9]$/i.test(event.key)) {
      // Cycle through matching initials, including tiles too small for a visible label.
      const initial = event.key.toUpperCase();
      for (let step = 1; step <= tiles.length; step++) {
        const candidate = tiles[(i + step) % tiles.length];
        if (candidate.symbol.startsWith(initial)) {
          target = candidate;
          break;
        }
      }
    } else return;
    event.preventDefault();
    if (target) {
      inspect("");
      setShowFocus(true);
      event.currentTarget.querySelectorAll("button")[tiles.indexOf(target)].focus();
    }
  }
  return (
    <div
      className={s.tiles}
      role="group"
      aria-label="Market tiles"
      aria-describedby={detailsId + "-keys"}
      onKeyDown={move}
      onPointerLeave={() => inspect("")}
      onPointerCancel={() => inspect("")}
      onFocus={(event) => {
        if (event.target instanceof HTMLButtonElement) {
          setActive(event.target.value);
          inspect("");
          setShowFocus(true);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setShowFocus(false);
          inspect("");
        }
      }}
    >
      <span hidden id={detailsId + "-keys"}>
        Use arrow keys to move or type an initial to cycle through symbols. Home and End jump to the
        first and last tiles. Enter opens the chart. Escape hides details.
      </span>
      {tiles.map(({ symbol, x, y, w, h }) => (
        <Cell
          key={symbol}
          symbol={symbol}
          active={active === symbol}
          details={highlight === symbol ? detailsId : undefined}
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
          id={detailsId}
          className={s.tip}
          style={{
            [rect.x + rect.w / 2 > width / 2 ? "left" : "right"]: 10,
            [rect.y + rect.h / 2 > height / 2 ? "top" : "bottom"]: 10,
          }}
        >
          <div aria-hidden>
            <Coin symbol={info.symbol} size={21} />
            <b>{info.symbol}/USDT</b>
            <Delta value={info.change} />
          </div>
          <p>
            {coinNames[info.symbol] ?? info.symbol} · {info.source ?? venue(info.symbol)}
          </p>
          <p>
            Price <b>{price(info.price)} USDT</b>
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
  const focused = useRef("");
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

  // Repartitioning remounts the buttons. Keep keyboard focus in the map only if it was there.
  useLayoutEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return;
    const buttons = Array.from(frame.current!.querySelectorAll("button"));
    const target = buttons.find((button) => button.value === focused.current) ?? buttons[0];
    target?.focus({ preventScroll: true });
  }, [layout]);
  return (
    <div
      ref={frame}
      className={s.frame}
      onFocus={(event) => {
        if (event.target instanceof HTMLButtonElement) focused.current = event.target.value;
      }}
      onBlur={() => {
        focused.current = "";
      }}
    >
      {width > 0 && height > 0 && <Tiles key={layout} {...props} width={width} height={height} />}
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
  const moveFilter = useRef<HTMLSelectElement>(null);
  const equalSize = useRef<HTMLButtonElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const options = ["All moves", "Gainers", "Losers", "Flat", "±5% or more"] as const;
  // Rank once, before applying the move filter. A zero-volume quote can still match.
  const selection = useMemo(
    () => heatmapRows(tickers, now, scope, stars, "Equal"),
    [tickers, now, scope, stars],
  );
  const matches = useMemo(() => {
    switch (move) {
      case "Gainers":
        return selection.filter((row) => row.change > 0);
      case "Losers":
        return selection.filter((row) => row.change < 0);
      case "Flat":
        return selection.filter((row) => row.change === 0);
      case "±5% or more":
        return selection.filter((row) => Math.abs(row.change) >= 5);
      default:
        return selection;
    }
  }, [move, selection]);
  const rows = useMemo(
    () => (!list && sizing === "Volume" ? matches.filter((row) => row.volume > 0) : matches),
    [matches, list, sizing],
  );
  const saved = scope === "Watchlist" ? new Set(stars).size : 0;
  const total = scope === "Watchlist" ? saved : selection.length;
  const missing = total - selection.length;
  const zeroVolume = matches.length - rows.length;
  const filtered = move !== "All moves";
  const actions = (
    <>
      {zeroVolume > 0 && (
        <button
          className="link"
          onClick={() => {
            setSizing("Equal");
            equalSize.current?.focus();
          }}
        >
          Include zero volume
        </button>
      )}
      {filtered && selection.length > 0 && (
        <button
          className="link"
          onClick={() => {
            setMove("All moves");
            moveFilter.current?.focus();
          }}
        >
          Show all moves
        </button>
      )}
    </>
  );
  return (
    <section className={"panel " + s.panel} aria-label="24-hour spot heatmap">
      <div className={s.controls} data-list={list}>
        <div className="tabs" role="group" aria-label="Markets by 24-hour volume">
          {(["Top 30", "Top 100", "All", "Watchlist"] as const).map((option) => (
            <button
              key={option}
              title={option.startsWith("Top") ? option + " by 24h volume" : undefined}
              aria-pressed={scope === option}
              onClick={() => setScope(option)}
            >
              {option === "Watchlist" && <Star size={13} aria-hidden />} {option}
            </button>
          ))}
        </div>
        <label className={s.filter}>
          <select
            ref={moveFilter}
            aria-label="Filter by 24-hour move"
            data-active={filtered}
            value={move}
            onChange={(event) => setMove(event.target.value)}
          >
            {options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        <div className={s.switches}>
          {!list && (
            <div className={"seg " + s.segment} role="group" aria-label="Tile area">
              {(["Volume", "Equal"] as const).map((option) => (
                <button
                  key={option}
                  ref={option === "Equal" ? equalSize : undefined}
                  aria-pressed={sizing === option}
                  onClick={() => setSizing(option)}
                >
                  {option === "Volume" ? "24h volume" : "Equal size"}
                </button>
              ))}
            </div>
          )}
          <div className={"seg " + s.segment} role="group" aria-label="View">
            <button
              title="Map view"
              aria-label="Map view"
              aria-pressed={!list}
              onClick={() => setList(false)}
            >
              <LayoutGrid size={15} />
            </button>
            <button
              title="List view"
              ref={listButton}
              aria-label="List view"
              aria-pressed={list}
              onClick={() => setList(true)}
            >
              <List size={16} />
            </button>
          </div>
        </div>
      </div>
      {rows.length ? (
        <>
          {(filtered || missing > 0 || zeroVolume > 0) && (
            <div className={s.coverage}>
              <span role="status">
                {rows.length} of {total} {total === 1 ? "market" : "markets"} shown
                {missing > 0 && <> · {missing} without recent prices</>}
                {zeroVolume > 0 && <> · {zeroVolume} with zero volume</>}
              </span>
              {actions}
            </div>
          )}
          <Summary rows={rows} select={select} />
          {list ? (
            <MarketList rows={rows} select={select} />
          ) : (
            <>
              {rows.length > 60 && (
                <button type="button" className={s.smallMap} onClick={() => {
                  setList(true);
                  listButton.current?.focus();
                }}>Use list view to read small tiles</button>
              )}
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
        <div role="status" className={"empty " + s.empty + (status==="connecting"?" fetch-progress":"")}>
          {scope === "Watchlist" && !saved ? (
            <span>
              Star a coin in the{" "}
              <Link href="/overview" className="link">
                overview
              </Link>{" "}
              to see it here.
            </span>
          ) : zeroVolume > 0 ? (
            <span>All matching markets have zero 24h volume.</span>
          ) : selection.length ? (
            <span>No markets in this selection match the 24h move.</span>
          ) : status === "offline" ? (
            "No recent prices. Reconnect the market feed to update this view."
          ) : !now || !tickers.length || status === "connecting" ? (
            "Waiting for spot prices…"
          ) : scope === "Watchlist" ? (
            "No recent prices for your saved markets."
          ) : (
            "No recent prices for this selection."
          )}
          {missing > 0 && selection.length > 0 && (
            <span>
              {missing} of {saved} saved markets without recent prices.
            </span>
          )}
          {actions}
        </div>
      )}
    </section>
  );
});
