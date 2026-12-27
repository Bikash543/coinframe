"use client";

import { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, TrendingDown, TrendingUp, X } from "lucide-react";
import type { BriefingItem } from "@/lib/briefing";
import { queueNews, trackNews } from "@/lib/newsAlerts";
import { watchHeadlines } from "./useBriefing";
import styles from "./newsAlerts.module.css";

type StoryProps = {
  item: BriefingItem;
  count: number;
  advance: () => void;
  clear: () => void;
};

function Story({ item, count, advance, clear }: StoryProps) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const published = new Date(item.time).toISOString();
  const stamp = published.slice(11, 16) + " UTC";
  const closeLabel = count > 1 ? `Dismiss all ${count} news alerts` : "Dismiss news alert";
  const tone = item.classification?.tone;
  const Icon = tone === "Bullish" ? TrendingUp : TrendingDown;

  useEffect(() => {
    if (hover || focused) return;
    const timer = window.setTimeout(advance, 10_000);
    return () => window.clearTimeout(timer);
  }, [hover, focused, advance]);

  return (
    <div
      className={styles.toast}
      data-tone={tone}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          clear();
        }
      }}
    >
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${tone} headline from ${item.source} at ${stamp}. ${item.title} (opens in a new tab)`}
        onClick={advance}
      >
        <span className={styles.meta}>
          <span className={styles.badge} title={item.classification?.reason}>
            <Icon size={14} aria-hidden />
            {tone}
          </span>
          <span className={styles.publisher}>{item.source}</span>
          <time dateTime={published} style={{ whiteSpace: "nowrap" }}>
            {stamp}
          </time>
          {count > 1 && <span aria-hidden>+{count - 1}</span>}
          <ArrowUpRight size={14} aria-hidden />
        </span>
        <strong>{item.title}</strong>
      </a>
      <button type="button" aria-label={closeLabel} title={closeLabel} onClick={clear}>
        <X aria-hidden size={16} />
      </button>
    </div>
  );
}

function observeFullscreen(update: () => void) {
  document.addEventListener("fullscreenchange", update);
  return () => document.removeEventListener("fullscreenchange", update);
}

export default memo(function NewsAlerts() {
  const fullscreen = useSyncExternalStore(
    observeFullscreen,
    () => document.fullscreenElement,
    () => null,
  );
  const [queue, setQueue] = useState<BriefingItem[]>([]);
  const item = queue[0];
  const clear = useCallback(() => setQueue([]), []);
  const advance = useCallback(() => {
    const now = Date.now();
    // Ignore an old timeout if a click has already advanced the queue.
    setQueue((items) => (items[0] === item ? queueNews(items.slice(1), now) : items));
  }, [item]);

  useEffect(() => {
    let storage: Storage | undefined;
    try {
      storage = window.sessionStorage;
    } catch {
      // Access can be restricted on this device.
    }
    const tracker = trackNews(storage);
    const active = () => navigator.onLine !== false && !document.hidden;
    let wasActive = active();
    const onChange = () => {
      const current = active();
      if (wasActive === current) return;
      wasActive = current;
      if (current) tracker.resume(Date.now());
      else clear();
    };
    const unsubscribe = watchHeadlines((news) => {
      if (!active()) return;
      const now = Date.now();
      const incoming = tracker.update(news, now);
      if (incoming.length) setQueue((items) => queueNews(incoming, now, items));
    });
    window.addEventListener("online", onChange);
    window.addEventListener("offline", onChange);
    document.addEventListener("visibilitychange", onChange);
    return () => {
      unsubscribe();
      window.removeEventListener("online", onChange);
      window.removeEventListener("offline", onChange);
      document.removeEventListener("visibilitychange", onChange);
    };
  }, [clear]);

  const region = (
    <section className={styles.region} role="status" aria-live="polite" aria-atomic="true">
      {item && (
        <Story key={item.url} item={item} count={queue.length} advance={advance} clear={clear} />
      )}
    </section>
  );
  return fullscreen ? createPortal(region, fullscreen) : region;
});
