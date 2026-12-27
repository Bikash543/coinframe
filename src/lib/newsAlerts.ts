import type { BriefingItem } from "./briefing";

const recent = 5 * 60_000;
const storageKey = "coinframe.news.seen.v1";
const historyLimit = 250;

function articleKey(link: string) {
  if (typeof link !== "string") return;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password) return;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href;
}

// Keep the headline being read in place. Recheck the age of waiting stories even
// when a long hover or keyboard focus has paused the current alert.
export function queueNews(incoming: BriefingItem[], now: number, current: BriefingItem[] = []) {
  const [visible, ...waiting] = current;
  const next = [...waiting, ...incoming]
    .filter((story) => story.time <= now && now - story.time <= recent)
    .sort((a, b) => b.time - a.time);
  return visible ? [visible, ...next.slice(0, 2)] : next.slice(0, 3);
}

export function trackNews(storage?: Pick<Storage, "getItem" | "setItem">) {
  const seen = new Set<string>();
  let since: number | undefined;
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) ?? "[]");
    if (Array.isArray(saved)) {
      for (const link of saved.slice(-historyLimit)) {
        const id = articleKey(link);
        if (id) seen.add(id);
      }
    }
  } catch {
    // A private tab can still track headlines in memory.
  }

  return {
    resume(now: number) {
      if (since !== undefined) since = now;
    },
    update(news: BriefingItem[], now: number) {
      const alerts: BriefingItem[] = [];
      const size = seen.size;
      for (const story of news) {
        if (typeof story?.title !== "string" || !story.title.trim()) continue;
        if (typeof story.source !== "string" || !story.source.trim()) continue;
        if (!Number.isFinite(story.time) || story.time > now) continue;
        const id = articleKey(story.url);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        // First response establishes the baseline. Reject backfills and mixed headlines.
        if (since === undefined || story.time < since) continue;
        const tone = story.classification?.tone;
        if (tone === "Bullish" || tone === "Bearish") alerts.push(story);
      }
      since ??= now;
      if (seen.size !== size) {
        while (seen.size > historyLimit) seen.delete(seen.values().next().value!);
        try {
          storage?.setItem(storageKey, JSON.stringify([...seen]));
        } catch {
          // Storage can be unavailable or full.
        }
      }
      return queueNews(alerts, now);
    },
  };
}
