"use client";
import Link from "./IntentLink";
import {
  ArrowUpRight,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  Search,
} from "lucide-react";
import { useState, useEffect, memo } from "react";
import history from "@/lib/eventHistory.json";
import { calendarScenarios, reactionOdds, isUpcoming, type ScenarioView } from "@/lib/calendarScenarios";
import styles from "./news.module.css";
import schedule from "./calendar.module.css";
import type { BriefingItem } from "@/lib/briefing";
import { clock, since } from "@/lib/format";
import { useBriefing, type Briefing } from "./useBriefing";

export { useBriefing, watchHeadlines } from "./useBriefing";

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

const dayMs = 86_400_000;
const utcDay = (time: number) => Math.floor(time / dayMs);
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

function eventTiming(item: BriefingItem, now: number) {
  if (!now) return null;
  const days = utcDay(item.time) - utcDay(now);
  // A saved schedule or a date without a published time cannot support a precise countdown.
  if (!item.dateOnly && !item.backup && item.time - now < dayMs) {
    const minutes = Math.ceil((item.time - now) / 60_000);
    if (minutes < 60) return "In " + minutes + " min";
    return "In " + Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + (minutes % 60) + "m" : "");
  }
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : null;
}

function EventScenarios({ item, view }: { item: BriefingItem; view: ScenarioView }) {
  const outcomes = calendarScenarios(item.eventKind, view);
  const odds = reactionOdds(item.eventKind && history[item.eventKind]);
  if (!outcomes.length) return null;
  return (
    <>
      {odds && (
        <span className={styles.history}>
          <span>
            BTC/USDT 1h later · {odds.total} past releases ({odds.first.slice(0, 4)}–
            {odds.last.slice(0, 4)})
          </span>
          <span className={styles.split}>
            <span className="positive">Up in {odds.bullish}%</span>
            <span className={styles.track} aria-hidden="true">
              <span style={{ width: odds.bullish + "%" }} />
              <span style={{ width: odds.bearish + "%" }} />
            </span>
            <span className="negative">Down in {odds.bearish}%</span>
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
  const [selectedSource, setSource] = useState("");
  const [hours, setHours] = useState(0);
  const [category, setCategory] = useState<Category>(calendar ? "All events" : "All news");
  const [days, setDays] = useState(0);
  const [expandedResults, setExpandedResults] = useState<{ filter: string; limit: number }>();
  // Filter the whole snapshot first. Render only the first screenful of
  // detailed event cards until the reader asks for more.
  const batch = calendar ? 12 : 24;
  const filter = JSON.stringify([category, days, hours, search, selectedSource]);
  const visible = compact ? 4 : expandedResults?.filter === filter ? expandedResults.limit : batch;
  const rows = calendar
    ? (data?.events ?? []).filter((item) => isUpcoming(item, now))
    : (data?.news ?? []);
  const endDay = calendar && days && now ? utcDay(now) + days : null;
  const sources = [...new Set(rows.map((r) => r.source))].sort();
  const source = calendar && !sources.includes(selectedSource) ? "" : selectedSource;
  const cutoff = !calendar && hours && now ? now - hours * 3_600_000 : null;
  const terms = search.toLowerCase().trim().split(/\s+/);
  const filtered = rows.filter(
    (item) =>
      (endDay === null || utcDay(item.time) < endDay) &&
      (cutoff === null || item.time >= cutoff) &&
      (!source || item.source === source) &&
      terms.every((term) =>
        (item.title + " " + item.source + " " + (item.eventKind ?? "")).toLowerCase().includes(term),
      ),
  );
  const list =
    category === "All news" || category === "All events"
      ? filtered
      : filtered.filter((item) =>
          calendar
            ? calendarScenarios(item.eventKind, category).length > 0
            : item.classification?.tone === category,
        );
  const destination = calendar ? "/calendar" : "/news";
  const loadingNews = !calendar && !rows.length && (!failed || busy);
  const loadingCalendar = calendar && !rows.length && (busy || (!failed && !checkedAt));
  const checking = busy || loadingCalendar;
  const refreshLabel = checking ? "Checking…" : calendar && failed ? "Retry" : "Refresh";
  const hasFilters = !!(source || search || hours || days || !category.startsWith("All "));
  function clearFilters() {
    setSearch("");
    setSource("");
    setHours(0);
    setDays(0);
    setCategory(calendar ? "All events" : "All news");
  }
  const newest = list[0];
  const coverage = !calendar && sources.length > 0 && (
    <span className={styles.coverage}>
      {sources.length === 1 ? sources[0] + " only" : sources.length + " sources"}
      {newest && now > 0 && !compact && (
        <time dateTime={new Date(newest.time).toISOString()} title={utcStamp(newest)}>
          Latest {since(newest.time, now).toLowerCase()}
        </time>
      )}
    </span>
  );
  return (
    <section className={"panel briefing " + (calendar ? schedule.panel : styles.news)}>
      {compact ? (
        <div className="panel-heading">
          <h2>{calendar ? "Upcoming releases" : "Latest news"}</h2>
          <Link href={destination} className="link">
            View all <ChevronRight size={14} />
          </Link>
        </div>
      ) : (
        <div className={"feed-filter " + styles.controls + (calendar ? " " + schedule.controls : "")}>
          <div
            className={styles.categories + (calendar ? " " + schedule.tabs : "")}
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
                  {(!calendar || name === "All events") && (
                    <span>{loadingNews || (calendar && !rows.length && !checkedAt) ? "–" : count}</span>
                  )}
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
          {calendar ? (
            <select
              aria-label="Filter by event date (UTC, including today)"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              <option value={0}>All dates</option>
              <option value={1}>Today (UTC)</option>
              <option value={7}>Next 7 days</option>
              <option value={30}>Next 30 days</option>
            </select>
          ) : (
            <select
              aria-label="Filter by publication time"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              <option value={0}>Any time</option>
              <option value={1}>Past hour</option>
              <option value={6}>Past 6h</option>
              <option value={24}>Past 24h</option>
            </select>
          )}
        </div>
      )}
      {compact && !calendar && sources.length === 1 && (
        <div className={styles.previewSource}>{coverage}</div>
      )}
      {!compact && (
        <div className={styles.explanation}>
          {calendar ? (
            <span className={schedule.summary}>
              {hasFilters && rows.length > 0 && (
                <span className={schedule.matches}>
                  <span role="status">
                    {list.length} of {rows.length} {rows.length === 1 ? "event" : "events"}
                    {days > 1 && " · Includes today (UTC)"}
                  </span>
                  <button type="button" className="link" onClick={clearFilters}>
                    Clear filters
                  </button>
                </span>
              )}
              {list.length > 0 && (
                <span>
                  Percentages show how often BTC/USDT rose or fell one hour after past releases. Other
                  news can affect prices. Past results don’t predict the next move.
                </span>
              )}
            </span>
          ) : (
            <>
              {hasFilters && list.length ? (
                <span className={styles.matches}>
                  <span role="status">
                    {rows.length === 1
                      ? "1 headline"
                      : list.length + " of " + rows.length + " headlines"}
                  </span>
                  <button type="button" className="link" onClick={clearFilters}>
                    Clear filters
                  </button>
                </span>
              ) : (
                <span>Labels use headline keywords. Mixed stories count as neutral.</span>
              )}
              {coverage}
            </>
          )}
          <div className={styles.refresh + (calendar ? " " + schedule.refresh : "")}>
            {calendar && !checkedAt ? (
              <span>{rows.length ? "Initial schedule" : "Event schedule"}</span>
            ) : checkedAt ? (
              <time dateTime={new Date(checkedAt).toISOString()} title={fullDate.format(checkedAt)}>
                Checked{" "}
                {now - checkedAt >= 3_600_000 ? since(checkedAt, now) : clock(checkedAt) + " UTC"}
              </time>
            ) : (
              <span>{rows.length ? "Saved feed" : "Market news"}</span>
            )}
            <button
              className="link"
              type="button"
              disabled={checking}
              onClick={retry}
              aria-label={calendar ? refreshLabel + " calendar" : "Refresh feed"}
            >
              <RefreshCw size={13} aria-hidden /> {refreshLabel}
            </button>
          </div>
        </div>
      )}
      {failed && !loadingNews && !(calendar && busy) && (
        <p
          role="status"
          className={!rows.length ? "empty" : calendar ? schedule.warning : styles.newsWarning}
        >
          {calendar
            ? rows.length
              ? "Couldn’t refresh. Showing the last available schedule."
              : "Couldn’t load upcoming events."
            : "Couldn’t refresh this feed. " +
              (rows.length ? "Showing the last available items." : "Waiting for source data.")}{" "}
          {compact && (
            <button className="link" disabled={busy} onClick={retry}>
              Try again
            </button>
          )}
        </p>
      )}
      {list.slice(0, visible).map((item) => (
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
              dateTime={new Date(item.time).toISOString().slice(0, 10)}
              title={utcStamp(item)}
            >
              {weekday.format(item.time)}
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
              {calendar && !compact && <span className={schedule.timing}>{eventTiming(item, now)}</span>}
              <span className={styles.source}>{item.source}</span>
              {calendar && item.dateOnly && <span className={styles.dateNote}>Time unconfirmed</span>}
              {calendar && item.backup && (
                <span className={styles.dateNote}>Saved schedule · verify date</span>
              )}
              {(!calendar || compact || !item.dateOnly) && (
                <>
                  {compact && <i />}
                  <time
                    dateTime={new Date(item.time).toISOString().slice(0, item.dateOnly ? 10 : undefined)}
                    title={utcStamp(item)}
                  >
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
      {!compact && list.length > visible && (
        <div className="flex items-center justify-center gap-3 px-3 py-4">
          <button
            type="button"
            className="control"
            onClick={() => setExpandedResults({ filter, limit: visible + batch })}
          >
            {calendar ? "Show more events" : "Show more news"} <ChevronDown size={15} aria-hidden />
          </button>
          <span className="subtle" role="status">
            {visible} of {list.length}
          </span>
        </div>
      )}
      {calendar && !list.length && (!failed || busy || rows.length > 0) && (
        <p className="empty" role="status">
          {loadingCalendar
            ? "Loading upcoming events…"
            : rows.length
              ? "No upcoming events match these filters."
              : "No upcoming events in this schedule."}
        </p>
      )}
      {!calendar && !list.length && (!failed || loadingNews || (rows.length > 0 && hasFilters)) && (
        <p className="empty" role="status">
          {loadingNews ? (
            "Loading headlines…"
          ) : !data ? (
            "Loading feed…"
          ) : rows.length ? (
            <>
              No headlines match.{" "}
              {hasFilters && (
                <button type="button" className="link" onClick={clearFilters}>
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
      {calendar && !compact && list.length > 0 && (
        <p className="panel-note">
          Prices from Binance. Some reports, including GDP and PCE, share a release time. The scenarios
          are examples. Open an event for the official schedule.
        </p>
      )}
    </section>
  );
});

// Keep the live tables unmounted until a user asks to see individual fills or markets.
export function ReadingRoom({ initial, calendar }: { initial: Briefing; calendar: boolean }) {
  const feed = useBriefing(initial, calendar);
  const calendarEvents = calendar ? feed.data?.events : undefined;
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (calendar) {
      let timer: number;
      function updateCalendar() {
        window.clearTimeout(timer);
        if (document.hidden) return;
        const current = Date.now();
        setNow(current);
        // Tick on UTC minute boundaries and at any release with a more precise timestamp.
        const nextMinute = current + (60_000 - (current % 60_000));
        const next = calendarEvents?.reduce(
          (time, item) => (!item.dateOnly && item.time > current ? Math.min(time, item.time) : time),
          nextMinute,
        );
        timer = window.setTimeout(updateCalendar, (next ?? nextMinute) - current);
      }
      timer = window.setTimeout(updateCalendar, 0);
      document.addEventListener("visibilitychange", updateCalendar);
      return () => {
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", updateCalendar);
      };
    }
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [calendar, calendarEvents]);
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
