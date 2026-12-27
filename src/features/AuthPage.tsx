"use client";

import { useEffect, useState } from "react";
import Link from "./IntentLink";
import { useRouter } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { clock, price } from "@/lib/format";
import type { Candle } from "@/lib/market";
import Brand from "./Brand";
import { Coin, Delta } from "./Prices";
import ThemeSwitch from "./ThemeSwitch";
import { AccountPanel, SignOut, unfinishedSignIn, useWatchlist } from "./WatchAccount";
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

const hourMs = 3_600_000;
const previewMessages = {
  loading: "Loading the last 24 hours of Bitcoin prices…",
  offline: "You’re offline. Prices will refresh when you reconnect.",
  failed: "Bitcoin prices are unavailable. Retrying in a minute.",
};

// Login and signup share one public snapshot, valid only until the next hourly close.
type Snapshot = { hour: number; bars: Candle[] };
let cachedPreview: Snapshot | undefined;

function MarketPreview({ enabled }: { enabled: boolean }) {
  const [preview, setPreview] = useState<Candle[] | keyof typeof previewMessages>("loading");
  useEffect(() => {
    if (!enabled) return;
    const desktop = window.matchMedia("(min-width: 901px)");
    let request: AbortController | undefined;
    let timer: number | undefined;
    let disposed = false;

    function pause() {
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    }

    function show({ bars, hour }: Snapshot) {
      setPreview(bars);
      timer = window.setTimeout(load, (hour + 1) * hourMs + 5000 - Date.now());
    }

    async function load() {
      if (disposed) return;
      if (!desktop.matches || document.hidden || navigator.onLine === false) {
        pause();
        if (navigator.onLine === false) setPreview("offline");
        return;
      }
      if (request) return;
      window.clearTimeout(timer);
      if (cachedPreview?.hour === Math.floor(Date.now() / hourMs)) return show(cachedPreview);

      const controller = new AbortController();
      request = controller;
      setPreview("loading");
      try {
        const res = await fetch("/api/markets?kind=candles&symbol=BTC&interval=60&limit=120", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          priority: "low",
          referrerPolicy: "no-referrer",
        });
        if (!res.ok) throw Error();
        const data: { symbol: string; interval: number; candles: Candle[] } = await res.json();
        if (controller.signal.aborted) return;
        const bars = data.candles.filter((bar) => bar.closed === true).slice(-24);
        const hour = Math.floor(Date.now() / hourMs);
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
        cachedPreview = { hour, bars };
        show(cachedPreview);
      } catch {
        if (controller.signal.aborted) return;
        setPreview("failed");
        timer = window.setTimeout(load, 60_000);
      } finally {
        if (request === controller) request = undefined;
      }
    }

    document.addEventListener("visibilitychange", load);
    desktop.addEventListener("change", load);
    window.addEventListener("online", load);
    window.addEventListener("offline", load);
    queueMicrotask(load);
    return () => {
      disposed = true;
      pause();
      document.removeEventListener("visibilitychange", load);
      desktop.removeEventListener("change", load);
      window.removeEventListener("online", load);
      window.removeEventListener("offline", load);
    };
  }, [enabled]);
  return (
    <aside className={s.market} aria-label="Market snapshot">
      <div className={s.marketBody}>
        <div className={s.marketTitle}>
          <Coin symbol="BTC" size={32} />
          <h2>BTC / USDT</h2>
          <span>1h candles</span>
        </div>
        {Array.isArray(preview) ? (
          <BitcoinChart candles={preview} />
        ) : (
          <p className={s.message} role="status">
            {previewMessages[preview]}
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
  const identity = account.userId ?? account.agreementFor;
  const [review, setReview] = useState<{ id: string; failed: boolean }>();
  const checked = !!identity && review?.id === identity;
  const blocked = checked && review.failed;
  useEffect(() => {
    if (!account.ready || !identity || blocked) return;
    // A cancelled Google login can leave another account signed in.
    // Avoid silently opening that account or accepting terms on its behalf.
    if (unfinishedSignIn()) {
      const timer = window.setTimeout(() => {
        window.history.replaceState(window.history.state, "", window.location.pathname);
        setReview({ id: identity, failed: true });
      }, 0);
      return () => window.clearTimeout(timer);
    }
    if (authenticated) {
      router.replace("/overview");
      return;
    }
    if (checked) return;
    const timer = window.setTimeout(() => setReview({ id: identity, failed: false }), 0);
    return () => window.clearTimeout(timer);
  }, [account.ready, authenticated, identity, checked, blocked, router]);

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
            {blocked
              ? "Check your account"
              : account.pendingAgreement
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
          {blocked ? (
            <>
              <p role="alert">Google sign-in didn’t finish. Your existing session is still active.</p>
              <button
                type="button"
                className="primary"
                onClick={() => setReview({ id: identity, failed: false })}
              >
                Continue with current account
              </button>
              <SignOut owner={account.userId ?? undefined} />
            </>
          ) : authenticated ? (
            <p role="status">Opening your workspace…</p>
          ) : account.pendingAgreement && !checked ? (
            <p role="status">Checking your session…</p>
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
        <MarketPreview enabled={account.ready && !authenticated} />
      </div>
      <footer className={s.footer}>
        <Link href="/privacy">Privacy policy</Link>
        <Link href="/overview">Browse markets as a guest</Link>
      </footer>
    </main>
  );
}
