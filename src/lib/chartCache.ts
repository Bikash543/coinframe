import type { Candle, SpotSource } from "./market";

type Chart = { rows: Candle[]; saved: number };
type Request = {
  controller: AbortController;
  task: Promise<Candle[]>;
  users: number;
  expiry?: ReturnType<typeof setTimeout>;
};

// Tab-local public OHLCV only. Never share quotes, orders or account data.
// Briefly retain in-flight chart requests if the view switches exchanges.
// Switching back while a response is traveling can rejoin the same request.
export function createChartCache(max = 20) {
  const entries = new Map<string, Chart>();
  const pending = new Map<string, Request>();
  const key = (source: SpotSource, symbol: string, minutes: number) =>
    source + "/" + symbol + "/" + minutes;

  function put(source: SpotSource, symbol: string, minutes: number, rows: Candle[], now: number) {
    const last = rows.at(-1);
    if (
      !last ||
      !Number.isSafeInteger(last.time) ||
      last.time * 1000 > now + 5000 ||
      now - last.time * 1000 > minutes * 60000 + 30000 ||
      rows.length < 6
    )
      return;
    const k = key(source, symbol, minutes);
    entries.delete(k);
    entries.set(k, { rows: rows.length <= 720 ? rows : rows.slice(-720), saved: now });
    if (entries.size > max) entries.delete(entries.keys().next().value!);
  }

  function get(source: SpotSource, symbol: string, minutes: number, now: number) {
    const k = key(source, symbol, minutes);
    const value = entries.get(k);
    if (!value) return;
    entries.delete(k);
    // Don't carry an unconfirmed bar past its closing boundary.
    const last = value.rows.at(-1)!;
    if (value.saved > now || now - value.saved > 45000 || last.time * 1000 + minutes * 60000 <= now)
      return;
    entries.set(k, value);
    return value.rows;
  }

  function load(
    source: SpotSource,
    symbol: string,
    minutes: number,
    signal: AbortSignal,
    fetchChart: (signal: AbortSignal) => Promise<Candle[]>,
  ) {
    signal.throwIfAborted();
    const k = key(source, symbol, minutes);
    let active = pending.get(k);
    if (!active) {
      const controller = new AbortController();
      const task = fetchChart(controller.signal)
        .then((rows) => {
          controller.signal.throwIfAborted();
          put(source, symbol, minutes, rows, Date.now());
          return rows;
        })
        .finally(() => {
          const entry = pending.get(k);
          if (entry?.controller === controller) {
            clearTimeout(entry.expiry);
            pending.delete(k);
          }
        });
      active = { controller, task, users: 0 };
      pending.set(k, active);
    }
    const current = active;
    clearTimeout(current.expiry);
    current.users++;
    function release() {
      if (--current.users > 0 || pending.get(k) !== current) return;
      current.expiry = setTimeout(() => {
        if (current.users || pending.get(k) !== current) return;
        pending.delete(k);
        current.controller.abort();
      }, 1600);
    }
    signal.addEventListener("abort", release, { once: true });
    return current.task.finally(() => signal.removeEventListener("abort", release));
  }

  return {
    put,
    get,
    load,
    // A live patch should survive a quick timeframe switch without
    // extending the REST freshness window or replacing a newer request.
    revise(source: SpotSource, symbol: string, minutes: number, previous: Candle[], rows: Candle[]) {
      const value = entries.get(key(source, symbol, minutes));
      if (value?.rows === previous) value.rows = rows;
    },
    // Reuse an immediately preceding download. An older series still
    // renders instantly, but we fetch the last four bars in parallel.
    recent(source: SpotSource, symbol: string, minutes: number, now: number) {
      const value = entries.get(key(source, symbol, minutes));
      return (
        !!value &&
        value.saved <= now &&
        value.saved >= value.rows.at(-1)!.time * 1000 &&
        now - value.saved < 3500 &&
        value.rows.at(-1)!.time * 1000 + minutes * 60000 > now
      );
    },
  };
}

// Client components share this tab's public snapshots. Only an exact venue,
// pair and interval can match. Readers never receive chart drawing state.
export const chartCache = createChartCache();
