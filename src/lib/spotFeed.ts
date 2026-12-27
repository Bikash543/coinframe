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

// Only display data may be substituted. The execution, alert, depth and signal
// paths keep receiving their usual exchange even if the chart switches venue.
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
    choose(symbol: string, primary: Ticker | undefined, now: number) {
      return preferredSpot(
        now,
        venue(symbol) === "Binance" ? primary : undefined,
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
    try {
      const res = await fetch(
        "/api/markets?kind=tickers&source=" + source + (all ? "" : "&subset=primary"),
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8200)]),
          priority: source === "Binance" ? "high" : "auto",
        },
      );
      if (!res.ok) {
        const hint = Number(res.headers.get("retry-after"));
        if (Number.isFinite(hint) && hint > 0) retry = hint * 1000;
        throw new Error("Spot snapshot unavailable");
      }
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
    ) {
      const needBackup = !binanceUp && now - state.Binance.last > 9000;
      const bybitNeeded = needBackup || (venue(selected) === "Gate" && listed(selected, "Bybit"));
      if (urgent || now - state.Binance.last > (binanceUp ? 38000 : 4800)) void pull("Binance", true);
      if (urgent || now - state.Bybit.last > (bybitUp ? 28000 : bybitNeeded ? 5200 : 12500))
        void pull("Bybit", needBackup);
      if (urgent || now - state.Gate.last > (needBackup ? 6300 : gateUp ? 36000 : 6000))
        void pull("Gate", needBackup);
    },
  };
}

// Open a public Bybit socket for the active backup and useful coverage only.
// Avoid subscribing hundreds of symbols when Binance is healthy.
export function bybitStream(receive: (quote: Ticker) => void) {
  let socket: WebSocket | undefined,
    nextTry = 0,
    failures = 0,
    pingAt = 0,
    lastData = 0;
  let desired: string[] = [];
  const current = new Set<string>();
  function close(failed = false) {
    const prior = socket;
    socket = undefined;
    current.clear();
    lastData = 0;
    if (failed)
      nextTry = Date.now() + Math.min(90000, 5000 * 2 ** Math.min(5, failures++)) + Math.random() * 600;
    prior?.close();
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
  return {
    fresh: (now: number) => !!lastData && now - lastData < 9000,
    close,
    update(symbols: string[], now: number) {
      desired = [...new Set(symbols)].filter((s) => listed(s, "Bybit"));
      if (!desired.length || navigator.onLine === false) {
        if (socket) close();
        return;
      }
      if (socket) {
        if (now - (lastData || pingAt) > 12500) {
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
        let msg: unknown;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (!isRow(msg) || msg.type !== "snapshot") return;
        const tick = sourceTicker("Bybit", msg.data, Number(msg.ts));
        const at = Date.now();
        if (
          tick &&
          msg.topic === "tickers." + tick.symbol + "USDT" &&
          current.has(tick.symbol) &&
          validSpot(tick, "Bybit", at) &&
          at - tick.asOf <= 10000
        ) {
          lastData = at;
          failures = 0;
          receive(tick);
        }
      };
    },
  };
}
