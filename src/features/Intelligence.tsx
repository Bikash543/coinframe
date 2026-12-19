"use client";
import Link from "next/link";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  ExternalLink,
  Pause,
  Play,
  Search,
  TrendingDown,
  TrendingUp,
  Newspaper,
} from "lucide-react";
import { useMemo, useState, useEffect, useSyncExternalStore, memo } from "react";
import history from "@/lib/eventHistory.json";
import { calendarScenarios, reactionOdds, isUpcoming, type ScenarioView } from "@/lib/calendarScenarios";
import styles from "./news.module.css";
import type { BriefingItem } from "@/lib/briefing";
import { type Trade } from "@/lib/market";
import { clock, price, short, since } from "@/lib/format";
import { Coin } from "./Prices";
import { PressureSummary, WhaleBias, core } from "./PressureSummary";
import { pressureRows } from "./pressure";
import flowStyles from "./pressure.module.css";

type Briefing = { news: BriefingItem[]; events: BriefingItem[] };
type Snapshot = { data?: Briefing; failed: boolean };
const empty: Snapshot = { failed: false };

// Share one request and timer across the alert, preview and full feed.
function createFeed(calendar: boolean) {
  const listeners = new Set<() => void>();
  const interval = calendar ? 3_600_000 : 60_000;
  let latest = empty;
  let request: AbortController | undefined;
  let timer: number | undefined;
  let lastFetch = 0;

  function available() {
    return listeners.size > 0 && navigator.onLine && !document.hidden;
  }

  function pause() {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  function resume() {
    if (!available()) return pause();
    if (request) return;
    window.clearTimeout(timer);
    const minimumGap = calendar ? interval : 15_000;
    const delay = lastFetch ? Math.max(0, lastFetch + minimumGap - Date.now()) : calendar ? 30_000 : 150;
    timer = window.setTimeout(refresh, delay);
  }

  async function refresh() {
    if (!available() || request) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(calendar ? "/api/briefing" : "/api/briefing?news=1", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
      });
      if (!response.ok) throw Error();
      const data: Briefing = await response.json();
      if (!Array.isArray(calendar ? data.events : data.news)) throw Error();
      if (controller.signal.aborted) return;
      latest = { data: calendar ? data : { news: data.news, events: [] }, failed: false };
    } catch {
      if (controller.signal.aborted) return;
      latest = { ...latest, failed: true };
    }
    request = undefined;
    lastFetch = Date.now();
    timer = window.setTimeout(refresh, interval);
    listeners.forEach((listener) => listener());
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", resume);
      window.addEventListener("online", resume);
      window.addEventListener("offline", pause);
      resume();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      pause();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", pause);
    };
  }

  return { subscribe, snapshot: () => latest, retry: refresh };
}

const headlines = createFeed(false);
const events = createFeed(true);

export function watchHeadlines(receive: (news: BriefingItem[]) => void) {
  const read = () => {
    const { data, failed } = headlines.snapshot();
    if (data && !failed) receive(data.news);
  };
  read();
  return headlines.subscribe(read);
}

export function useBriefing(initial?: Briefing, calendar = false) {
  const feed = calendar ? events : headlines;
  const { data, failed } = useSyncExternalStore(feed.subscribe, feed.snapshot, () => empty);
  return { data: data ?? initial, failed, retry: feed.retry };
}

function utcStamp(item: BriefingItem) {
  return (
    new Date(item.time).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }) + (item.dateOnly ? "" : ", " + clock(item.time).slice(0, 5) + " UTC")
  );
}
const categories = ["All news", "Bullish", "Bearish"] as const;
type Category = (typeof categories)[number] | ScenarioView;
const scenarioViews = ["All events", "Bullish", "Bearish"] as const;

function EventScenarios({ item, view }: { item: BriefingItem; view: ScenarioView }) {
  const outcomes = calendarScenarios(item.eventKind, view);
  const odds = reactionOdds(item.eventKind && history[item.eventKind]);
  if (!outcomes.length) return null;
  return (
    <>
      {odds && (
        <span className={styles.history}>
          <span title={odds.first + " to " + odds.last}>BTC · 1h after {odds.total} releases</span>
          <span className={styles.split}>
            <span className="positive">Bullish {odds.bullish}%</span>
            <span className={styles.track} aria-hidden="true">
              <span style={{ width: odds.bullish + "%" }} />
              <span style={{ width: odds.bearish + "%" }} />
            </span>
            <span className="negative">Bearish {odds.bearish}%</span>
          </span>
          {odds.flat > 0 && <span>{odds.flat} unchanged</span>}
        </span>
      )}
      <span className={styles.scenarios}>
        {outcomes.map(({ side, condition }) => (
          <span className={styles.scenario} key={side} data-tone={side}>
            <span className={styles.badge} data-tone={side}>
              {side} scenario
            </span>
            {condition}
          </span>
        ))}
      </span>
    </>
  );
}

export const BriefingPanel = memo(function BriefingPanel({
  data,
  failed,
  retry,
  calendar = false,
  compact = false,
  now,
}: ReturnType<typeof useBriefing> & { calendar?: boolean; compact?: boolean; now: number }) {
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [category, setCategory] = useState<Category>(calendar ? "All events" : "All news");
  const rows = (calendar ? data?.events : data?.news) ?? [];
  const filtered = rows.filter(
    (item) =>
      (!calendar || isUpcoming(item, now)) &&
      (!source || item.source === source) &&
      item.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const list =
    category === "All news" || category === "All events"
      ? filtered
      : filtered.filter((item) => (calendar ? !!item.eventKind : item.classification?.tone === category));
  const destination = calendar ? "/calendar" : "/news";
  return (
    <section className="panel briefing">
      <div className="panel-heading">
        <h2>{calendar ? "Upcoming releases" : compact ? "Latest news" : "Latest headlines"}</h2>
        {compact ? (
          <Link href={destination} className="link">
            View all <ChevronRight size={14} />
          </Link>
        ) : (
          <span className="subtle">
            {calendar
              ? list.length + (list.length === 1 ? " event" : " events") + " · UTC"
              : list.length + (list.length === 1 ? " story" : " stories")}
          </span>
        )}
      </div>
      {!compact && (
        <div className={"feed-filter " + styles.controls}>
          <div
            className={styles.categories}
            role="group"
            aria-label={calendar ? "Event scenarios" : "News category"}
          >
            {(calendar ? scenarioViews : categories).map((name) => {
              const Icon =
                name === "All events"
                  ? CalendarDays
                  : name === "All news"
                    ? Newspaper
                    : name === "Bullish"
                      ? TrendingUp
                      : TrendingDown;
              const count =
                calendar || name === "All news"
                  ? filtered.length
                  : filtered.filter((item) => item.classification?.tone === name).length;
              return (
                <button
                  type="button"
                  key={name}
                  data-tone={name}
                  aria-label={name.startsWith("All ") ? name : name + (calendar ? " scenarios" : " news")}
                  aria-pressed={category === name}
                  onClick={() => setCategory(name)}
                >
                  <Icon size={15} aria-hidden />
                  {name}
                  {!calendar && <span>{count}</span>}
                </button>
              );
            })}
          </div>
          <label className="input-search">
            <Search size={15} />
            <input
              type="search"
              placeholder={calendar ? "Search events" : "Search news"}
              aria-label={calendar ? "Search events" : "Search news"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select
            aria-label="Filter by source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">All sources</option>
            {[...new Set(rows.map((r) => r.source))].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
      )}
      {!compact && (
        <p className={styles.explanation}>
          {calendar
            ? "Historical probabilities show how often BTC/USDT rose or fell in the hour after the same release in 2024–26. Other news can affect prices, and past results don’t predict the next move."
            : "Labels estimate headline tone from keywords. Mixed or unclear stories stay in All news."}
        </p>
      )}
      {failed && (
        <p className="empty">
          Couldn’t refresh this feed.{" "}
          <button className="link" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      {list.slice(0, compact ? 4 : undefined).map((item) => (
        <a
          key={item.url + item.time + item.title}
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className={"story" + (calendar ? " event" : "")}
        >
          {calendar && (
            <span className="date-block">
              <small>
                {new Date(item.time).toLocaleString("en-US", { month: "short", timeZone: "UTC" })}
              </small>
              {new Date(item.time).getUTCDate()}
            </span>
          )}
          <span className={calendar ? styles.details : undefined}>
            <span className={calendar ? "story-meta" : "story-meta " + styles.meta}>
              {!calendar &&
                item.classification &&
                (!compact || item.classification.tone !== "Neutral") && (
                  <span
                    className={styles.badge}
                    data-tone={item.classification.tone}
                    title={item.classification.reason}
                  >
                    {item.classification.tone}
                  </span>
                )}
              {item.source}
              <i />{" "}
              <time dateTime={new Date(item.time).toISOString()}>
                {calendar || !now ? utcStamp(item) : since(item.time, now)}
              </time>
            </span>
            <strong>{item.title}</strong>
            {calendar && !compact && category !== "All news" && (
              <EventScenarios item={item} view={category} />
            )}
          </span>
          {!compact && <ArrowUpRight size={16} />}
        </a>
      ))}
      {!list.length && !failed && (
        <p className="empty">
          {!data ? (
            "Loading feed…"
          ) : rows.length ? (
            !calendar && category !== "All news" ? (
              <>
                No {category.toLowerCase()} headlines match these filters.{" "}
                <button className="link" onClick={() => setCategory("All news")}>
                  View all news
                </button>
              </>
            ) : (
              "No matching results."
            )
          ) : (
            <>
              No items available.{" "}
              <button className="link" onClick={retry}>
                Retry
              </button>
            </>
          )}
        </p>
      )}
      {calendar && !compact && (
        <p className="panel-note">
          Prices from Binance. Some reports, including GDP and PCE, share a release time. The scenarios
          are examples. Open an event for the official schedule.
        </p>
      )}
    </section>
  );
});

// Keep the live tables unmounted until a user asks to see individual fills or markets.
function Breakdown({ title, children }: { title: string; children: () => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={flowStyles.details} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open && children()}
    </details>
  );
}

type TradeProps = { trades: Trade[]; select: (symbol: string) => void; now: number };
export const Whales = memo(function Whales({ trades, select, now }: TradeProps) {
  const [threshold, setThreshold] = useState(10000);
  const [side, setSide] = useState("All");
  const [paused, setPaused] = useState<{ trades: Trade[]; now: number } | null>(null);
  const asOf = paused?.now ?? now;
  const sample = (paused?.trades ?? trades).filter(
    (t) =>
      core.has(t.symbol) &&
      t.time >= asOf - 900000 &&
      t.time <= asOf + 5000 &&
      t.qty * t.price >= threshold,
  );
  const list = sample.filter((t) => side === "All" || side === t.side);
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Large trades</h2>
        <button className="control" onClick={() => setPaused(paused ? null : { trades, now })}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
          {paused ? "Resume" : "Pause"}
        </button>
      </div>
      <div className="filter-grid">
        <label>
          Minimum trade
          <select
            aria-label="Trade size"
            value={threshold}
            onChange={(e) => setThreshold(+e.target.value)}
          >
            {[10000, 25000, 50000, 100000, 500000, 1000000].map((x) => (
              <option key={x} value={x}>
                ≥ {short(x)} USDT
              </option>
            ))}
          </select>
        </label>
      </div>
      <WhaleBias trades={sample} minimum={threshold} paused={!!paused} now={asOf} />
      <Breakdown title="View large trades">
        {() => (
          <>
            <div className="filter-grid">
              <div className="tabs">
                {["All", "buy", "sell"].map((v) => (
                  <button key={v} onClick={() => setSide(v)} aria-pressed={v === side}>
                    {v === "All" ? v : v === "buy" ? "Buys" : "Sells"}
                  </button>
                ))}
              </div>
            </div>
            <p className="panel-note">
              The summary includes both sides and requires at least 5 trades. Each coin’s share uses
              executed USDT value, with up to 100 large trades per coin. The table shows up to 100 recent
              matches. Binance may group fills at the same price. Trader identities and unfilled orders
              are private.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Market</th>
                    <th>Taker</th>
                    <th>Price</th>
                    <th>Quantity</th>
                    <th>Value (USDT)</th>
                    <th>Time (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, 100).map((t) => (
                    <tr key={t.id}>
                      <td>
                        <button className="asset-name" onClick={() => select(t.symbol)}>
                          <Coin symbol={t.symbol} size={22} />
                          {t.symbol}/USDT
                        </button>
                      </td>
                      <td>
                        <span className={t.side === "buy" ? "positive" : "negative"}>
                          {t.side === "buy" ? "Buy" : "Sell"}
                        </span>
                      </td>
                      <td>{price(t.price)}</td>
                      <td>{t.qty.toLocaleString("en-US", { maximumFractionDigits: 7 })}</td>
                      <td>
                        <b>{price(t.qty * t.price)}</b>
                      </td>
                      <td title={new Date(t.time).toUTCString()}>
                        {new Date(t.time).toISOString().slice(5, 10)} {clock(t.time)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!list.length && <p className="empty">No matching trades in the current sample.</p>}
          </>
        )}
      </Breakdown>
    </section>
  );
});

export const Unusual = memo(function Unusual({ trades, select, now }: TradeProps) {
  const [filter, setFilter] = useState("All");
  const [threshold, setThreshold] = useState(70);
  const rows = useMemo(() => pressureRows(trades, "", core, threshold, now), [trades, threshold, now]);
  const list = rows.filter((r) => filter === "All" || r.signal === filter);
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Buy and sell pressure</h2>
        <a
          className="link"
          href="https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams"
          target="_blank"
          rel="noreferrer"
        >
          Source <ExternalLink size={13} />
        </a>
      </div>
      <PressureSummary rows={rows} />
      <div className="filter-grid">
        <label>
          Flag threshold{" "}
          <select value={threshold} onChange={(e) => setThreshold(+e.target.value)}>
            {[60, 70, 80, 90].map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="panel-note">
        We compare the latest 20 trades by value with the prior 80. Each coin needs 100 trades in 15 min
        and one within 90 seconds. A flag needs at least {threshold}% buying or selling and a rise of 15
        points. The average includes all qualifying coins.
      </p>
      <Breakdown title="View market breakdown">
        {() => (
          <>
            <div className="filter-grid">
              <div className="tabs">
                {["All", "Buying", "Selling"].map((f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Activity</th>
                    <th>Buy / sell share</th>
                    <th>Prior buy share</th>
                    <th>Last 20 volume</th>
                    <th>Latest (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.symbol}>
                      <td>
                        <button className="asset-name" onClick={() => select(r.symbol)}>
                          <Coin symbol={r.symbol} size={23} />
                          {r.symbol}
                        </button>
                      </td>
                      <td
                        className={
                          r.signal === "Buying"
                            ? "positive"
                            : r.signal === "Selling"
                              ? "negative"
                              : "neutral"
                        }
                      >
                        {r.signal}
                      </td>
                      <td>
                        <div className="flow">
                          <span className="positive">{r.buy.toFixed(0)}%</span>
                          <i>
                            <b style={{ width: r.buy + "%" }} />
                          </i>
                          <span className="negative">{(100 - r.buy).toFixed(0)}%</span>
                        </div>
                      </td>
                      <td>{r.prev.toFixed(1)}%</td>
                      <td>{short(r.total)} USDT</td>
                      <td>{clock(r.time)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!list.length && (
              <p className="empty">
                {rows.length
                  ? "No markets meet this threshold."
                  : "Waiting for 100 recent trades per market…"}
              </p>
            )}
          </>
        )}
      </Breakdown>
    </section>
  );
});

// Prerender the full news and event views, then refresh independently of price ticks.
export function ReadingRoom({ initial, calendar }: { initial: Briefing; calendar: boolean }) {
  const feed = useBriefing(initial, calendar);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return <BriefingPanel {...feed} calendar={calendar} now={now} />;
}

export function NewsPreview() {
  const feed = useBriefing();
  const [now, setNow] = useState(0);
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return <BriefingPanel {...feed} now={now} compact />;
}
