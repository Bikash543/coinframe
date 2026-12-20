"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { clock, price } from "@/lib/format";
import type { Candle } from "@/lib/market";
import Brand from "./Brand";
import { Coin, Delta } from "./Prices";
import ThemeSwitch from "./ThemeSwitch";
import { AccountPanel, useWatchlist } from "./WatchAccount";
import s from "./authPage.module.css";

function BitcoinChart({ candles }: { candles: Candle[] }) {
  const high = Math.max(...candles.map((bar) => bar.high));
  const low = Math.min(...candles.map((bar) => bar.low));
  const last = candles[candles.length - 1];
  const change = (last.close / candles[0].open - 1) * 100;
  const y = (value: number) => (high === low ? 100 : 190 - ((value - low) / (high - low)) * 180);
  const end = (last.time + 3600) * 1000;
  return (
    <>
      <div className={s.quote}>
        <strong>{price(last.close)}</strong>
        <Delta value={change} />
        <span>24h</span>
      </div>
      <svg className={s.chart} viewBox="0 0 480 200" aria-hidden="true">
        {[10, 55, 100, 145, 190].map((row) => (
          <path key={row} d={"M0 " + row + "h480"} stroke="currentColor" />
        ))}
        {candles.map((bar, i) => {
          const color = bar.close < bar.open ? "var(--red)" : "var(--green)";
          const x = 10 + i * 20;
          return (
            <g key={bar.time}>
              <line x1={x} x2={x} y1={y(bar.high)} y2={y(bar.low)} stroke={color} strokeWidth="1.6" />
              <rect
                x={x - 6}
                width="12"
                y={y(Math.max(bar.open, bar.close))}
                height={Math.max(1.5, Math.abs(y(bar.close) - y(bar.open)))}
                fill={color}
              />
            </g>
          );
        })}
      </svg>
      <dl className={s.stats}>
        <div>
          <dt>24h low</dt>
          <dd>{price(low)}</dd>
        </div>
        <div>
          <dt>24h high</dt>
          <dd>{price(high)}</dd>
        </div>
        <div>
          <dt>Last close</dt>
          <dd>
            <time dateTime={new Date(end).toISOString()}>{clock(end).slice(0, 5)} UTC</time>
          </dd>
        </div>
      </dl>
    </>
  );
}

function MarketPreview() {
  const [candles, setCandles] = useState<Candle[] | null>(null);
  useEffect(() => {
    // Refresh this optional preview at the next UTC close, independently of authentication.
    const desktop = window.matchMedia("(min-width: 901px)");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let latest = 0;
    let busy = false;
    async function load() {
      if (!desktop.matches || document.hidden || controller.signal.aborted || busy) return;
      const close = Math.floor(Date.now() / 3600000) * 3600000;
      if (latest === close) return;
      busy = true;
      clearTimeout(timer);
      try {
        const res = await fetch("/api/markets?kind=candles&symbol=BTC&interval=60&limit=120", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          referrerPolicy: "no-referrer",
        });
        if (!res.ok) throw Error();
        const data: { symbol: string; interval: number; candles: Candle[] } = await res.json();
        const bars = data.candles.filter((bar) => bar.closed).slice(-24);
        const hour = Math.floor(Date.now() / 3600000);
        if (
          data.symbol !== "BTC" ||
          data.interval !== 60 ||
          bars.length !== 24 ||
          bars.some(
            (bar, i) =>
              bar.time !== (hour - 24 + i) * 3600 ||
              ![bar.open, bar.close, bar.low, bar.high].every(
                (value) => Number.isFinite(value) && value > 0,
              ) ||
              bar.high < Math.max(bar.open, bar.close) ||
              bar.low > Math.min(bar.open, bar.close),
          )
        )
          throw Error();
        latest = hour * 3600000;
        if (!controller.signal.aborted) setCandles(bars);
      } catch {
        if (!controller.signal.aborted) setCandles([]);
      } finally {
        busy = false;
        if (!controller.signal.aborted)
          timer = setTimeout(
            load,
            latest >= close ? Math.max(5000, latest + 3605000 - Date.now()) : 60000,
          );
      }
    }
    document.addEventListener("visibilitychange", load);
    desktop.addEventListener("change", load);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
      desktop.removeEventListener("change", load);
    };
  }, []);
  return (
    <aside className={s.market} aria-label="Market snapshot">
      <div className={s.marketBody}>
        <div className={s.marketTitle}>
          <Coin symbol="BTC" size={32} />
          <h2>BTC / USDT</h2>
          <span>1h candles</span>
        </div>
        {candles?.length ? (
          <BitcoinChart candles={candles} />
        ) : (
          <p className={s.message}>
            {candles ? "Bitcoin prices are unavailable right now." : "Loading Bitcoin prices…"}
          </p>
        )}
        <Link className={s.browse} href="/overview?market=BTC">
          View market <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </aside>
  );
}

export default function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { account } = useWatchlist();
  const router = useRouter();
  const authenticated = account.ready && !!account.userId;
  const signup = mode === "signup";
  useEffect(() => {
    if (authenticated) router.replace("/overview");
  }, [authenticated, router]);

  return (
    <main className={s.page}>
      <header className={s.header}>
        <Brand />
        <Link href="/">Back to home</Link>
        <ThemeSwitch />
      </header>
      <div className={s.body}>
        <section className={s.form} aria-labelledby="account-heading">
          <h1 id="account-heading">
            {account.pendingAgreement
              ? "Review the risks"
              : signup
                ? "Create your account"
                : "Log in to Coinframe"}
          </h1>
          {!authenticated && !account.pendingAgreement && signup && (
            <p className={s.intro}>
              Sync your watchlist, test strategies and trade with virtual funds for free.
            </p>
          )}
          {authenticated ? (
            <p role="status">Opening your workspace…</p>
          ) : (
            <>
              <AccountPanel account={account} initialMode={mode} standalone />
              {!account.pendingAgreement && (
                <p className={s.switchMode}>
                  {signup ? "Already have an account?" : "New to Coinframe?"}{" "}
                  <Link href={signup ? "/login" : "/signup"}>
                    {signup ? "Log in" : "Create an account"}
                  </Link>
                </p>
              )}
            </>
          )}
        </section>
        <MarketPreview />
      </div>
      <footer className={s.footer}>
        <Link href="/privacy">Privacy policy</Link>
        <Link href="/overview">Browse markets as a guest</Link>
      </footer>
    </main>
  );
}
