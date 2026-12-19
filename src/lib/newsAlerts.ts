import type { BriefingItem } from "./briefing";

const recent = 5 * 60_000;
const storageKey = "coinframe.news.seen.v1";

export function trackNews(storage?: Pick<Storage, "getItem" | "setItem">) {
  const seen = new Set<string>();
  let since: number | undefined;
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) ?? "[]");
    if (Array.isArray(saved)) {
      for (const id of saved.slice(-250)) if (typeof id === "string") seen.add(id);
    }
  } catch {
    // A private tab can still track headlines in memory.
  }

  return {
    resume(now: number) {
      if (since !== undefined) since = Math.floor(now / 1000) * 1000;
    },
    update(news: BriefingItem[], now: number) {
      const alerts: BriefingItem[] = [];
      for (const story of news) {
        if (!story?.title || !story.source || !URL.canParse(story.url)) continue;
        const url = new URL(story.url);
        if (url.protocol !== "https:" || url.username || url.password) continue;
        if (!Number.isFinite(story.time) || story.time > now) continue;
        url.hash = "";
        for (const key of [...url.searchParams.keys()]) {
          if (key.startsWith("utm_")) url.searchParams.delete(key);
        }
        if (seen.has(url.href)) continue;
        seen.add(url.href);
        // First response establishes the baseline. Reject delayed backfills and mixed headlines.
        if (since === undefined || story.time < since || now - story.time > recent) continue;
        const tone = story.classification?.tone;
        if (tone === "Bullish" || tone === "Bearish") alerts.push(story);
      }
      since ??= Math.floor(now / 1000) * 1000;
      while (seen.size > 250) seen.delete(seen.values().next().value!);
      try {
        storage?.setItem(storageKey, JSON.stringify([...seen]));
      } catch {
        // Storage can be unavailable or full.
      }
      return alerts.sort((a, b) => b.time - a.time).slice(0, 3);
    },
  };
}
