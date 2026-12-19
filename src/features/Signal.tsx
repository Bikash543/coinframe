"use client";
import { useEffect, useState, memo } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  RefreshCw,
  Star,
} from "lucide-react";
import Link from "next/link";
import { analyze } from "./signals";
import { Coin, Delta } from "./Prices";
import { venue, type Ticker, type Candle } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short, clock } from "@/lib/format";
import type { dominance, openInterest } from "@/lib/signalSources";

const periods = [5, 15, 60] as const;
type Period = (typeof periods)[number];
type Context = {
  symbol: string;
  oi: Awaited<ReturnType<typeof openInterest>>;
  dominance: Awaited<ReturnType<typeof dominance>>;
};
type Snapshot = { btc: number; usdt: number; asOf: number };
type AnalysisData = { context: Context | null; bars: Candle[][]; now: number; samples: Snapshot[] };
const historyKey = "coinframe.dominance.v1";

function saveSnapshot(latest: Snapshot | null): Snapshot[] {
  if (!latest) return [];
  try {
    const old: Snapshot[] = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    const samples = [
      ...old.filter(
        (x) =>
          Number.isFinite(x.btc) &&
          Number.isFinite(x.usdt) &&
          x.asOf < latest.asOf &&
          latest.asOf - x.asOf < 75 * 60000,
      ),
      { asOf: latest.asOf, btc: latest.btc, usdt: latest.usdt },
    ].slice(-100);
    localStorage.setItem(historyKey, JSON.stringify(samples));
    return samples;
  } catch {
    return [latest];
  }
}

// Compare only distinct, near-matching samples. Never use the current snapshot as history.
function dominanceDelta(samples: Snapshot[], minutes: Period) {
  const end = samples.at(-1);
  if (!end) return null;
  const target = end.asOf - minutes * 60000;
  const prior = samples
    .filter((x) => x.asOf !== end.asOf && Math.abs(x.asOf - target) <= 90000)
    .sort((a, b) => Math.abs(a.asOf - target) - Math.abs(b.asOf - target))[0];
  return prior ? { btc: end.btc - prior.btc, usdt: end.usdt - prior.usdt } : null;
}
async function get<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      cache: "no-store",
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function useSignal(symbol: string) {
  const [state, setState] = useState<AnalysisData>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (document.hidden) {
        timer = setTimeout(load, 10000);
        return;
      }
      setBusy(true);
      const started = Date.now();
      const [context, ...history] = await Promise.all([
        get<Context>("/api/signals?symbol=" + symbol, signal),
        ...periods.map((n) =>
          get<{ candles: Candle[] }>(
            "/api/markets?kind=candles&limit=120&symbol=" + symbol + "&interval=" + n,
            signal,
          ),
        ),
      ]);
      if (signal.aborted) return;
      const now = Date.now();
      if (Math.floor(now / 300000) !== Math.floor(started / 300000)) {
        timer = setTimeout(load, 3000);
        return;
      }
      const samples = saveSnapshot(context?.dominance ?? null);
      setState({ context, bars: history.map((entry) => entry?.candles ?? []), now, samples });
      setBusy(false);
      timer = setTimeout(load, Math.min(30000, 300000 - (now % 300000) + 4000));
    }
    function resume() {
      if (!document.hidden) {
        clearTimeout(timer);
        setRefresh((n) => n + 1);
      }
    }
    document.addEventListener("visibilitychange", resume);
    timer = setTimeout(load, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [symbol, refresh]);
  return { state, busy, refresh: () => setRefresh((n) => n + 1) };
}

function signed(n: number) {
  return (n > 0 ? "+" : "") + n.toFixed(3) + " pp";
}
function metric(n: number | null, format: (x: number) => string) {
  return n === null ? "—" : format(n);
}

const Conditions = memo(function Conditions({
  symbol,
  view,
}: {
  symbol: string;
  view: (m: number) => void;
}) {
  const { state: sample, busy, refresh } = useSignal(symbol);
  // Invalidate the previous analysis at the next close, including after a sleeping tab wakes up.
  const [boundary, setBoundary] = useState(0);
  useEffect(() => {
    const check = () => setBoundary(Math.floor(Date.now() / 300000) * 300000);
    const timer = setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const state = sample && sample.now >= boundary ? sample : undefined;
  const oi = state?.context?.oi;
  const share = state?.context?.dominance;
  const missing = state ? "Unavailable" : "Loading…";
  return (
    <>
      <div className="context-grid">
        <section className="panel insight">
          <span className="insight-label">
            Open interest <small>Perpetual</small>
          </span>
          <strong>
            {oi ? (oi.valueUsd ? "$" + short(oi.valueUsd) : short(oi.value) + " contracts") : missing}
          </strong>
          <span>
            {oi ? (
              <>
                <a target="_blank" rel="noreferrer" href={oi.sourceUrl}>
                  Gate · {oi.contract}
                </a>{" "}
                · {clock(oi.asOf)} UTC
              </>
            ) : state ? (
              "No verified contract data"
            ) : (
              "Checking Gate contracts"
            )}
          </span>
        </section>
        {(["btc", "usdt"] as const).map((asset) => (
          <section key={asset} className="panel insight">
            <span className="insight-label">
              {asset.toUpperCase()} dominance <small>Global</small>
            </span>
            <strong>{share ? share[asset].toFixed(2) + "%" : missing}</strong>
            <span>
              {share ? (
                <>
                  <a href={share.sourceUrl} target="_blank" rel="noreferrer">
                    CoinLore
                  </a>{" "}
                  · {clock(asset === "btc" ? share.btcAsOf : share.usdtAsOf)} UTC
                </>
              ) : (
                "Share of total crypto market cap"
              )}
            </span>
          </section>
        ))}
      </div>
      <div className="condition-heading">
        <h2>Timeframe analysis</h2>
        <button className="control" disabled={busy} onClick={refresh}>
          <RefreshCw size={14} />
          {busy ? "Checking…" : "Refresh"}
        </button>
      </div>
      <div className="context-grid">
        {periods.map((m, i) => {
          const end = state ? Math.floor(state.now / (m * 60000)) * m * 60000 : 0;
          const change = oi?.closedAt[m] === end ? oi.change[m] : null;
          const result = state ? analyze(state.bars[i], m, change, state.now) : null;
          const trend = dominanceDelta(state?.samples ?? [], m);
          const tag = result?.state ?? "Loading…";
          const positive = tag === "Long bias",
            negative = tag === "Short bias";
          return (
            <section key={m} className="panel condition">
              <div className="condition-title">
                <h3>{m === 60 ? "1 hour" : m + " minutes"}</h3>
                <span
                  className={"outcome " + (positive ? "positive" : negative ? "negative" : "pending")}
                >
                  {positive ? <ArrowUpRight size={14} /> : negative ? <ArrowDownRight size={14} /> : null}
                  {tag}
                </span>
              </div>
              <small>
                {result?.closedAt
                  ? "Closed " + clock(result.closedAt) + " UTC"
                  : "Completed candles only"}
              </small>
              <dl>
                <div>
                  <dt>Price change</dt>
                  <dd>{result?.priceChange != null ? <Delta value={result.priceChange} /> : "—"}</dd>
                </div>
                <div>
                  <dt>Open interest</dt>
                  <dd>{change != null ? <Delta value={change} /> : "—"}</dd>
                </div>
                <div>
                  <dt>RSI (14)</dt>
                  <dd>{metric(result?.rsi ?? null, (n) => n.toFixed(1))}</dd>
                </div>
                <div>
                  <dt>Relative volume</dt>
                  <dd>{metric(result?.volumeRatio ?? null, (n) => n.toFixed(2) + "×")}</dd>
                </div>
                <div>
                  <dt>EMA 9</dt>
                  <dd>{metric(result?.emaFast ?? null, price)}</dd>
                </div>
                <div>
                  <dt>EMA 21</dt>
                  <dd>{metric(result?.emaSlow ?? null, price)}</dd>
                </div>
                {trend ? (
                  <>
                    <div>
                      <dt>BTC dominance</dt>
                      <dd>{signed(trend.btc)}</dd>
                    </div>
                    <div>
                      <dt>USDT dominance</dt>
                      <dd>{signed(trend.usdt)}</dd>
                    </div>
                  </>
                ) : null}
              </dl>
              <p>{result?.reason ?? "Checking completed candles and matching open interest…"}</p>
              <button className="link" onClick={() => view(m)}>
                <ChartNoAxesCombined size={15} />
                View {m === 60 ? "1h" : m + "m"} chart
              </button>
            </section>
          );
        })}
      </div>
      <section className="panel guide signal-guide">
        <h2>
          <CircleHelp size={17} /> How to read Signal
        </h2>
        <p>
          Long and short biases describe historical conditions. They do not predict returns or submit
          orders. Wait means the checks disagree or open interest is missing.
        </p>
        <details>
          <summary>Which conditions trigger each bias?</summary>
          <p>
            Both require rising Gate perpetual open interest in contracts and at least 1.2× the average
            volume of the preceding 20 candles. A long bias also requires a rising close above EMA 9, EMA
            9 above EMA 21 and RSI of at least 55. A short bias requires a falling close below EMA 9, EMA
            9 below EMA 21 and RSI of 45 or less.
          </p>
          <p>
            Each timeframe uses its latest completed UTC candle and the matching change in contracts.
            Price and volume come from {venue(symbol)} spot. A contract represents exposure on both sides,
            so open interest alone cannot show direction.
          </p>
        </details>
        <details>
          <summary>How does dominance affect the analysis?</summary>
          <p>
            Dominance measures the share of total crypto market value. A rising BTC share means Bitcoin is
            gaining market share. Rising USDT share can reflect falling prices elsewhere or growth in
            stablecoin supply. Neither identifies buyers or sellers in {symbol}.
          </p>
          <p>
            Market context comes from{" "}
            <a href="https://www.coinlore.com/" target="_blank" rel="noreferrer">
              CoinLore
            </a>
            . Changes appear in percentage points once this browser has collected two comparable snapshots
            near the relevant interval. These snapshots update more slowly than trades and are kept
            separate from the direction checks.
          </p>
        </details>
      </section>
    </>
  );
});
export default function Signal({
  symbol,
  quote,
  openSearch,
  view,
  toggle,
  starred,
}: {
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  view: (n: number) => void;
  toggle: (s: string) => void;
  starred: boolean;
}) {
  return (
    <>
      <MarketHeader {...{ symbol, quote, openSearch, toggle, starred }} page="signal" />
      <Conditions key={symbol} symbol={symbol} view={view} />
    </>
  );
}

export function MarketHeader({
  symbol,
  quote,
  openSearch,
  toggle,
  starred,
  page,
}: {
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  toggle: (s: string) => void;
  starred: boolean;
  page: "derivatives" | "order-flow" | "signal";
}) {
  return (
    <section className="panel signal-asset">
      <div className="signal-name">
        <button
          className="pair-picker"
          aria-label={page === "signal" ? "Choose signal coin" : "Choose market"}
          onClick={openSearch}
        >
          <Coin symbol={symbol} size={34} />
          <span>
            <strong>{symbol}/USDT</strong>
            <small>
              {coinNames[symbol]} · {venue(symbol)} spot
            </small>
          </span>
          <ChevronDown size={17} />
        </button>
        <button
          className={"fav icon-button" + (starred ? " starred" : "")}
          aria-label={"Watch " + symbol}
          aria-pressed={starred}
          onClick={() => toggle(symbol)}
        >
          <Star size={17} />
        </button>
      </div>
      <div className="signal-stats">
        <div>
          <small>Spot price</small>
          <b>{quote ? price(quote.price) : "—"}</b>
        </div>
        <div>
          <small>24h change</small>
          {quote ? <Delta value={quote.change} /> : "—"}
        </div>
        <div>
          <small>24h high</small>
          <b>{quote ? price(quote.high) : "—"}</b>
        </div>
        <div>
          <small>24h low</small>
          <b>{quote ? price(quote.low) : "—"}</b>
        </div>
        <div>
          <small>Volume · USDT</small>
          <b>{quote ? short(quote.volume) : "—"}</b>
        </div>
      </div>
      <Link
        className="control"
        href={
          page === "signal" ? "/strategy-tester" : page === "order-flow" ? "/derivatives" : "/order-flow"
        }
      >
        {page === "signal" ? "Test strategy" : page === "order-flow" ? "Derivatives" : "Order flow"}
      </Link>
    </section>
  );
}
