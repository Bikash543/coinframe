import { SYMBOLS, type Candle } from "@/lib/market";
import { outcomeKey, readOutcomes, trackOutcomes, type OutcomeSample } from "./signalOutcomes";

type Group = Pick<OutcomeSample, "symbol" | "minutes"> & { key: string; expires: number };
type Snapshot = Group & { bars: Candle[] };
export type RefreshState = { busy: boolean; failed: number };

const supported = new Set(SYMBOLS);
const changeEvent = "coinframe:outcomes";

async function load(group: Group, signal: AbortSignal): Promise<Snapshot | null> {
  const { symbol, minutes } = group;
  try {
    const response = await fetch(
      `/api/markets?kind=candles&symbol=${encodeURIComponent(symbol)}&interval=${minutes}&limit=120`,
      { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) },
    );
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.symbol !== symbol || data.interval !== minutes || !Array.isArray(data.candles))
      return null;
    // Unlike an archive, the live route must distinguish provisional bars.
    if (!data.candles.length || data.candles.length > 120 ||
        data.candles.some((bar: Candle) => typeof bar?.closed !== "boolean")) return null;
    return { ...group, bars: data.candles };
  } catch {
    return null;
  }
}

// Always merge into a fresh read after awaiting the feed. A live signal or
// another tab may have added, scored or removed observations in the meantime.
function reconcile(snapshot?: Snapshot | null) {
  const raw = window.localStorage.getItem(outcomeKey);
  const original = readOutcomes(raw);
  const now = Date.now();
  let rows = original;
  if (snapshot) {
    const { symbol, minutes, bars } = snapshot;
    const step = minutes * 60_000;
    rows = trackOutcomes(rows, {
      symbol,
      minutes,
      bars,
      now,
      closedAt: now - (now % step),
      side: "wait",
    });
  }

  let changed = rows !== original;
  let wakeAt = Infinity;
  const due = new Map<string, Group>();
  for (const row of rows) {
    if (row.bps !== null || row.status === "expired") continue;
    const { symbol, minutes, closedAt } = row;
    const step = minutes * 60_000;
    // The delayed entry is still in the 119 closed candles at age 120.
    // Once that window passes, no market request is needed to expire it.
    const expires = closedAt + 121 * step;
    if (now >= expires) {
      row.status = "expired";
      row.expiryReason = "history-window";
      changed = true;
      continue;
    }
    wakeAt = Math.min(wakeAt, expires);
    if (!supported.has(symbol)) continue;
    const ready = closedAt + 4 * step; // One delayed entry, then three closed bars.
    if (now < ready) {
      wakeAt = Math.min(wakeAt, ready);
      continue;
    }
    const key = symbol + ":" + minutes;
    if (expires < (due.get(key)?.expires ?? Infinity))
      due.set(key, { symbol, minutes, key, expires });
  }
  if (changed) {
    if (window.localStorage.getItem(outcomeKey) !== raw) throw Error("Observations changed");
    window.localStorage.setItem(outcomeKey, JSON.stringify(rows));
    window.dispatchEvent(new CustomEvent(changeEvent));
  }
  return { due, wakeAt };
}

export function startOutcomeRefresh(report: (state: RefreshState) => void) {
  let timer: ReturnType<typeof setTimeout>;
  let active: AbortController | undefined;
  const retries = new Map<string, { at: number; delay: number }>();

  function schedule(delay = 0) {
    clearTimeout(timer);
    if (!active && !document.hidden && Number.isFinite(delay))
      timer = setTimeout(check, Math.min(delay, 3_600_000));
  }

  async function check() {
    if (document.hidden || active) return;
    const controller = new AbortController();
    active = controller;
    let next = Infinity;
    let storageFailed = false;
    try {
      let plan = reconcile();
      // At most six groups per pass. Start with the tightest history window.
      const now = Date.now();
      const queue = [...plan.due.values()]
        .filter(({ key }) => (retries.get(key)?.at ?? 0) <= now)
        .sort((a, b) => a.expires - b.expires)
        .slice(0, 6);
      async function worker() {
        while (queue.length && !controller.signal.aborted && !document.hidden) {
          const group = queue.shift()!;
          const { key } = group;
          if (!plan.due.has(key)) continue;
          const snapshot = await load(group, controller.signal);
          if (controller.signal.aborted || document.hidden) return;
          // A slow second market mustn't delay scoring past the final close.
          plan = reconcile(snapshot);
          if (!plan.due.has(key)) continue;
          // A partial or provisional feed can leave some rows in a group pending.
          const prior = retries.get(key);
          const delay = prior ? Math.min(300_000, prior.delay * 2) : 15_000;
          retries.set(key, { at: Date.now() + delay, delay });
        }
      }
      if (queue.length) {
        report({ busy: true, failed: retries.size });
        await Promise.all([worker(), worker()]);
      }
      for (const key of retries.keys()) if (!plan.due.has(key)) retries.delete(key);
      next = plan.wakeAt;
      for (const key of plan.due.keys())
        next = Math.min(next, retries.get(key)?.at ?? Date.now() + 10_000);
    } catch {
      controller.abort();
      storageFailed = true;
      next = Date.now() + 30_000;
    } finally {
      if (active === controller) {
        active = undefined;
        report({ busy: false, failed: storageFailed ? 1 : retries.size });
        schedule(Math.max(0, next - Date.now()));
      }
    }
  }

  function sync(event: StorageEvent) {
    if (event.key === outcomeKey || event.key === null) schedule();
  }
  function resume() {
    if (document.hidden) {
      active?.abort();
      active = undefined;
      report({ busy: false, failed: retries.size });
    }
    schedule();
  }
  const changed = () => schedule();
  window.addEventListener("storage", sync);
  window.addEventListener(changeEvent, changed);
  document.addEventListener("visibilitychange", resume);
  schedule();
  return {
    refresh() {
      if (active) return;
      retries.clear();
      schedule();
    },
    stop() {
      active?.abort();
      active = undefined;
      clearTimeout(timer);
      window.removeEventListener("storage", sync);
      window.removeEventListener(changeEvent, changed);
      document.removeEventListener("visibilitychange", resume);
    },
  };
}
