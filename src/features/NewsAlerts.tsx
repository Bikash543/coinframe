"use client";

import { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, TrendingDown, TrendingUp, X } from "lucide-react";
import type { BriefingItem } from "@/lib/briefing";
import { trackNews } from "@/lib/newsAlerts";
import { watchHeadlines } from "./Intelligence";
import styles from "./newsAlerts.module.css";

function Story({ item, dismiss }: { item: BriefingItem; dismiss: () => void }) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const tone = item.classification?.tone;
  const Icon = tone === "Bullish" ? TrendingUp : TrendingDown;

  useEffect(() => {
    if (hover || focused) return;
    const timer = window.setTimeout(dismiss, 10_000);
    return () => window.clearTimeout(timer);
  }, [hover, focused, dismiss]);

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
          dismiss();
        }
      }}
    >
      <a href={item.url} target="_blank" rel="noopener noreferrer" onClick={dismiss}>
        <span className={styles.meta}>
          <span className={styles.badge} title={item.classification?.reason}>
            <Icon size={14} aria-hidden />
            {tone}
          </span>
          <span className={styles.publisher}>{item.source}</span>
          <ArrowUpRight size={14} aria-hidden />
        </span>
        <strong>{item.title}</strong>
      </a>
      <button type="button" aria-label="Dismiss news alert" onClick={dismiss}>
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
  const dismiss = useCallback(() => setQueue((items) => items.slice(1)), []);

  useEffect(() => {
    let storage: Storage | undefined;
    try {
      storage = window.sessionStorage;
    } catch {
      // Access can be restricted on this device.
    }
    const tracker = trackNews(storage);
    const active = () => navigator.onLine && !document.hidden;
    const onChange = () => {
      if (active()) tracker.resume(Date.now());
      else setQueue([]);
    };
    const unsubscribe = watchHeadlines((news) => {
      if (!active()) return;
      const incoming = tracker.update(news, Date.now());
      if (incoming.length) {
        setQueue((items) => [...items.slice(0, 1), ...incoming, ...items.slice(1)].slice(0, 3));
      }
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
  }, []);

  const item = queue[0];
  const region = (
    <section className={styles.region} role="status" aria-live="polite" aria-atomic="true">
      {item && <Story key={item.url} item={item} dismiss={dismiss} />}
    </section>
  );
  return fullscreen ? createPortal(region, fullscreen) : region;
});
