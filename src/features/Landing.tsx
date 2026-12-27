"use client";
import { useEffect, useState, useRef } from "react";
import { preload } from "react-dom";
import {rememberFeatured} from "@/lib/marketSocket";
import { featuredStream } from "./landingFeed";
import { LoadingPulse } from "./Loading";
import { Menu, X, ArrowUpRight, ArrowRight } from "lucide-react";
import Link from "./IntentLink";
import { useRouter } from "next/navigation";
import { Coin, Spark, Delta } from "./Prices";
import { initialSnapshot, spotRange, spotSymbols, startMarketStrip } from "./marketStrip";
import { coinNames } from "@/lib/sections";
import { price, short, clock } from "@/lib/format";
import s from "@/app/landing.module.css";
import menuStyles from "./headerMenu.module.css";

export function HeaderMenu() {
  const ref = useRef<HTMLDetailsElement>(null);
  const router = useRouter();

  useEffect(() => {
    // Older Supabase links still return to the registered site root.
    function redirect() {
      const { search, hash } = window.location;
      const params = new URLSearchParams(search);
      const fragment = new URLSearchParams(hash.slice(1));
      const failed = ["error", "error_code", "error_description"].some(
        (key) => params.has(key) || fragment.has(key),
      );
      if (failed) {
        router.replace("/login?error=invalid_link");
      } else if (params.has("code") || fragment.has("access_token")) {
        router.replace("/login" + search + hash);
      }
    }
    redirect();
    window.addEventListener("hashchange", redirect);
    return () => window.removeEventListener("hashchange", redirect);
  }, [router]);

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const leave = (event: Event) => {
      if (menu.open && !event.composedPath().includes(menu)) menu.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (!menu.open || event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      menu.open = false;
      menu.querySelector("summary")?.focus({ preventScroll: true });
    };
    const resize = () => {
      if (menu.open && !menu.getClientRects().length) menu.open = false;
    };
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener("pointerdown", leave, { capture: true, signal });
    document.addEventListener("click", leave, { capture: true, signal });
    document.addEventListener("focusin", leave, { capture: true, signal });
    document.addEventListener("keydown", escape, { signal });
    window.addEventListener("resize", resize, { signal });
    return () => controller.abort();
  }, []);

  return (
    <details
      ref={ref}
      className={[s.details, menuStyles.menu].join(" ")}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const menu = event.currentTarget;
        const { key } = event;
        const jump = menu.open && (key === "Home" || key === "End");
        if (key !== "ArrowDown" && key !== "ArrowUp" && !jump) return;
        event.preventDefault();
        menu.open = true;
        const links = Array.from(menu.querySelectorAll("a"));
        const index = links.findIndex((link) => link === event.target);
        if (key === "Home" || (key === "ArrowDown" && index === links.length - 1)) {
          links[0].focus();
        } else if (key === "End" || (key === "ArrowUp" && index <= 0)) {
          links[links.length - 1].focus();
        } else {
          links[index + (key === "ArrowDown" ? 1 : -1)].focus();
        }
      }}
    >
      <summary aria-label="Navigation menu">
        <Menu size={21} aria-hidden="true" />
        <X size={21} aria-hidden="true" />
      </summary>
      <div
        role="navigation"
        aria-label="Main navigation"
        onClick={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.target instanceof Element && event.target.closest("a") && ref.current) {
            ref.current.open = false;
          }
        }}
      >
        <Link href="/overview">Markets</Link>
        <Link href="/signal">Signal</Link>
        <Link href="/scalp-radar">Scalp radar</Link>
        <a href="#features">Trading tools</a>
        <a href="#leaderboard">Leaderboard</a>
        <Link href="/news">News</Link>
        <Link href="/login">Log in</Link>
      </div>
    </details>
  );
}

export function MarketStrip() {
  preload("/api/markets?kind=featured",{as:"fetch",crossOrigin:"anonymous"});
  const [selected, setSelected] = useState(spotSymbols[0]);
  const [{ quotes, lines, updating, offline }, setSnapshot] = useState(initialSnapshot);
  const refresh = useRef<(() => void) | null>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    const feed = startMarketStrip(next=>{
      rememberFeatured(next.quotes);
      setSnapshot(next);
    },{live:featuredStream});
    refresh.current = feed.refresh;
    return () => {
      refresh.current = null;
      feed.stop();
    };
  }, []);

  const current = quotes.find((q) => q.symbol === selected);
  const range = spotRange(current);
  const chart = current && (!current.source || current.source==="Binance") ? lines?.[selected]:undefined;
  const line = chart?.prices;
  const status = current
    ? (current.source ?? "Binance") + " · " + selected + " · " + clock(current.asOf) + " UTC"
    : offline
      ? "Offline"
      : updating
        ? "Updating…"
        : quotes.length
          ? selected + " unavailable"
          : "Prices unavailable";
  return (
    <section className={s.markets} aria-label="Market snapshot">
      <div className={s.wrap}>
        <div className={s.stripHead}>
          <h2>Spot markets</h2>
          <span role="status" aria-live={current ? "off" : "polite"}>
            <i data-status={current ? "recent" : updating ? "waiting" : "offline"} />
            {status}
            {!current && !updating && !offline && (
              <button type="button" className="link min-h-8 px-1" onClick={() => refresh.current?.()}>
                Retry
              </button>
            )}
          </span>
          <Link href="/overview">
            All markets <ArrowRight size={16} />
          </Link>
        </div>
        <div className={s.board}>
          <div className={s.quotes} role="group" aria-label="Choose a market to preview">
            <div className={s.columns}>
              <span>Asset</span>
              <span>Price · USDT</span>
              <span>24h change</span>
              <span>24h volume</span>
            </div>
            {spotSymbols.map((symbol, index) => {
              const q = quotes.find((t) => t.symbol === symbol);
              const name = coinNames[symbol] === symbol ? symbol : coinNames[symbol] + " " + symbol;
              const label = q
                ? `${price(q.price)} USDT, 24h change ${q.change.toFixed(2)}%, 24h volume ${short(q.volume)} USDT`
                : updating
                  ? "loading"
                  : "price unavailable";
              return (
                <button
                  key={symbol}
                  ref={(button) => {
                    rows.current[index] = button;
                  }}
                  type="button"
                  className={s.quote}
                  aria-pressed={selected === symbol}
                  aria-controls="spot-chart"
                  aria-label={name + ", " + label}
                  onClick={() => setSelected(symbol)}
                  onKeyDown={(event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const target = {
                      ArrowUp: Math.max(0, index - 1),
                      ArrowDown: Math.min(spotSymbols.length - 1, index + 1),
                      Home: 0,
                      End: spotSymbols.length - 1,
                    }[event.key];
                    if (typeof target !== "number") return;
                    event.preventDefault();
                    rows.current[target]?.focus();
                    setSelected(spotSymbols[target]);
                  }}
                >
                  <span>
                    <Coin symbol={symbol} size={29} />
                    <b>{coinNames[symbol]}</b>
                    {q?.source && q.source!=="Binance" ? <small className="quote-venue">{q.source}</small> : coinNames[symbol] !== symbol && <small>{symbol}</small>}
                  </span>
                  <strong>{q ? price(q.price) : updating ? <span className="price-placeholder" /> : "—"}</strong>
                  <span>{q ? <Delta value={q.change} /> : "—"}</span>
                  <span>{q ? short(q.volume) : "—"}</span>
                </button>
              );
            })}
          </div>
          <div className={s.instrument} id="spot-chart">
            <div className={s.chartHead}>
              <h3 aria-live="polite" aria-atomic="true">
                {selected}/USDT{" "}
                <span className="inline-block whitespace-nowrap">
                  {chart ? "24h to " + clock(chart.endTime).slice(0, 5) + " UTC" : "24h"}
                </span>
              </h3>
              <Link
                className="shrink-0"
                href={"/overview?market=" + selected}
                aria-label={"Open chart for " + selected + "/USDT"}
              >
                Open chart <ArrowUpRight size={15} />
              </Link>
            </div>
            <div
              className={s.plot}
              role={line ? "img" : undefined}
              aria-label={
                line
                  ? `${selected} hourly prices from ${price(line[0])} to ${price(line[line.length - 1])} USDT`
                  : undefined
              }
            >
              {line ? (
                <Spark data={line} down={line[line.length - 1] < line[0]} />
              ) : (
                <span role="status">
                  {offline ? (
                    "Prices will refresh when you reconnect"
                  ) : !current ? (
                    updating ? (
                      <LoadingPulse label="Loading prices" />
                    ) : (
                      "No recent " + selected + " price"
                    )
                  ) : current.source && current.source!=="Binance" ? (
                    current.source+" spot quote · Open chart for this feed"
                  ) : !lines ? (
                    <LoadingPulse label="Loading chart" />
                  ) : (
                    <>
                      Chart unavailable{" "}
                      <button
                        type="button"
                        className="link min-h-8 px-1"
                        onClick={() => refresh.current?.()}
                      >
                        Retry
                      </button>
                    </>
                  )}
                </span>
              )}
            </div>
            <div className={s.range}>
              <span>
                Low <b>{range ? price(range.low) : "—"}</b>
              </span>
              <div>
                {range && range.high > range.low && (
                  <i
                    style={{ left: (100 * (range.price - range.low)) / (range.high - range.low) + "%" }}
                  />
                )}
              </div>
              <span>
                High <b>{range ? price(range.high) : "—"}</b>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
