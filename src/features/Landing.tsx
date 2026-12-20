"use client";
import { useEffect, useState, useRef } from "react";
import { Menu, X, ArrowUpRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Coin, Spark, Delta } from "./Prices";
import { freshQuotes } from "./marketTiles";
import type { Ticker } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short, clock } from "@/lib/format";
import s from "@/app/landing.module.css";

export function HeaderMenu() {
  const ref = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  useEffect(() => {
    // Older Supabase links still return to the registered site root.
    const { search, hash } = window.location;
    const params = new URLSearchParams(search);
    const fragment = new URLSearchParams(hash.slice(1));
    if (
      params.has("error_description") ||
      params.has("error_code") ||
      params.has("error") ||
      fragment.has("error") ||
      fragment.has("error_code")
    ) {
      router.replace("/login?error=invalid_link");
    } else if (params.has("code") || fragment.has("access_token")) {
      router.replace("/login" + search + hash);
    }
    function leave(e: Event) {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false;
    }
    document.addEventListener("pointerdown", leave);
    document.addEventListener("focusin", leave);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("focusin", leave);
    };
  }, [router]);
  return (
    <details
      ref={ref}
      className={s.details}
      onKeyDown={(e) => {
        if (e.key === "Escape" && ref.current) {
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label="Navigation menu">
        <Menu size={21} />
        <X size={21} />
      </summary>
      <div
        onClick={() => {
          if (ref.current) ref.current.open = false;
        }}
      >
        <Link href="/overview">Markets</Link>
        <Link href="/signal">Signal</Link>
        <a href="#features">Trading tools</a>
        <Link href="/news">News</Link>
        <Link href="/login">Log in</Link>
      </div>
    </details>
  );
}

const symbols = ["BTC", "ETH", "SOL", "XRP"];
export function MarketStrip() {
  const [selected, setSelected] = useState(symbols[0]);
  const [attempt, retry] = useState(0);
  const [now, setNow] = useState(0);
  const [quotes, setQuotes] = useState<Ticker[]>([]);
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const [state, setState] = useState<"waiting" | "recent" | "offline">("waiting");
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    let nextSparks = 0;
    async function update() {
      if (document.hidden || pending || abort.signal.aborted) return;
      pending = true;
      const options = { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]) };
      if (Date.now() >= nextSparks) {
        nextSparks = Date.now() + 120000;
        void fetch("/api/markets/sparks", options)
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (!abort.signal.aborted) setSparks(data?.sparks ?? {});
          })
          .catch(() => {
            if (!abort.signal.aborted) setSparks({});
          });
      }
      try {
        const res = await fetch("/api/markets?kind=featured", options);
        if (!res.ok) throw Error();
        const { tickers }: { tickers: Ticker[] } = await res.json();
        const updated = Date.now();
        const market = freshQuotes(tickers, updated).filter((t) => symbols.includes(t.symbol));
        if (!abort.signal.aborted) setNow(updated);
        if (!market.length) throw Error();
        if (!abort.signal.aborted) {
          setQuotes(market);
          setState("recent");
        }
      } catch {
        if (!abort.signal.aborted) {
          setQuotes([]);
          setState("offline");
        }
      } finally {
        pending = false;
        if (!abort.signal.aborted) timer = setTimeout(update, 20000);
      }
    }
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) {
        setNow(Date.now());
        nextSparks = 0;
        void update();
      }
    };
    const expire = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 5000);
    timer = setTimeout(update, 0);
    document.addEventListener("visibilitychange", resume);
    return () => {
      abort.abort();
      clearInterval(expire);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [attempt]);
  const recent = freshQuotes(quotes, now);
  const current = recent.find((t) => t.symbol === selected);
  const line =
    Array.isArray(sparks[selected]) && sparks[selected].every((p) => Number.isFinite(p) && p > 0)
      ? sparks[selected]
      : undefined;
  const latest = recent.length ? Math.max(...recent.map((q) => q.asOf)) : null;
  const unavailable = state !== "waiting" && !recent.length;
  const range =
    current && current.high >= current.price && current.low <= current.price && current.low > 0
      ? current
      : null;
  return (
    <section className={s.markets} aria-label="Market snapshot">
      <div className={s.wrap}>
        <div className={s.stripHead}>
          <h2>Spot markets</h2>
          <span role="status">
            <i data-status={unavailable ? "offline" : state} />
            {unavailable ? "Prices unavailable" : latest ? clock(latest) + " UTC" : "Updating…"}
            {unavailable && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setState("waiting");
                  retry(attempt + 1);
                }}
              >
                Retry
              </button>
            )}
          </span>
          <Link href="/overview">
            All markets <ArrowRight size={16} />
          </Link>
        </div>
        <div className={s.board}>
          <div className={s.quotes}>
            <div className={s.columns}>
              <span>Asset</span>
              <span>Price · USDT</span>
              <span>24h change</span>
              <span>24h volume</span>
            </div>
            {symbols.map((symbol) => {
              const q = recent.find((t) => t.symbol === symbol);
              return (
                <button
                  key={symbol}
                  className={s.quote}
                  aria-pressed={selected === symbol}
                  aria-controls="spot-chart"
                  onClick={() => setSelected(symbol)}
                >
                  <span>
                    <Coin symbol={symbol} size={29} />
                    <b>{coinNames[symbol]}</b>
                    {coinNames[symbol] !== symbol && <small>{symbol}</small>}
                  </span>
                  <strong>{q ? price(q.price) : "—"}</strong>
                  <span>{q ? <Delta value={q.change} /> : "—"}</span>
                  <span>{q && Number.isFinite(q.volume) ? short(q.volume) : "—"}</span>
                </button>
              );
            })}
          </div>
          <div className={s.instrument} id="spot-chart">
            <div className={s.chartHead}>
              <h3 aria-live="polite">
                {selected}/USDT <span>24h</span>
              </h3>
              <Link href={"/overview?market=" + selected} aria-label={"Open " + selected + " market"}>
                Open chart <ArrowUpRight size={15} />
              </Link>
            </div>
            <div className={s.plot}>
              {current && line && line.length > 1 ? (
                <Spark data={line} down={line[line.length - 1] < line[0]} />
              ) : (
                <span>
                  {state === "waiting"
                    ? "Loading prices…"
                    : current
                      ? "Chart unavailable"
                      : "No recent " + selected + " price"}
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
