"use client";

import { extendChart } from "./extendChart";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import {
  baseAsset,
  gateTrade,
  INTERVALS,
  isRow,
  parseTicker,
  parseTrade,
  SYMBOLS,
  TRACKED,
  venue,
  type Candle,
  type Ticker,
  type Trade,
} from "./market";

type Tracking = false | "core" | "selected";
type Status = "connecting" | "live" | "delayed" | "offline";
type Observed = { time: number; high: number; low: number };
type Feed = {
  ranges: Record<string, Observed>;
  status: Status;
  marketLive: boolean;
  trades: Trade[];
  largeTrades: Trade[];
  tickers: Ticker[];
  lagMs: number | null;
};

const empty: Feed = {
  ranges: {},
  status: "connecting",
  marketLive:false,
  trades: [],
  largeTrades: [],
  tickers: [],
  lagMs: null,
};
const emptyCandles: Candle[] = [];

async function get<T>(query: string, signal: AbortSignal): Promise<T> {
  const res = await fetch("/api/markets?" + query, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
  });
  if (!res.ok) throw new Error("Market feed unavailable");
  return res.json();
}

// Snapshots overlap the stream. Deduplicate using exchange IDs before applying
// a per-pair cap so that busy pairs cannot displace all quieter markets.
function merge(previous: Trade[], fresh: Trade[], count: number) {
  const seen = new Set<string>();
  const perPair = new Map<string, number>();
  return fresh
    .concat(previous)
    .sort((a, b) => b.time - a.time)
    .filter((trade) => {
      const n = perPair.get(trade.symbol) ?? 0;
      if (n >= count || seen.has(trade.id)) return false;
      seen.add(trade.id);
      perPair.set(trade.symbol, n + 1);
      return true;
    });
}

function subscribe(publish: (data: Feed) => void, selected: string) {
  let selectedSymbol = selected;
  const stable = new Set(TRACKED);
  const gatePairs = SYMBOLS.filter((s) => venue(s) === "Gate").map((s) => s + "_USDT");
  let gateSocket: WebSocket | null = null;
  let gateRetry: ReturnType<typeof setTimeout>;
  let lastGate = 0;
  let gateOpened = 0;
  let subscriptionId = 1;
  function updatePair(s: string, on: boolean) {
    if (stable.has(s)) return;
    if (venue(s) === "Binance" && socket?.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          method: on ? "SUBSCRIBE" : "UNSUBSCRIBE",
          params: [s.toLowerCase() + "usdt@aggTrade"],
          id: ++subscriptionId,
        }),
      );
    }
    if (venue(s) === "Gate" && gateSocket?.readyState === WebSocket.OPEN) {
      gateSocket.send(
        JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          channel: "spot.trades",
          event: on ? "subscribe" : "unsubscribe",
          payload: [s + "_USDT"],
        }),
      );
    }
  }
  const controller = new AbortController();
  const { signal } = controller;
  const quotes = new Map<string, Ticker>();
  const recent = new Map<string, Trade>();
  const ranges: Record<string, Observed> = {};
  const lags: number[] = [];
  const started = Date.now();
  let clockOffset: number | null = null;
  let lastSnapshot = 0;
  let lastMessage = 0;
  let lastMarket = 0;
  let connectedAt = 0;
  let failures = 0;
  let socket: WebSocket | null = null;
  let reconnect: ReturnType<typeof setTimeout>;
  let tracking: Tracking = false;
  let pending: Trade[] = [];
  let data = empty;
  let changed = false;

  // Approximate the exchange clock using the midpoint of the fastest /time
  // round-trip. A local clock offset can otherwise look like network latency.
  async function syncTime() {
    let fastest = 1200;
    for (let i = 0; i < 4 && !signal.aborted; i++) {
      try {
        const start = Date.now();
        const response = await fetch("https://data-api.binance.vision/api/v3/time", {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        });
        if (!response.ok) return;
        const { serverTime } = await response.json();
        const end = Date.now();
        if (Number.isSafeInteger(serverTime) && end - start < fastest) {
          fastest = end - start;
          clockOffset = serverTime - (start + end) / 2;
        }
      } catch {
        return;
      }
    }
  }

  const statsAt = new Map<string, number>();
  function setTicker(quote: Ticker) {
    const lastStats = statsAt.get(quote.symbol) ?? 0;
    const trade = recent.get(quote.symbol);
    if (lastStats > quote.asOf) return;
    statsAt.set(quote.symbol, quote.asOf);
    const newer = trade && trade.time > quote.asOf;
    quotes.set(quote.symbol, newer ? { ...quote, price: trade.price, asOf: trade.time } : quote);
    changed = true;
  }

  function addTrade(trade: Trade) {
    // Only the activity and order-flow pages render a trade tape. Always process
    // the quote and chart wicks below, including on paper trading and overview.
    if (tracking === "core" ? stable.has(trade.symbol) : tracking === "selected" && trade.symbol === selectedSymbol)
      pending.push(trade);
    // A rapid wick can occur between two renders. Save the bounds until
    // exchange candles refresh, including prices from overlapping backfills.
    for (const minutes of INTERVALS.keys()) {
      const key = trade.symbol + "-" + minutes;
      const time = Math.floor(trade.time / (minutes * 60000)) * minutes * 60;
      const prior = ranges[key];
      if (!prior || prior.time < time) ranges[key] = { time, high: trade.price, low: trade.price };
      else if (prior.time === time && (trade.price > prior.high || trade.price < prior.low)) {
        ranges[key] = {
          time,
          high: Math.max(prior.high, trade.price),
          low: Math.min(prior.low, trade.price),
        };
      }
    }
    const latest = recent.get(trade.symbol);
    if (latest && trade.time < latest.time) return;
    recent.set(trade.symbol, trade);
    const ticker = quotes.get(trade.symbol);
    if (ticker && ticker.asOf <= trade.time) {
      quotes.set(trade.symbol, { ...ticker, price: trade.price, asOf: trade.time });
    }
  }

  // Publish market prints without waiting for the one-second ticker update.
  // Coalesce quote changes into the next visual frame. Activity tables have a separate budget.
  let frame = 0;
  let lastTape = 0;
  function schedule() {
    if (!frame && !signal.aborted && !document.hidden)
      frame = requestAnimationFrame(() => {
        frame = 0;
        flush();
      });
  }
  function flush() {
    const now = Date.now();
    const streamFresh = now - lastMessage < 10000 && socket?.readyState === WebSocket.OPEN;
    const gateFresh = now - lastGate < 12000 && gateSocket?.readyState === WebSocket.OPEN;
    const primaryFresh = venue(selectedSymbol) === "Gate" ? gateFresh : streamFresh;
    const status: Status =
      primaryFresh && now - (quotes.get(selectedSymbol)?.asOf ?? 0) < 20000
        ? "live"
        : quotes.size &&
            now - Math.max(venue(selectedSymbol) === "Gate" ? lastGate : lastMessage, lastSnapshot) <
              30000
          ? "delayed"
          : now - started < 12000
            ? "connecting"
            : "offline";
    const updateTape = pending.length > 0 && now - lastTape >= 140;
    const marketLive=streamFresh && now-lastMarket < 10000;
    if (!changed && !updateTape && status === data.status && marketLive===data.marketLive) return;
    const sorted = lags.slice().sort((a, b) => a - b);
    const estimate = Math.round(sorted[Math.floor(sorted.length / 2)] + (clockOffset ?? 0));
    const large = updateTape && tracking === "core" ? pending.filter((item) => item.price * item.qty >= 10000) : [];
    data = {
      status,
      marketLive,
      ranges: { ...ranges },
      lagMs:
        venue(selectedSymbol) === "Binance" &&
        streamFresh &&
        sorted.length >= 5 &&
        clockOffset !== null &&
        estimate >= 0
          ? estimate
          : null,
      tickers: SYMBOLS.map((symbol) => quotes.get(symbol)).filter((t) => t !== undefined),
      trades: updateTape ? merge(data.trades, pending, 300) : data.trades,
      largeTrades: large.length ? merge(data.largeTrades, large, 100) : data.largeTrades,
    };
    if (updateTape) {
      pending = [];
      lastTape = now;
    }
    changed = false;
    publish(data);
  }

  function retry() {
    if (signal.aborted) return;
    clearTimeout(reconnect);
    reconnect = setTimeout(
      connect,
      Math.min(30000, 1500 * 2 ** Math.min(failures++, 5)) + Math.random() * 500,
    );
  }

  function connect() {
    if (signal.aborted) return;
    connectedAt = Date.now();
    lastMessage = 0;
    lastMarket = 0;
    lags.length = 0;
    let ws: WebSocket;
    try {
      ws = new WebSocket("wss://data-stream.binance.vision:443/ws");
    } catch {
      retry();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      const params = TRACKED.flatMap((symbol) => {
        const pair = symbol.toLowerCase() + "usdt";
        return [pair + "@ticker", pair + "@aggTrade"];
      });
      params.push("!miniTicker@arr");
      if (!stable.has(selectedSymbol) && venue(selectedSymbol) === "Binance")
        params.push(selectedSymbol.toLowerCase() + "usdt@aggTrade");
      ws.send(JSON.stringify({ method: "SUBSCRIBE", params, id: 1 }));
    };
    ws.onmessage = (event) => {
      if (signal.aborted || socket !== ws) return;
      const receipt = Date.now();
      let msg: unknown;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (Array.isArray(msg)) {
        for (const item of msg) {
          if (!isRow(item) || item.e !== "24hrMiniTicker") continue;
          const ticker = parseTicker(item);
          if (ticker && venue(ticker.symbol) === "Binance" && !stable.has(ticker.symbol))
            setTicker(ticker);
        }
        if (msg.some(item=>isRow(item) && item.e==="24hrMiniTicker")) lastMarket=receipt;
        lastMessage = receipt;
        return;
      }
      if (!isRow(msg)) return;
      if (msg.e === "24hrTicker") {
        const ticker = parseTicker(msg);
        if (ticker) setTicker(ticker);
      } else if (msg.e === "aggTrade") {
        const trade = parseTrade(baseAsset(msg.s), msg);
        if (trade) addTrade(trade);
      } else {
        if (msg.code !== undefined) ws.close();
        return;
      }
      const lag = receipt - Number(msg.E);
      if (Number.isFinite(lag)) {
        lags.push(lag);
        if (lags.length > 31) lags.shift();
      }
      lastMessage = receipt;
      changed = true;
      if (msg.s === selectedSymbol + "USDT") schedule();
      failures = 0;
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      retry();
    };
  }

  function openGate() {
    if (signal.aborted || !gatePairs.length) return;
    gateOpened = Date.now();
    lastGate = 0;
    let ws: WebSocket;
    try {
      ws = new WebSocket("wss://api.gateio.ws/ws/v4/");
    } catch {
      gateRetry = setTimeout(openGate, 10000);
      return;
    }
    gateSocket = ws;
    ws.onopen = () => {
      for (let i = 0; i < gatePairs.length; i += 25)
        ws.send(
          JSON.stringify({
            time: Math.floor(Date.now() / 1000),
            channel: "spot.tickers",
            event: "subscribe",
            payload: gatePairs.slice(i, i + 25),
          }),
        );
      if (venue(selectedSymbol) === "Gate") updatePair(selectedSymbol, true);
    };
    ws.onmessage = (e) => {
      if (signal.aborted || gateSocket !== ws) return;
      let msg: unknown;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!isRow(msg) || msg.event !== "update" || !isRow(msg.result)) return;
      const r = msg.result;
      const s = String(r.currency_pair).replace(/_USDT$/, "");
      if (venue(s) !== "Gate") return;
      const time = Number(msg.time_ms ?? Number(msg.time) * 1000);
      if (!Number.isFinite(time)) return;
      if (msg.channel === "spot.tickers") {
        const quote = {
          symbol: s,
          price: Number(r.last),
          volume: Number(r.quote_volume),
          change: Number(r.change_percentage),
          high: Number(r.high_24h),
          low: Number(r.low_24h),
          asOf: time,
        };
        if (
          [quote.price, quote.low, quote.high, quote.volume, quote.change].every(Number.isFinite) &&
          quote.price > 0 &&
          quote.low > 0 &&
          quote.high >= quote.low &&
          quote.volume >= 0
        )
          setTicker(quote);
      } else if (msg.channel === "spot.trades" && s === selectedSymbol) {
        const trade = gateTrade(s, r);
        if (!trade) return;
        addTrade(trade);
        changed = true;
      }
      lastGate = Date.now();
      if (s === selectedSymbol) schedule();
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (ws === gateSocket && !signal.aborted) {
        gateSocket = null;
        gateRetry = setTimeout(openGate, 5000);
      }
    };
  }

  let fetching = false;
  async function snapshot() {
    if (fetching || signal.aborted) return;
    fetching = true;
    try {
      const { tickers } = await get<{ tickers: Ticker[] }>("kind=tickers", signal);
      if (signal.aborted) return;
      for (const ticker of tickers) setTicker(ticker);
      lastSnapshot = Date.now();
      flush();
    } catch {
      /* The socket can still supply tickers. */
    } finally {
      fetching = false;
    }
  }

  const busy = new Set<number | string>();
  async function seed(group: number | string) {
    if (busy.has(group) || signal.aborted) return;
    busy.add(group);
    try {
      const query = typeof group === "string" ? "symbol=" + encodeURIComponent(group) : "group=" + group;
      const { trades } = await get<{ trades: Trade[] }>("kind=trades&" + query, signal);
      if (signal.aborted || (typeof group === "string" && group !== selectedSymbol)) return;
      for (const trade of trades.reverse()) addTrade(trade);
      changed = true;
    } catch {
      /* A group of fills must not block the rest of the market. */
    } finally {
      busy.delete(group);
    }
  }

  connect();
  openGate();
  void syncTime();
  const calibration = setInterval(syncTime, 300000);
  void snapshot();
  const groups: ReturnType<typeof setTimeout>[] = [];
  function monitor(enabled: Tracking) {
    if (enabled === tracking) return;
    pending = [];
    // Release up to 6,000 cached fills when leaving a tape view.
    if (data.trades.length || data.largeTrades.length) {
      data = { ...data, trades: [], largeTrades: [] };
      changed = true;
      schedule();
    }
    if (enabled === "core") {
      // Fetch history only when an activity page actually needs it.
      [0, 1, 2, 3].forEach((group) => groups.push(setTimeout(() => void seed(group), group * 350)));
    }
    if (enabled !== "core") groups.splice(0).forEach(clearTimeout);
    tracking = enabled;
    if (enabled === "selected") void seed(selectedSymbol);
  }
  const batch = setInterval(flush, 150);
  let group = 0;
  const backup = setInterval(() => {
    const now = Date.now();
    if (socket && now - (lastMessage || connectedAt) > 15000) {
      socket.close();
      socket = null;
      retry();
    }
    if (gateSocket && now - (lastGate || gateOpened) > 18000) gateSocket.close();
    const quiet = now - (quotes.get(selectedSymbol)?.asOf ?? 0) > 12000;
    if ((quiet || (gatePairs.length && now - lastGate > 10000)) && now - lastSnapshot > 12000)
      void snapshot();
    if (
      tracking === "selected" &&
      now - (venue(selectedSymbol) === "Gate" ? lastGate : lastMessage) > 5000
    )
      void seed(selectedSymbol);
    if (!socket || now - lastMessage > 5000) {
      if (now - lastSnapshot >= 9000) void snapshot();
      if (tracking === "core") void seed(group++ % 4);
    } else if (
      now - lastSnapshot > 60000 ||
      (quotes.size < SYMBOLS.length && now - lastSnapshot > 12000)
    ) {
      void snapshot();
    }
  }, 5000);
  function resume() {
    if (document.visibilityState === "visible") {
      cancelAnimationFrame(frame);
      frame = 0;
      flush();
      if (Date.now() - lastMessage > 5000) void snapshot();
    }
  }
  document.addEventListener("visibilitychange", resume);
  return {
    monitor,
    select(next: string) {
      if (next === selectedSymbol) return;
      updatePair(selectedSymbol, false);
      selectedSymbol = next;
      if (tracking === "selected") {
        pending = [];
        data = { ...data, trades: [], largeTrades: [] };
      }
      updatePair(next, true);
      if (tracking === "selected") void seed(next);
      changed = true;
      schedule();
    },
    stop() {
      controller.abort();
      gateSocket?.close();
      clearTimeout(gateRetry);
      socket?.close();
      groups.forEach(clearTimeout);
      clearTimeout(reconnect);
      cancelAnimationFrame(frame);
      clearInterval(batch);
      clearInterval(calibration);
      clearInterval(backup);
      document.removeEventListener("visibilitychange", resume);
    },
  };
}

export function useMarket(
  symbol: string,
  interval: number,
  needsChart = true,
  trackTrades: Tracking = false,
) {
  const [feed, setFeed] = useState<Feed>(empty);
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<{ key: string; rows: Candle[] }>();
  const retry = useCallback(() => {
    setFeed(empty);
    setAttempt((n) => n + 1);
  }, []);
  const key = symbol + "-" + interval + "-" + attempt;

  const stream = useRef<ReturnType<typeof subscribe> | null>(null);
  const selectedRef = useRef(symbol);
  const trackRef = useRef(trackTrades);
  useEffect(() => {
    trackRef.current = trackTrades;
    stream.current?.monitor(trackTrades);
  }, [trackTrades]);
  useEffect(() => {
    selectedRef.current = symbol;
    stream.current?.select(symbol);
  }, [symbol]);
  useEffect(() => {
    const start = setTimeout(() => {
      stream.current = subscribe(setFeed, selectedRef.current);
      stream.current.monitor(trackRef.current);
    }, 0);
    return () => {
      clearTimeout(start);
      stream.current?.stop();
      stream.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    if (!needsChart) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let current: Candle[] = [];
    let busy = false;
    const query = "kind=candles&symbol=" + encodeURIComponent(symbol) + "&interval=" + interval;

    async function loadCandles(suffix = "") {
      const data = await get<{ symbol: string; interval: number; candles: Candle[] }>(
        query + suffix,
        signal,
      );
      if (data.symbol !== symbol || data.interval !== interval || !Array.isArray(data.candles)) {
        throw new Error("Unexpected chart response");
      }
      return data.candles;
    }

    async function refresh() {
      if (busy || signal.aborted || document.hidden) return;
      busy = true;
      clearTimeout(timer);
      try {
        let rows: Candle[] | null = null;
        if (current.length >= 6) {
          rows = extendChart(current, await loadCandles("&limit=4"), interval);
        }
        rows ??= await loadCandles();
        if (!signal.aborted) {
          current = rows;
          setHistory({ key, rows });
        }
      } catch {
        if (!signal.aborted) setHistory((old) => (old?.key === key ? old : { key, rows: [] }));
      } finally {
        busy = false;
        if (!signal.aborted && !document.hidden) {
          const untilNextBar = interval * 60000 - (Date.now() % (interval * 60000));
          timer = setTimeout(refresh, Math.min(20000, untilNextBar + 1500));
        }
      }
    }
    timer = setTimeout(refresh, 0);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [symbol, interval, key, needsChart]);

  const rows = history?.key === key ? history.rows : emptyCandles;
  const quote = feed.tickers.find((t) => t.symbol === symbol);
  const price = quote?.price;
  const asOf = quote?.asOf;
  const observed = feed.ranges[symbol + "-" + interval];
  const candles = useMemo(() => {
    const last = rows.at(-1);
    if (!last || !price || !asOf) return rows;
    const start = Math.floor(asOf / (interval * 60000)) * interval * 60;
    if (last.closed === true || start !== last.time) return rows;
    // Only adjust the developing candle. Its exchange OHLCV is reconciled
    // every 20 seconds. Closed bars used for backtesting remain untouched.
    const range = observed?.time === start ? observed : last;
    const high = Math.max(range.high, last.high, price);
    const low = Math.min(range.low, last.low, price);
    if (last.close === price && high === last.high && low === last.low) return rows;
    const active = { ...last, close: price, high, low };
    return [...rows.slice(0, -1), active];
  }, [rows, interval, price, asOf, observed]);

  const { tickers, trades, largeTrades, status, marketLive, lagMs } = feed;
  return { tickers, trades, largeTrades, status, marketLive, lagMs, candles, loading: history?.key !== key, retry };
}
