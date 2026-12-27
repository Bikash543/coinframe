"use client";

import { useSyncExternalStore } from "react";
import { isUpcoming } from "@/lib/calendarScenarios";
import type { BriefingItem } from "@/lib/briefing";

export type Briefing = { news: BriefingItem[]; events: BriefingItem[] };
type Snapshot = { data?: Briefing; failed: boolean; checkedAt?: number; busy?: boolean };
const empty: Snapshot = { failed: false };

function usable(item: BriefingItem) {
  if (
    typeof item?.title !== "string" ||
    !item.title.trim() ||
    typeof item.source !== "string" ||
    !item.source.trim() ||
    typeof item.url !== "string" ||
    !Number.isFinite(item.time) ||
    !Number.isFinite(new Date(item.time).getTime())
  )
    return false;
  if (item.classification && !["Bullish", "Bearish", "Neutral"].includes(item.classification.tone))
    return false;
  try {
    const url = new URL(item.url);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

// The alert, preview and news page share a request. Calendar checks run independently.
function createFeed(calendar: boolean) {
  const listeners = new Set<() => void>();
  const url = calendar ? "/api/briefing?calendar=1" : "/api/briefing?news=1";
  const interval = calendar ? 3_600_000 : 60_000;
  const minimumGap = calendar ? interval : 15_000;
  let latest = empty;
  let request: AbortController | undefined;
  let timer: number | undefined;
  let retryDelay = calendar ? 60_000 : minimumGap;

  function available() {
    return listeners.size > 0 && navigator.onLine !== false && !document.hidden;
  }

  function update(snapshot: Snapshot) {
    latest = snapshot;
    listeners.forEach((listener) => listener());
  }

  function pause() {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    const offline = navigator.onLine === false;
    if (latest.busy || (offline && !latest.failed))
      update({ ...latest, busy: false, failed: latest.failed || offline });
  }

  function resume() {
    if (!available()) return pause();
    if (request) return;
    window.clearTimeout(timer);
    const delay =
      latest.failed || latest.checkedAt === undefined ? 0 : latest.checkedAt + minimumGap - Date.now();
    if (delay > 0) timer = window.setTimeout(refresh, delay);
    else queueMicrotask(refresh);
  }

  async function refresh() {
    if (!available() || request) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    timer = window.setTimeout(() => controller.abort(), calendar ? 6000 : 8000);
    update({ ...latest, busy: true });
    let next: Snapshot;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw Error();
      const data: Briefing = await response.json();
      const rows = calendar ? data.events : data.news;
      const now = Date.now();
      const items = Array.isArray(rows)
        ? rows.filter(item => usable(item) && (!calendar || isUpcoming(item, now)))
        : [];
      if (!items.length || controller.signal.aborted) throw Error();
      next = {
        data: calendar ? { news: [], events: items } : { news: items, events: [] },
        failed: false,
        checkedAt: Date.now(),
      };
    } catch {
      next = { ...latest, failed: true, busy: false };
    }
    // A hidden tab or an unmount may have cancelled this request and started another.
    if (request !== controller) return;
    request = undefined;
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, next.failed ? retryDelay : interval);
    if (!calendar) retryDelay = next.failed ? Math.min(60_000, retryDelay * 2) : minimumGap;
    update(next);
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
  let seen: BriefingItem[] | undefined;
  const read = () => {
    const { data, failed, busy } = headlines.snapshot();
    if (data && !failed && !busy && seen !== data.news) {
      seen = data.news;
      receive(data.news);
    }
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
