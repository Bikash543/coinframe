"use client";
import { useEffect, useState, useRef } from "react";
import { Menu, X, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Coin, Spark, Delta } from "./Prices";
import type { Ticker } from "@/lib/market";
import { price } from "@/lib/format";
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
        <a href="#features">Features</a>
        <Link href="/news">News</Link>
        <Link href="/login">Log in</Link>
      </div>
    </details>
  );
}

const symbols = ["BTC", "ETH", "SOL", "XRP"];
export function MarketStrip() {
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
            if (data?.sparks && !abort.signal.aborted) setSparks(data.sparks);
          })
          .catch(() => {});
      }
      try {
        const res = await fetch("/api/markets?kind=featured", options);
        if (!res.ok) throw Error();
        const { tickers }: { tickers: Ticker[] } = await res.json();
        const market = tickers.filter(
          (t) =>
            symbols.includes(t.symbol) &&
            Date.now() - t.asOf < 90000 &&
            t.asOf < Date.now() + 5000 &&
            t.price > 0 &&
            Number.isFinite(t.change),
        );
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
      void update();
    };
    timer = setTimeout(update, 0);
    document.addEventListener("visibilitychange", resume);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  return (
    <section className={s.markets} aria-label="Market snapshot">
      <div className={s.wrap}>
        <div className={s.stripHead}>
          <span>
            <i data-status={state} />
            {state === "offline" ? "Prices unavailable" : "Market snapshot"} <small>24h</small>
          </span>
          <Link href="/overview">
            All markets <ArrowUpRight size={15} />
          </Link>
        </div>
        <div className={s.quotes}>
          {symbols.map((symbol) => {
            const q = quotes.find((t) => t.symbol === symbol);
            return (
              <Link
                key={symbol}
                className={s.quote}
                href={"/overview?market=" + symbol}
                aria-label={"Open " + symbol + " market"}
              >
                <div>
                  <Coin symbol={symbol} size={24} />
                  <b>
                    {symbol}
                    <span>/USDT</span>
                  </b>
                </div>
                <div>
                  <strong>{q ? "$" + price(q.price) : "—"}</strong>
                  {q && <Delta value={q.change} />}
                </div>
                {q && <Spark data={sparks[symbol]} down={q.change < 0} />}
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
