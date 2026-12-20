"use client";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronRight,
  ChevronDown,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  Search,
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
import { pressureRows, pressureSummary } from "./pressure";
import { whaleSample } from "./sentiment";
import flowStyles from "./pressure.module.css";

type Briefing = { news: BriefingItem[]; events: BriefingItem[] };
type Snapshot = { data?: Briefing; failed: boolean; checkedAt?: number; busy?: boolean };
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

  function update(snapshot: Snapshot) {
    latest = snapshot;
    listeners.forEach((listener) => listener());
  }

  function pause() {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    if (latest.busy || (!navigator.onLine && !latest.failed))
      update({ ...latest, busy: false, failed: latest.failed || !navigator.onLine });
  }

  function resume() {
    if (!available()) return pause();
    if (request) return;
    window.clearTimeout(timer);
    const minimumGap = latest.failed ? 0 : calendar ? interval : 15_000;
    const delay = lastFetch ? Math.max(0, lastFetch + minimumGap - Date.now()) : 150;
    timer = window.setTimeout(refresh, delay);
  }

  async function refresh() {
    if (!available() || request) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    update({ ...latest, busy: true });
    try {
      const response = await fetch(calendar ? "/api/briefing" : "/api/briefing?news=1", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
      });
      if (!response.ok) throw Error();
      const data: Briefing = await response.json();
      const rows = calendar ? data.events : data.news;
      if (!Array.isArray(rows) || !rows.length) throw Error();
      if (controller.signal.aborted) return;
      latest = {
        data: calendar ? data : { news: data.news, events: [] },
        failed: false,
        checkedAt: Date.now(),
      };
    } catch {
      if (controller.signal.aborted) return;
      latest = { ...latest, failed: true, busy: false };
    }
    request = undefined;
    lastFetch = Date.now();
    timer = window.setTimeout(refresh, latest.failed ? 60_000 : interval);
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
    const { data, failed, busy } = headlines.snapshot();
    if (data && !failed && !busy) receive(data.news);
  };
  read();
  return headlines.subscribe(read);
}

export function useBriefing(initial?: Briefing, calendar = false) {
  const feed = calendar ? events : headlines;
  const { data, failed, checkedAt, busy } = useSyncExternalStore(
    feed.subscribe,
    feed.snapshot,
    () => empty,
  );
  return { data: data ?? initial, failed, checkedAt, busy, retry: feed.retry };
}

const fullDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const monthYear = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
function utcStamp(item: BriefingItem) {
  return (
    fullDate.format(item.time) + (item.dateOnly ? "" : ", " + clock(item.time).slice(0, 5) + " UTC")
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
          <span>
            BTC 1h later · {odds.total} past releases ({odds.first.slice(0, 4)}–{odds.last.slice(0, 4)})
          </span>
          <span className={styles.split}>
            <span className="positive">Up {odds.bullish}%</span>
            <span className={styles.track} aria-hidden="true">
              <span style={{ width: odds.bullish + "%" }} />
              <span style={{ width: odds.bearish + "%" }} />
            </span>
            <span className="negative">Down {odds.bearish}%</span>
          </span>
          {odds.flat > 0 && <span>{odds.flat} unchanged</span>}
        </span>
      )}
      <span className={styles.scenarios}>
        {outcomes.map(({ side, condition }) => (
          <span className={styles.scenario} key={side}>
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
  checkedAt,
  busy,
  retry,
  calendar = false,
  compact = false,
  now,
}: ReturnType<typeof useBriefing> & { calendar?: boolean; compact?: boolean; now: number }) {
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [category, setCategory] = useState<Category>(calendar ? "All events" : "All news");
  const rows = (calendar ? data?.events : data?.news) ?? [];
  const sources = [...new Set(rows.map((r) => r.source))].sort();
  const terms = search.toLowerCase().trim().split(/\s+/);
  const filtered = rows.filter(
    (item) =>
      (!calendar || isUpcoming(item, now)) &&
      (!source || item.source === source) &&
      terms.every((term) =>
        (item.title + " " + item.source + " " + (item.eventKind ?? "")).toLowerCase().includes(term),
      ),
  );
  const list =
    category === "All news" || category === "All events"
      ? filtered
      : filtered.filter((item) =>
          calendar ? !!item.eventKind : item.classification?.tone === category,
        );
  const destination = calendar ? "/calendar" : "/news";
  return (
    <section className="panel briefing">
      {compact ? (
        <div className="panel-heading">
          <h2>{calendar ? "Upcoming releases" : "Latest news"}</h2>
          <Link href={destination} className="link">
            View all <ChevronRight size={14} />
          </Link>
        </div>
      ) : (
        <div className={"feed-filter " + styles.controls}>
          <div
            className={styles.categories}
            role="group"
            aria-label={calendar ? "Event scenarios" : "News category"}
          >
            {(calendar ? scenarioViews : categories).map((name) => {
              const count =
                calendar || name === "All news"
                  ? filtered.length
                  : filtered.filter((item) => item.classification?.tone === name).length;
              return (
                <button
                  type="button"
                  key={name}
                  data-tone={name}
                  aria-label={
                    name.startsWith("All ") ? name : name + (calendar ? " scenarios" : " news")
                  }
                  aria-pressed={category === name}
                  onClick={() => setCategory(name)}
                >
                  {name}
                  {(!calendar || name === "All events") && <span>{count}</span>}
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
            {source && !sources.includes(source) && (
              <option value={source}>{source} (unavailable)</option>
            )}
            {sources.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
      )}
      {!compact && (
        <div className={styles.explanation}>
          <span>
            {calendar
              ? "Percentages show how often BTC/USDT rose or fell an hour after past releases (2024–26). Other news can affect prices. Past results don’t predict the next move."
              : "Headline keywords determine the labels. All news includes neutral and mixed stories."}
          </span>
          <div className={styles.refresh}>
            <span>
              {!calendar &&
                sources.length > 0 &&
                (sources.length === 1 ? "1 source · " : sources.length + " sources · ")}
              {checkedAt ? "Checked " + clock(checkedAt) + " UTC" : data ? "Saved feed" : "Feed"}
            </span>
            <button
              className="link"
              type="button"
              disabled={busy}
              onClick={retry}
              aria-label="Refresh feed"
            >
              <RefreshCw size={13} /> {busy ? "Checking…" : "Refresh"}
            </button>
          </div>
        </div>
      )}
      {failed && (
        <p role="status" className="empty">
          Couldn’t refresh this feed.{" "}
          {rows.length ? "Showing the last available items." : "Waiting for source data."}{" "}
          {compact && (
            <button className="link" disabled={busy} onClick={retry}>
              Try again
            </button>
          )}
        </p>
      )}
      {list.slice(0, compact ? 4 : undefined).map((item) => (
        <a
          key={item.url + item.time + item.title}
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className={compact ? "story" : calendar ? styles.event : styles.headline}
        >
          {calendar && !compact && (
            <time
              className={styles.date}
              dateTime={new Date(item.time).toISOString()}
              title={utcStamp(item)}
            >
              <b>{new Date(item.time).getUTCDate()}</b>
              {monthYear.format(item.time)}
            </time>
          )}
          <span className={compact ? undefined : styles.details}>
            <span className={compact ? "story-meta " + styles.meta : styles.byline}>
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
              <span className={styles.source}>{item.source}</span>
              {calendar && item.dateOnly && <span className={styles.dateNote}>Time unconfirmed</span>}
              {calendar && item.backup && (
                <span className={styles.dateNote}>Saved schedule · verify date</span>
              )}
              {(!calendar || compact || !item.dateOnly) && (
                <>
                  {compact && <i />}
                  <time dateTime={new Date(item.time).toISOString()} title={utcStamp(item)}>
                    {calendar && !compact
                      ? clock(item.time).slice(0, 5) + " UTC"
                      : calendar || !now
                        ? utcStamp(item)
                        : since(item.time, now)}
                  </time>
                </>
              )}
            </span>
            <strong>{item.title}</strong>
            {calendar && !compact && category !== "All news" && (
              <EventScenarios item={item} view={category} />
            )}
          </span>
          {!compact && <ArrowUpRight size={15} aria-hidden />}
        </a>
      ))}
      {!list.length &&
        (!failed || (rows.length > 0 && (source || search || !category.startsWith("All ")))) && (
          <p className="empty">
            {!data ? (
              "Loading feed…"
            ) : rows.length ? (
              <>
                {calendar ? "No upcoming events match." : "No headlines match."}{" "}
                {(source || search || !category.startsWith("All ")) && (
                  <button
                    className="link"
                    onClick={() => {
                      setSearch("");
                      setSource("");
                      setCategory(calendar ? "All events" : "All news");
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </>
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
      <summary>
        {title}
        <ChevronDown size={16} aria-hidden />
      </summary>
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
  const source = paused?.trades ?? trades;
  const sample = useMemo(() => whaleSample(source, threshold, asOf, core), [source, threshold, asOf]);
  const list = sample.filter((t) => side === "All" || side === t.side);
  return (
    <section className="panel">
      <div className={"filter-grid " + flowStyles.toolbar}>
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
        <button className="control" onClick={() => setPaused(paused ? null : { trades, now })}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
          {paused ? "Resume" : "Pause"}
        </button>
      </div>
      <WhaleBias trades={sample} paused={!!paused} now={asOf} />
      <p className={flowStyles.note}>
        {sample.length > 0 &&
          asOf - sample[0].time > 90_000 &&
          "No qualifying fill in the last 90 seconds. "}
        Volume totals can favor the opposite side when one coin dominates. Each market supplies up to 100
        large trades. Trader identities are unknown.
      </p>
      <Breakdown title={"Large trades · " + sample.length.toLocaleString("en-US")}>
        {() => (
          <>
            <div className="filter-grid">
              <div className="tabs" role="group" aria-label="Filter trades by side">
                {["All", "buy", "sell"].map((v) => (
                  <button key={v} onClick={() => setSide(v)} aria-pressed={v === side}>
                    {v === "All" ? v : v === "buy" ? "Buys" : "Sells"}
                  </button>
                ))}
              </div>
            </div>
            <div className="table-scroll">
              <table aria-label="Recent large trades">
                <thead>
                  <tr>
                    <th>Market</th>
                    <th>Taker</th>
                    <th>Value (USDT)</th>
                    <th>Price</th>
                    <th>Quantity</th>
                    <th>Time (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, 100).map((t) => (
                    <tr key={t.symbol + ":" + t.id}>
                      <td>
                        <button className="asset-name" onClick={() => select(t.symbol)}>
                          <Coin symbol={t.symbol} size={22} />
                          <span>
                            {t.symbol}
                            <span className={flowStyles.quote}>/USDT</span>
                          </span>
                        </button>
                      </td>
                      <td>
                        <span className={t.side === "buy" ? "positive" : "negative"}>
                          {t.side === "buy" ? "Buy" : "Sell"}
                        </span>
                      </td>
                      <td>
                        <b>{price(t.qty * t.price)}</b>
                      </td>
                      <td>{price(t.price)}</td>
                      <td>{t.qty.toLocaleString("en-US", { maximumFractionDigits: 7 })}</td>
                      <td title={new Date(t.time).toUTCString()}>
                        {new Date(t.time).toISOString().slice(5, 10)} {clock(t.time)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!list.length && <p className="empty">No matching trades in the current sample.</p>}
            <p className="panel-note">
              Showing {Math.min(100, list.length)} of {list.length} matches. The summary counts both
              sides. Binance may group fills at the same price.
            </p>
          </>
        )}
      </Breakdown>
    </section>
  );
});

export const Unusual = memo(function Unusual({ trades, select, now }: TradeProps) {
  const [filter, setFilter] = useState("All");
  const [threshold, setThreshold] = useState(70);
  const [paused, setPaused] = useState<{ trades: Trade[]; now: number } | null>(null);
  const source = paused?.trades ?? trades;
  const asOf = paused?.now ?? now;
  const rows = useMemo(() => pressureRows(source, "", core, threshold, asOf), [source, threshold, asOf]);
  const { strongest } = pressureSummary(rows);
  const list = rows.filter((r) => filter === "All" || r.signal === filter);
  return (
    <section className="panel">
      <div className={"filter-grid " + flowStyles.toolbar}>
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
        <button className="control" onClick={() => setPaused(paused ? null : { trades, now })}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
          {paused ? "Resume" : "Pause"}
        </button>
      </div>
      <PressureSummary rows={rows} pausedAt={paused?.now} />
      {strongest && (
        <div className={flowStyles.strongest}>
          <span>Largest flagged imbalance</span>
          <button className="asset-name" onClick={() => select(strongest.symbol)}>
            <Coin symbol={strongest.symbol} size={20} />
            {strongest.symbol}/USDT
          </button>
          <strong className={strongest.signal === "Buying" ? "positive" : "negative"}>
            {strongest.signal} · {short(strongest.total * Math.abs((2 * strongest.buy) / 100 - 1))} USDT
            net
          </strong>
          <span>
            {strongest.buyCount} buys · {20 - strongest.buyCount} sells
          </span>
        </div>
      )}
      <p className={flowStyles.note}>
        A flag requires at least {threshold}% buying or selling by value in the last 20 trades, up 15
        percentage points or more from the prior 80. Each market needs 100 trades in 15 minutes and one
        in the last 90 seconds.{" "}
        <a
          className="link"
          href="https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams"
          target="_blank"
          rel="noreferrer"
        >
          Binance data <ExternalLink size={12} />
        </a>
      </p>
      <Breakdown title="Market breakdown">
        {() => (
          <>
            <div className="filter-grid">
              <div className="tabs" role="group" aria-label="Filter markets by activity">
                {["All", "Buying", "Selling"].map((f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div className="table-scroll">
              <table aria-label="Trading pressure by market">
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Activity</th>
                    <th>Buy / sell share</th>
                    <th>Prior buy share</th>
                    <th>Change (pts)</th>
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
                          <span className="positive">{Math.round(r.buy)}%</span>
                          <i>
                            <b style={{ width: r.buy + "%" }} />
                          </i>
                          <span className="negative">{100 - Math.round(r.buy)}%</span>
                        </div>
                      </td>
                      <td>{r.prev.toFixed(1)}%</td>
                      <td>
                        {r.diff >= 0.05 ? "+" : ""}
                        {(Math.abs(r.diff) < 0.05 ? 0 : r.diff).toFixed(1)}
                      </td>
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
