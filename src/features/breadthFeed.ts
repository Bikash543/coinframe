import { listed, venue } from "../lib/market";
import type { Reference } from "./sentiment";

const sources = ["Binance", "Gate"] as const;
type Source = (typeof sources)[number];
const refreshMs = 120_000;
const hour = 3600000;

export function createBreadthFeed() {
  const cache = new Map<Source, { rows: Reference[]; due: number }>();
  return function subscribe(publish: (opens: Map<string, Reference>) => void) {
    const controller = new AbortController();
    const timers = new Map<Source, ReturnType<typeof setTimeout>>();
    const busy = new Set<Source>();
    const { signal } = controller;
    const available = () => !signal.aborted && !document.hidden && navigator.onLine !== false;
    function show() {
      if (signal.aborted) return;
      const opens = new Map<string, Reference>();
      const now = Date.now();
      for (const group of cache.values()) {
        for (const row of group.rows) {
          if (Math.abs(now - row.time - 4 * hour) <= 300000) opens.set(row.symbol, row);
        }
      }
      publish(opens);
    }
    function schedule(source: Source, ms: number) {
      clearTimeout(timers.get(source));
      if (available())
        timers.set(
          source,
          setTimeout(() => void refresh(source), ms),
        );
    }
    async function refresh(source: Source) {
      if (!available() || busy.has(source)) return;
      const due = cache.get(source)?.due ?? 0;
      if (due > Date.now()) {
        schedule(source, due - Date.now());
        return;
      }
      busy.add(source);
      let delay = 30000;
      try {
        const response = await fetch("/api/markets/breadth?source=" + source, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(source === "Gate" ? 16500 : 8200)]),
          priority: source === "Gate" ? "low" : "auto",
        });
        if (!response.ok) throw Error();
        const { references } = await response.json();
        if (signal.aborted || !Array.isArray(references)) return;
        const now = Date.now();
        const rows = references.filter(
          (row: Reference) =>
            row &&
            listed(row.symbol, source) &&
            venue(row.symbol) === source &&
            Number.isFinite(row.open) &&
            row.open > 0 &&
            Number.isSafeInteger(row.time) &&
            Math.abs(now - row.time - 4 * hour) <= 300000,
        );
        if (rows.length) {
          delay = refreshMs;
          cache.set(source, { rows, due: Date.now() + delay });
        }
      } catch {
        // Preserve the other venue, and keep only still-valid reference times.
      } finally {
        busy.delete(source);
        if (cache.size || !busy.size) show();
        schedule(source, delay);
      }
    }
    function sync() {
      if (!available()) {
        for (const timer of timers.values()) clearTimeout(timer);
        return;
      }
      if (cache.size) show();
      for (const source of sources) void refresh(source);
    }
    queueMicrotask(sync);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      controller.abort();
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
      document.removeEventListener("visibilitychange", sync);
      for (const timer of timers.values()) clearTimeout(timer);
    };
  };
}
