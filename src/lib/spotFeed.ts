import { bybitRetryAt, bybitTickers } from "./bybitPublic";
import { publicTickers } from "./binancePublic";
import {
  listed,
  preferredSpot,
  sourceTicker,
  SPOT_SOURCES,
  validSpot,
  venue,
  isRow,
  type SpotSource,
  type Ticker,
} from "./market";

// Alternate tickers are for display only. Execution, alerts and order books
// keep their own exchange even if the displayed chart changes venue.
export function spotBook() {
  const records: Record<SpotSource, Map<string, Ticker>> = {
    Binance: new Map(),
    Bybit: new Map(),
    Gate: new Map(),
  };
  const stream = new Map<string, number>();
  let revision = 0;
  return {
    put(source: SpotSource, row: Ticker, now: number, streamed = false) {
      if (!validSpot(row, source, now)) return false;
      const existing = records[source].get(row.symbol);
      if (existing && existing.asOf >= row.asOf) return false;
      records[source].set(row.symbol, row.source === source ? row : { ...row, source });
      if (streamed) stream.set(source + ":" + row.symbol, row.asOf);
      revision++;
      return true;
    },
    sequence: () => revision,
    choose(
      symbol: string, primary: Ticker | undefined, now: number,
      liveBackup?: { Bybit: boolean; Gate: boolean },
    ) {
      const rolling = records.Binance.get(symbol);
      // A fresh trade always wins over display-only statistics.
      const best = rolling && (!primary || (rolling.asOf > primary.asOf &&
        now - primary.asOf > 15000 &&
        (now - primary.asOf >= 60000 || Math.abs(rolling.price / primary.price - 1) <= 0.05)))
        ? rolling : primary;
      // After a confirmed disconnect a repeating REST snapshot must not
      // displace a streaming backup. Keep the primary as an identity check,
      // and never let this display preference affect paper orders.
      if (liveBackup && venue(symbol) === "Binance") {
        for (const source of ["Bybit", "Gate"] as const) {
          const row = records[source].get(symbol);
          if (!liveBackup[source] || !row || now - row.asOf > 3000 ||
              stream.get(source + ":" + symbol) !== row.asOf) continue;
          if (best && now - best.asOf < 60000 && (row.asOf < best.asOf - 1500 ||
              Math.abs(row.price / best.price - 1) > 0.05)) continue;
          return row;
        }
      }
      return preferredSpot(
        now,
        venue(symbol) === "Binance" ? best : undefined,
        records.Bybit.get(symbol),
        venue(symbol) === "Gate" ? primary : records.Gate.get(symbol),
      );
    },
    streaming(row: Ticker, now: number) {
      return now - (stream.get(row.source + ":" + row.symbol) ?? 0) < 9000;
    },
  };
}

export type MarketStatus = "connecting" | "live" | "delayed" | "offline";

// The watchlist and scanners span hundreds of pairs. Only a validated
// update can mark a venue live. An open socket or a heartbeat isn't a quote.
export type VenueStatus = Record<SpotSource, MarketStatus>;
export function feedHealth(
  now: number,
  started: number,
  online: boolean,
  streams: Record<SpotSource, boolean>,
  snapshots: Record<SpotSource, number>,
) {
  function state(source: SpotSource): MarketStatus {
    if (!online) return "offline";
    if (streams[source]) return "live";
    const at = snapshots[source];
    if (at > 0 && at <= now + 5000 && now - at < 30000) return "delayed";
    return now - started < 9000 ? "connecting" : "offline";
  }
  const venues = { Binance: state("Binance"), Bybit: state("Bybit"), Gate: state("Gate") };
  const values = Object.values(venues);
  const status: MarketStatus = values.includes("live") ? "live"
    : values.includes("delayed") ? "delayed"
    : values.includes("connecting") ? "connecting" : "offline";
  return { venues, status };
}

type SnapshotState = { busy: boolean; due: number; failures: number; last: number };
const initial = (): SnapshotState => ({ busy: false, due: 0, failures: 0, last: 0 });
export function spotSnapshots(
  receive: (source: SpotSource, rows: Ticker[]) => void,
  signal: AbortSignal,
) {
  const state = { Binance: initial(), Bybit: initial(), Gate: initial() };
  async function pull(source: SpotSource, all: boolean) {
    const active = state[source];
    if (active.busy || signal.aborted || Date.now() < active.due) return;
    active.busy = true;
    let retry = 0;
    let recover = source === "Binance";
    try {
      if (source === "Bybit") {
        const rows = await bybitTickers(signal);
        if (signal.aborted) return;
        if (!rows.length) {
          retry = bybitRetryAt() - Date.now();
          throw new Error("Missing Bybit snapshot");
        }
        active.last = Date.now();
        active.failures = 0;
        active.due = active.last + 2400;
        receive(source, rows);
        return;
      }
      const res = await fetch(
        "/api/markets?kind=tickers&source=" + source + (all ? "" : "&subset=primary"),
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8200)]),
          priority: source === "Binance" ? "high" : "auto",
        },
      );
      if (!res.ok) {
        const hint = res.headers.get("Retry-After");
        recover = recover && !hint && res.status >= 500;
        if (hint) {
          const ms = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now();
          if (Number.isFinite(ms) && ms > 0) retry = ms;
        }
        throw new Error("Spot snapshot unavailable");
      }
      recover = false;
      const data = await res.json();
      if (signal.aborted) return;
      const now = Date.now();
      const quotes: Ticker[] = Array.isArray(data?.tickers)
        ? data.tickers.filter(
            (row: Ticker) =>
              // A legacy unmarked snapshot is only valid for its canonical venue.
              (row?.source === source || (row?.source === undefined && venue(row?.symbol) === source)) &&
              validSpot(row, source, now),
          )
        : [];
      if (!quotes.length) throw new Error("Missing spot rows");
      active.last = now;
      active.failures = 0;
      active.due = now + 2400;
      receive(source, quotes);
    } catch {
      if (signal.aborted) return;
      if (recover) {
        const rows = await publicTickers(signal).catch(() => []);
        if (signal.aborted) return;
        if (rows.length) {
          active.last = Date.now();
          active.failures = 0;
          active.due = active.last + 4800;
          receive(source, rows);
          return;
        }
      }
      active.due =
        Date.now() +
        Math.max(
          retry,
          Math.min(45000, 2000 * 2 ** Math.min(5, active.failures++)) + Math.random() * 400,
        );
    } finally {
      active.busy = false;
    }
  }
  return {
    start() {
      // Each source publishes immediately. The smaller Gate subset is
      // enough once the two preferred sources are running normally.
      for (const source of SPOT_SOURCES) void pull(source, true);
    },
    update(
      now: number,
      binanceUp: boolean,
      gateUp: boolean,
      bybitUp: boolean,
      selected: string,
      urgent = false,
      quiet = false,
    ) {
      const needBackup = !binanceUp && now - state.Binance.last > 9000;
      const standby = quiet && venue(selected) === "Binance";
      const bybitNeeded = needBackup || ((quiet || venue(selected) === "Gate") && listed(selected, "Bybit"));
      const gateNeeded = needBackup || (standby && listed(selected, "Gate") && (!bybitUp || !listed(selected, "Bybit")));
      if (urgent || now - state.Binance.last > (binanceUp ? 38000 : 4800)) void pull("Binance", true);
      // The Bybit socket already covers its assigned markets. A backup
      // HTTP outage must not keep generating requests on a healthy stream.
      if (urgent || ((!bybitUp || needBackup) && now - state.Bybit.last > (bybitNeeded ? 3500 : 10000)))
        void pull("Bybit", needBackup || (standby && listed(selected, "Bybit")));
      if (urgent || now - state.Gate.last > (gateNeeded ? 6300 : gateUp ? 36000 : 6000))
        void pull("Gate", gateNeeded);
    },
  };
}

// Open a public Bybit socket for the active backup and useful coverage only.
// Avoid subscribing hundreds of symbols when Binance is healthy.
export function bybitStream(receive: (quote: Ticker, receipt: number) => void, onDisconnect?: () => void) {
  let socket: WebSocket | undefined,
    nextTry = 0,
    failures = 0,
    pingAt = 0,
    lastData = 0;
  let desired: string[] = [];
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  const current = new Set<string>();
  const newest = new Map<string, number>();
  function close(failed = false) {
    clearTimeout(reconnect);
    const prior = socket;
    socket = undefined;
    current.clear();
    newest.clear();
    lastData = 0;
    if (prior) onDisconnect?.();
    prior?.close();
    if (failed) {
      // A short interruption can recover immediately, without waiting for
      // the next 1.5s board poll. Persistent failures still back off.
      const wait = Math.min(90000, 500 * 2 ** Math.min(8, failures++)) + Math.random() * 250;
      nextTry = Date.now() + wait;
      reconnect = setTimeout(() => {
        if (!socket && desired.length) update(desired, Date.now());
      }, Math.ceil(wait));
    } else {
      desired = [];
      nextTry = 0;
    }
  }
  function messages(op: "subscribe" | "unsubscribe", symbols: string[]) {
    for (let i = 0; i < symbols.length; i += 10)
      socket?.send(
        JSON.stringify({ op, args: symbols.slice(i, i + 10).map((s) => "tickers." + s + "USDT") }),
      );
  }
  function apply() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const keep = new Set(desired);
    messages(
      "unsubscribe",
      [...current].filter((s) => !keep.has(s)),
    );
    messages(
      "subscribe",
      desired.filter((s) => !current.has(s)),
    );
    current.clear();
    for (const symbol of desired) current.add(symbol);
  }
  function update(symbols: string[], now: number) {
    desired = [...new Set(symbols)].filter((s) => listed(s, "Bybit"));
    if (!desired.length || navigator.onLine === false) {
      close();
      return;
    }
    if (socket) {
      if (now - (lastData || pingAt) > (lastData ? 10500 : 4200)) {
        close(true);
        return;
      }
      if (socket.readyState === WebSocket.OPEN && now - pingAt >= 19000) {
        socket.send(JSON.stringify({ op: "ping" }));
        pingAt = now;
      }
      apply();
      return;
    }
    if (now < nextTry) return;
    clearTimeout(reconnect);
    pingAt = now;
    let ws: WebSocket;
    try {
      ws = new WebSocket("wss://stream.bybit.com/v5/public/spot");
    } catch {
      close(true);
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (socket === ws) apply();
    };
    ws.onclose = ws.onerror = () => {
      if (socket === ws) close(true);
    };
    ws.onmessage = (e) => {
      if (socket !== ws) return;
      const at = Date.now();
      let msg: unknown;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!isRow(msg) || msg.type !== "snapshot") return;
      const tick = sourceTicker("Bybit", msg.data, Number(msg.ts));
      if (
        tick &&
        msg.topic === "tickers." + tick.symbol + "USDT" &&
        current.has(tick.symbol) &&
        validSpot(tick, "Bybit", at) &&
        tick.asOf > (newest.get(tick.symbol) ?? 0) &&
        at - tick.asOf <= 9000
      ) {
        newest.set(tick.symbol, tick.asOf);
        lastData = at;
        failures = 0;
        receive(tick, at);
      }
    };
  }
  return {
    fresh: (now: number) => !!lastData && now - lastData < 9000,
    close: () => close(),
    update,
  };
}
