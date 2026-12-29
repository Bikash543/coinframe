"use client";

import { observePaperSymbols, preferTrade, publishPaperQuote } from "./paperPrices";
import { createCurrentPrice, type CurrentPrice } from "./currentPrice";
import { bybitClock } from "./bybitPublic";
import { createFeedTiming, type FeedDelays } from "./feedTiming";
import { spotConnection, recentFeatured } from "./marketSocket";
import { quietPairSnapshot, requestCandles } from "./binancePublic";
import { chartCache } from "./chartCache";
import { mergeLiveCandle, readLiveCandle, reconcileLiveChart, type LiveCandle } from "./liveCandle";
import { applyChartPrint, type Observed } from "./chartPrint";
import { extendChart } from "./extendChart";
import {
  bybitStream, feedHealth, spotBook, spotSnapshots,
  type MarketStatus, type VenueStatus,
} from "./spotFeed";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import {
  baseAsset,
  gateTrade,
  INTERVALS,
  isRow,
  listed,
  sourceTicker,
  validSpot,
  parseTrade,
  SYMBOLS,
  TRACKED,
  venue,
  type Candle,
  type Ticker,
  type Trade,
} from "./market";

type Status = MarketStatus;

type Feed = {
  ranges: Record<string, Observed>;
  status: Status;
  online: boolean;
  boardStatus: MarketStatus;
  venues: VenueStatus;
  marketLive: boolean;
  display: Ticker[];
  displayed?: Ticker;
  primaryRows: Ticker[];
  tickers: Ticker[];
  lagMs: number | null;
  delays: FeedDelays;
};

const empty: Feed = {
  ranges: {},
  status: "connecting",
  online: true,
  boardStatus: "connecting",
  venues: { Binance: "connecting", Bybit: "connecting", Gate: "connecting" },
  marketLive: false,
  display: [],
  primaryRows: [],
  tickers: [],
  lagMs: null,
  delays: { Binance: null, Bybit: null, Gate: null },
};
const emptyCandles: Candle[] = [];

export function subscribeToMarkets(
  publish: (data: Feed) => void,
  selected: string,
  priceFeed: CurrentPrice,
) {
  let selectedSymbol = selected;
  const stable = new Set(TRACKED);
  const gatePairs = SYMBOLS.filter((s) => venue(s) === "Gate").map((s) => s + "_USDT");
  let gateSocket: WebSocket | null = null;
  let gateRetry: ReturnType<typeof setTimeout>;
  let lastGate = 0;
  let gateOpened = 0;
  let gateBackup = "";
  let subscriptionId = 1;
  let paperSymbols = new Set<string>();
  // Full trade streams are high-volume. Keep the selected pair, alerts and
  // open paper tickets hot. Never subscribe to all 20 markets for raw trades.
  let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  let lastReconcile = 0;
  let subscribed = new Set<string>();
  let chart:
    | { symbol: string; interval: number; stream: string; receive: (next: LiveCandle) => void }
    | undefined;
  let activeChart = "";
  const wantedChart = () => (chart && chart.symbol === selectedSymbol ? chart.stream : "");
  // The mini-ticker batch only includes changed markets. Request a focused
  // ticker alongside trades for watched symbols outside the fixed core.
  function tradeStreams(symbol: string) {
    const pair = symbol.toLowerCase() + "usdt";
    return stable.has(symbol) ? [pair + "@aggTrade"] : [pair + "@aggTrade", pair + "@ticker"];
  }
  function desiredPairs() {
    return new Set([selectedSymbol,...paperSymbols]);
  }
  function reconcile() {
    clearTimeout(reconcileTimer);
    reconcileTimer = undefined;
    if (signal.aborted) return;
    const wanted = desiredPairs();
    const nextChart = wantedChart();
    let sent = false;
    for (const on of [true, false]) {
      const pairs = on
        ? [...wanted].filter((s) => !subscribed.has(s))
        : [...subscribed].filter((s) => !wanted.has(s));
      const params = pairs
        .filter((s) => venue(s) === "Binance")
        .flatMap(tradeStreams);
      const extra = on ? nextChart : activeChart;
      if (extra && nextChart !== activeChart) params.push(extra);
      if (params.length && socket?.readyState === WebSocket.OPEN) {
        sent = true;
        socket.send(
          JSON.stringify({ method: on ? "SUBSCRIBE" : "UNSUBSCRIBE", params, id: ++subscriptionId }),
        );
      }
      const gate = pairs.filter((s) => venue(s) === "Gate");
      if (gate.length && gateSocket?.readyState === WebSocket.OPEN) {
        sent = true;
        for (const s of gate) gateSubscription(s, on);
      }
    }
    if (syncGateBackup()) sent = true;
    if (!document.hidden && navigator.onLine !== false) syncBybit(Date.now());
    subscribed = wanted;
    activeChart = nextChart;
    if (sent) lastReconcile = Date.now();
  }
  function queueReconcile() {
    if (reconcileTimer !== undefined) return;
    // Coalesce fast symbol changes into one add and one remove message.
    reconcileTimer = setTimeout(reconcile, Math.max(0, lastReconcile + 650 - Date.now()));
  }
  // One standby ticker on the existing socket keeps a quiet selection
  // covered without polling the full Gate board or subscribing to trades.
  function syncGateBackup() {
    if (gateSocket?.readyState !== WebSocket.OPEN) return false;
    const next = venue(selectedSymbol) === "Binance" && listed(selectedSymbol, "Gate") ? selectedSymbol : "";
    if (next === gateBackup) return false;
    if (gateBackup) gateSubscription(gateBackup, false, "spot.tickers");
    if (next) gateSubscription(next, true, "spot.tickers");
    gateBackup = next;
    return true;
  }
  function gateSubscription(s: string, on: boolean, channel = "spot.trades") {
    gateSocket?.send(
      JSON.stringify({
        time: Math.floor(Date.now() / 1000),
        channel,
        event: on ? "subscribe" : "unsubscribe",
        payload: [s + "_USDT"],
      }),
    );
  }
  const controller = new AbortController();
  const { signal } = controller;
  const quotes = new Map<string, Ticker>();
  const recent = new Map<string, Trade>();
  const ranges: Record<string, Observed> = {};
  const timing = createFeedTiming();
  const updated = new Set<string>();
  const started = Date.now();
  let calibrating = false;
  let calibratedAt = 0;
  let retryClockAt = 0;
  const alternatives = spotBook();
  const snapshotsAt = { Binance: 0, Bybit: 0, Gate: 0 };
  let primaryRevision = 0,
    lastPrimary = -1,
    lastBoard = 0,
    lastPublish = 0;
  let lastBackup = -1;
  const streamedAt = new Map<string, number>();
  let gateFailures = 0;
  let lastMessage = 0;
  let lastMarket = 0;
  let connectedAt = 0;
  let failures = 0;
  let socket: WebSocket | null = null;
  let reconnect: ReturnType<typeof setTimeout>;
  let connectDeadline: ReturnType<typeof setTimeout>;
  let data = empty;
  let changed = false;

  // Approximate the exchange clock using the midpoint of the fastest /time
  // round-trip. A local clock offset can otherwise look like network latency.
  async function syncTime() {
    if (document.hidden || navigator.onLine === false || calibrating || signal.aborted) return;
    calibrating = true;
    // A cold TLS handshake can make the first midpoint very inaccurate.
    // Require two measurements, and use the fastest completed round trip.
    const clock = async () => {
      const response = await fetch("https://data-api.binance.vision/api/v3/time", {
        cache: "no-store", credentials: "omit", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      });
      if (!response.ok) return;
      const body = await response.json();
      return body?.serverTime;
    };
    for (const read of [clock, () => bybitClock(signal)]) {
      let fastest = 900, offset = 0, samples = 0;
      for (let i = 0; i < 3 && !signal.aborted && !document.hidden; i++) {
        const start = Date.now();
        const serverTime = await read().catch(() => undefined);
        const end = Date.now();
        if (!Number.isSafeInteger(serverTime) || serverTime <= 0) break;
        if (end < start || end - start >= 900) continue;
        samples++;
        if (end - start < fastest) {
          fastest = end - start;
          offset = serverTime - (start + end) / 2;
        }
      }
      if (samples >= 2) {
        timing.calibrate(offset);
        calibratedAt = Date.now();
        break;
      }
    }
    retryClockAt = Date.now() + 60000;
    calibrating = false;
  }

  const statsAt = new Map<string, number>();
  function setTicker(quote: Ticker, streamed = false) {
    const source = venue(quote.symbol);
    const now = Date.now();
    if (
      navigator.onLine === false ||
      quote.snapshotOnly ||
      !validSpot(quote, source, now) ||
      (streamed && now - quote.asOf > (source === "Binance" ? 9000 : 12000))
    )
      return false;
    if ((statsAt.get(quote.symbol) ?? 0) > quote.asOf) return false;
    statsAt.set(quote.symbol, quote.asOf);
    const trade = recent.get(quote.symbol);
    const previous = quotes.get(quote.symbol);
    // Keep the newest trade even if the slower 24h snapshot just arrived.
    // Do not rewind the price clock to an older trade with the same price.
    const newer = trade && trade.time >= (previous?.asOf ?? 0) && preferTrade(trade, quote);
    if (!newer && previous && previous.asOf > quote.asOf) return false;
    const next = newer
      ? {
          ...quote,
          source,
          statsAsOf: Math.min(quote.asOf, trade.time),
          price: trade.price,
          asOf: trade.time,
        }
      : quote.source === source
        ? quote
        : { ...quote, source };
    if (streamed) streamedAt.set(quote.symbol, next.asOf);
    quotes.set(quote.symbol, next);
    updated.add(quote.symbol);
    if (streamed) scheduleBoard();
    if (quote.symbol === selectedSymbol) priceFeed.put(source, next, ranges);
    if (
      now - next.asOf < 30000 &&
      !newer &&
      (!previous || previous.asOf < next.asOf || previous.price !== next.price)
    )
      publishPaperQuote(next);
    primaryRevision++;
    changed = true;
    return true;
  }

  function addTrade(trade: Trade) {
    if (
      navigator.onLine === false ||
      !Number.isSafeInteger(trade.time) ||
      trade.time > Date.now() + 5000
    )
      return;
    // Only the chart needs intrabar wicks. Other watched markets still
    // publish every fresh print for alerts and paper exits.
    if (trade.symbol===selectedSymbol) for (const minutes of INTERVALS.keys()) {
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
    if (Date.now() - trade.time > 12000) return;
    const latest = recent.get(trade.symbol);
    if (latest) {
      if (trade.time < latest.time || trade.id === latest.id) return;
      // Exchanges can publish several trades in one millisecond. Compare
      // their decimal sequences without rounding large Gate IDs to numbers.
      if (trade.time === latest.time) {
        const a = trade.id.slice(trade.symbol.length + 1);
        const b = latest.id.slice(trade.symbol.length + 1);
        if (a.length < b.length || (a.length === b.length && a < b)) return;
      }
    }
    recent.set(trade.symbol, trade);
    const ticker = quotes.get(trade.symbol);
    if (ticker && ticker.asOf > trade.time) return;
    const print = { symbol: trade.symbol, price: trade.price, asOf: trade.time };
    if (ticker) {
      updated.add(trade.symbol);
      scheduleBoard();
      quotes.set(trade.symbol, { ...ticker, statsAsOf: ticker.statsAsOf ?? ticker.asOf, ...print });
      primaryRevision++;
      changed = true;
    }
    streamedAt.set(trade.symbol, trade.time);
    publishPaperQuote(print);
    if (trade.symbol === selectedSymbol) priceFeed.put(venue(trade.symbol), print, ranges);
  }

  // Execution and the selected chart have already consumed the tick.
  // Bound the rest of the dashboard's wait even on a single isolated print.
  let frame = 0;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let boardTimer: ReturnType<typeof setTimeout> | undefined;
  // Coalesce the 500-market list independently of the order engine. Schedule
  // on arrival so an isolated unselected quote does not wait for a poll.
  const boardInterval = 40;
  function scheduleBoard() {
    if (boardTimer !== undefined || signal.aborted || document.hidden) return;
    const remaining = lastBoard + boardInterval - Date.now();
    if (remaining <= 0) {
      if (!frame) {
        clearTimeout(trailing);
        nextFrame();
      }
      return;
    }
    boardTimer = setTimeout(() => {
      boardTimer = undefined;
      if (!frame && !document.hidden && !signal.aborted) {
        clearTimeout(trailing);
        nextFrame();
      }
    }, remaining);
  }
  function nextFrame() {
    trailing = undefined;
    if (frame || signal.aborted || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      flush();
    });
  }
  function schedule() {
    if (frame || signal.aborted || document.hidden) return;
    const current = quotes.get(selectedSymbol);
    const moved = current && (current.symbol !== data.displayed?.symbol || current.price !== data.displayed.price);
    const due = lastPublish + 34 - Date.now();
    if (due <= 0) {
      clearTimeout(trailing);
      nextFrame();
    } else if (moved && trailing === undefined) {
      trailing = setTimeout(nextFrame,due);
    }
  }
  // Reuse the ordered array and slot map for sparse single-market changes.
  // Never mutate an array or a ticker already handed to a React consumer.
  const slots = new Map<string,number>();
  function primarySnapshot(){
    if (!updated.size) return data.tickers;
    let next:Ticker[];
    if (slots.size === quotes.size && updated.size <= 32) {
      next = data.tickers.slice();
      for(const symbol of updated) next[slots.get(symbol)!]=quotes.get(symbol)!;
    } else {
      next = SYMBOLS.map(symbol=>quotes.get(symbol)).filter(t=>t!==undefined);
      slots.clear();
      next.forEach((q,i)=>slots.set(q.symbol,i));
    }
    updated.clear();
    return next;
  }
  function flush(boardNow = false) {
    if (signal.aborted || document.hidden) return;
    const now = Date.now();
    const online = navigator.onLine !== false;
    const streamFresh = online && now - lastMessage < 7500 && socket?.readyState === WebSocket.OPEN;
    const gateFresh = online && now - lastGate < 10000 && gateSocket?.readyState === WebSocket.OPEN;
    const home = venue(selectedSymbol);
    const current = quotes.get(selectedSymbol);
    const streams = { Binance: streamFresh, Bybit: bybit.fresh(now), Gate: gateFresh };
    const health = feedHealth(now, started, online, streams, snapshotsAt);
    // Give a new socket time to establish. After a failure, let a validated
    // backup take over on the next frame, even while REST still succeeds.
    const liveBackup = online && !streamFresh && (lastMessage || failures || now - started > 1800)
      ? streams : undefined;
    const displayed = alternatives.choose(selectedSymbol, current, now, liveBackup);
    const sameHealth = health.status === data.boardStatus &&
      health.venues.Binance === data.venues.Binance &&
      health.venues.Bybit === data.venues.Bybit &&
      health.venues.Gate === data.venues.Gate;
    const hasStream =
      (home === "Gate" ? gateFresh : streamFresh) && now - (streamedAt.get(selectedSymbol) ?? 0) < 15000;
    const status: Status = !online
      ? "offline"
      : hasStream && current && now - current.asOf < 15000
        ? "live"
        : current && now - current.asOf < 30000
          ? "delayed"
          : now - started < 9000
            ? "connecting"
            : "offline";
    const marketLive = streamFresh && now - lastMarket < 7500;
    // Avoid sorting 500 markets on every trade. An incoming REST batch or the
    // first price for this market bypasses the normal table refresh budget.
    const newBoard =
      boardNow || !sameHealth || !lastBoard || now - lastBoard >= boardInterval || (!data.displayed && !!displayed);
    const boardDirty = lastPrimary !== primaryRevision || lastBackup !== alternatives.sequence();
    const ageOut = now - lastBoard >= 1000;
    if (
      online === data.online &&
      sameHealth &&
      !changed &&
      status === data.status &&
      marketLive === data.marketLive &&
      displayed === data.displayed &&
      !(newBoard && boardDirty) &&
      !ageOut
    )
      return;

    const tickers = primarySnapshot();
    let display = data.display;
    let primaryRows = data.primaryRows;
    if (newBoard && (boardDirty || ageOut || boardNow || !sameHealth)) {
      const next = SYMBOLS.map((symbol) => alternatives.choose(symbol, quotes.get(symbol), now, liveBackup)).filter(
        (t) => t !== undefined,
      );
      if (display.length !== next.length || next.some((q, i) => q !== display[i])) display = next;
      if (lastPrimary !== primaryRevision) primaryRows = tickers;
      lastPrimary = primaryRevision;
      lastBackup = alternatives.sequence();
      lastBoard = now;
      clearTimeout(boardTimer);
      boardTimer = undefined;
    }
    if (
      online === data.online &&
      sameHealth &&
      !changed &&
      status === data.status &&
      marketLive === data.marketLive &&
      displayed === data.displayed &&
      display === data.display &&
      primaryRows === data.primaryRows &&
      !ageOut
    )
      return;
    const delays = {
      Binance: streamFresh ? timing.read("Binance", now) : null,
      Bybit: health.venues.Bybit === "live" ? timing.read("Bybit", now) : null,
      Gate: gateFresh ? timing.read("Gate", now) : null,
    };
    data = {
      status,
      online,
      boardStatus: health.status,
      venues: sameHealth ? data.venues : health.venues,
      marketLive,
      display,
      displayed,
      primaryRows,
      ranges: changed ? { ...ranges } : data.ranges,
      delays,
      lagMs: hasStream ? delays[home]?.median ?? null : null,
      tickers,
    };
    changed = false;
    lastPublish = now;
    publish(data);
  }

  function retry() {
    if (signal.aborted) return;
    clearTimeout(connectDeadline);
    clearTimeout(reconnect);
    if (navigator.onLine === false) return;
    reconnect = setTimeout(
      connect,
      Math.min(30000, 350 * 2 ** Math.min(failures++, 7)) + Math.random() * 250,
    );
  }

  function connect() {
    if (signal.aborted || socket || navigator.onLine === false) return;
    connectedAt = Date.now();
    lastMessage = 0;
    lastMarket = 0;
    timing.clear("Binance");
    let ws: WebSocket;
    try {
      ws = spotConnection(failures);
    } catch {
      retry();
      return;
    }
    socket = ws;
    clearTimeout(connectDeadline);
    // Some networks leave a handshake pending for many seconds without
    // reporting an error. Bound that wait independently of ticker freshness.
    connectDeadline = setTimeout(() => {
      if (signal.aborted || socket !== ws || ws.readyState === WebSocket.OPEN) return;
      socket = null;
      ws.close();
      retry();
    }, 4200);
    const attach = () => {
      if (socket !== ws || signal.aborted || ws.readyState !== WebSocket.OPEN) return;
      clearTimeout(connectDeadline);
      const params = TRACKED.map((symbol) => symbol.toLowerCase() + "usdt@ticker");
      params.push("!miniTicker@arr");
      activeChart = wantedChart();
      if (activeChart) params.push(activeChart);
      const wanted = desiredPairs();
      for (const symbol of wanted)
        if (venue(symbol) === "Binance") params.push(...tradeStreams(symbol));
      // Only replace this venue's subscriptions. Its peer may still be pending.
      subscribed = new Set([...subscribed].filter((s) => venue(s) === "Gate"));
      for (const symbol of wanted) if (venue(symbol) === "Binance") subscribed.add(symbol);
      ws.send(JSON.stringify({ method: "SUBSCRIBE", params, id: 1 }));
    };
    if (ws.readyState === WebSocket.OPEN) attach();
    else ws.onopen = attach;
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
        let fresh = false;
        for (const item of msg) {
          if (!isRow(item) || item.e !== "24hrMiniTicker") continue;
          const ticker = sourceTicker("Binance", item, receipt);
          if (!ticker || stable.has(ticker.symbol) || !setTicker(ticker, true)) continue;
          if (receipt - ticker.asOf < 9000) fresh = true;
          if (ticker.symbol === selectedSymbol) {
            timing.record("Binance", receipt, item.E);
            schedule();
          }
        }
        if (fresh) {
          lastMarket = lastMessage = receipt;
          failures = 0;
        }
        return;
      }
      if (!isRow(msg)) return;
      if (msg.e === "kline") {
        if (
          chart &&
          !document.hidden &&
          navigator.onLine !== false &&
          chart.symbol === selectedSymbol &&
          chart.stream === activeChart
        ) {
          const packet = readLiveCandle(msg, selectedSymbol, chart.interval, receipt);
          if (packet) chart.receive(packet);
        }
        return;
      }
      if (msg.e === "24hrTicker") {
        const ticker = sourceTicker("Binance", msg, receipt);
        if (!ticker || (!stable.has(ticker.symbol) && !subscribed.has(ticker.symbol)) ||
          !setTicker(ticker, true) || receipt - ticker.asOf > 9000) return;
      } else if (msg.e === "aggTrade") {
        const trade = parseTrade(baseAsset(msg.s), msg);
        if (
          !trade ||
          !listed(trade.symbol, "Binance") ||
          !subscribed.has(trade.symbol) ||
          receipt - trade.time > 9000 ||
          trade.time > receipt + 5000
        )
          return;
        addTrade(trade);
      } else {
        if (msg.code !== undefined) ws.close();
        return;
      }
      if (msg.s === selectedSymbol + "USDT") timing.record("Binance", receipt, msg.E);
      lastMessage = receipt;
      if (msg.s === selectedSymbol + "USDT") schedule();
      failures = 0;
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      retry();
      nextFrame();
    };
  }

  function openGate() {
    if (signal.aborted || gateSocket || navigator.onLine === false || !gatePairs.length) return;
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
    timing.clear("Gate");
    ws.onopen = () => {
      if (gateSocket !== ws || signal.aborted) return;
      gateBackup = "";
      syncGateBackup();
      for (let i = 0; i < gatePairs.length; i += 25)
        ws.send(
          JSON.stringify({
            time: Math.floor(Date.now() / 1000),
            channel: "spot.tickers",
            event: "subscribe",
            payload: gatePairs.slice(i, i + 25),
          }),
        );
      subscribed = new Set([...subscribed].filter((s) => venue(s) === "Binance"));
      for (const symbol of desiredPairs())
        if (venue(symbol) === "Gate") {
          gateSubscription(symbol, true);
          subscribed.add(symbol);
        }
    };
    ws.onmessage = (e) => {
      if (signal.aborted || gateSocket !== ws) return;
      const receipt = Date.now();
      let msg: unknown;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!isRow(msg) || msg.event !== "update" || !isRow(msg.result)) return;
      const r = msg.result;
      const s = String(r.currency_pair).replace(/_USDT$/, "");
      const standby = s === selectedSymbol && s === gateBackup && msg.channel === "spot.tickers";
      if (!standby && venue(s) !== "Gate") return;
      const time = Number(msg.time_ms ?? Number(msg.time) * 1000);
      if (!Number.isFinite(time)) return;
      if (msg.channel === "spot.tickers") {
        const quote = sourceTicker("Gate", r, time);
        if (!quote || Date.now() - time > 12000) return;
        if (standby) {
          if (!alternatives.put("Gate", quote, Date.now(), true)) return;
          priceFeed.put("Gate", quote);
          scheduleBoard();
        } else if (!setTicker(quote, true)) return;
      } else if (msg.channel === "spot.trades" && (s === selectedSymbol || paperSymbols.has(s))) {
        const trade = gateTrade(s, r);
        if (!trade || Date.now() - trade.time > 12000 || trade.time > Date.now() + 5000) return;
        addTrade(trade);
      } else return;
      gateFailures = 0;
      lastGate = receipt;
      if (s === selectedSymbol) {
        // Gate's seconds-only timestamp cannot resolve millisecond latency.
        if (msg.time_ms != null) timing.record("Gate", receipt, time);
        schedule();
      }
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (ws === gateSocket && !signal.aborted) {
        gateSocket = null;
        gateRetry = setTimeout(
          openGate,
          Math.min(30000, 750 * 2 ** Math.min(gateFailures++, 6)) + Math.random() * 350,
        );
      }
    };
  }

  const snapshots = spotSnapshots((source, rows) => {
    if (navigator.onLine === false) return;
    for (const row of rows) {
      snapshotsAt[source] = Math.max(snapshotsAt[source], row.statsAsOf ?? row.asOf);
      if (source === venue(row.symbol)) setTicker(row);
      else if (alternatives.put(source, row, Date.now()) && row.symbol === selectedSymbol)
        priceFeed.put(source, row);
    }
    flush(true);
  }, signal);
  const bybit = bybitStream((row, receipt) => {
    if (!alternatives.put("Bybit", row, receipt, true)) return;
    scheduleBoard();
    if (row.symbol === selectedSymbol) {
      timing.record("Bybit", receipt, row.asOf);
      priceFeed.put("Bybit", row);
      schedule();
    }
  }, () => timing.clear("Bybit"));
  const updateQuietPair = quietPairSnapshot((row) => {
    if (navigator.onLine === false || document.hidden || row.symbol !== selectedSymbol) return;
    // Only the display book sees this snapshot. Never advance the clock on
    // the execution stream or overwrite a trade in the selected price feed.
    if (alternatives.put("Binance", row, Date.now())) {
      snapshotsAt.Binance = Math.max(snapshotsAt.Binance, row.asOf);
      flush(true);
    }
  }, signal);
  // A liquid anchor distinguishes a quiet selection from a dead connection.
  // Keep the chosen pair hot even while the primary feed is healthy.
  const bybitPairs = ["BTC", ...SYMBOLS.filter((s) => venue(s) === "Gate" && listed(s, "Bybit"))];
  function syncBybit(now: number) {
    const standby = now - lastMessage >= 6500 && now - started > 1800;
    bybit.update(document.hidden ? [] : [selectedSymbol, ...bybitPairs, ...(standby ? TRACKED : [])], now);
  }
  function refreshBackups(now: number, urgent = false) {
    if (navigator.onLine === false || signal.aborted || (document.hidden && !paperSymbols.size)) return;
    const binanceUp = now - lastMessage < 6500 && socket?.readyState === WebSocket.OPEN;
    const gateUp = now - lastGate < 8500 && gateSocket?.readyState === WebSocket.OPEN;
    const current = quotes.get(selectedSymbol);
    const quiet = now - (current?.statsAsOf ?? current?.asOf ?? 0) > 10000;
    void updateQuietPair(selectedSymbol, !document.hidden && quiet);
    const shown = alternatives.choose(selectedSymbol, current, now);
    const backupNeeded = quiet && !(shown && (
      (shown.snapshotOnly && now - shown.asOf < 15000) || alternatives.streaming(shown, now)
    ));
    syncBybit(now);
    snapshots.update(
      now,
      binanceUp,
      gateUp && !(quiet && venue(selectedSymbol) === "Gate"),
      bybit.fresh(now),
      selectedSymbol,
      urgent,
      backupNeeded,
    );
  }

  const stopWatching = observePaperSymbols((symbols) => {
    paperSymbols = new Set([...symbols].filter((s) => SYMBOLS.includes(s)));
    queueReconcile();
  });
  function start() {
    if (signal.aborted || navigator.onLine === false) return;
    // Reuse only a very recent public landing quote in the selected price
    // display. Paper orders, alerts and live status require a new message.
    const landing = recentFeatured(selectedSymbol, Date.now());
    if (landing && validSpot(landing, "Binance", Date.now())) priceFeed.put("Binance", landing);
    connect();
    openGate();
    snapshots.start();
    // Bring the eligible Bybit markets online alongside their first snapshot.
    // A stalled primary handshake should not cost another polling cycle.
    if (!document.hidden) bybit.update([selectedSymbol, ...bybitPairs], Date.now());
  }
  start();
  // Clock calibration is ancillary and never delays quote or history requests.
  const wakeClock = setTimeout(syncTime, 1200);
  const calibration = setInterval(() => {
    const now = Date.now();
    if (now < calibratedAt || (now >= retryClockAt && now - calibratedAt >= 300000)) void syncTime();
  }, 30000);
  // Status changes and stale quotes still age out when the market is quiet.
  const batch = setInterval(flush, 150);
  const backup = setInterval(() => {
    const now = Date.now();
    if (navigator.onLine === false) return;
    if (socket && now - (lastMessage || connectedAt) > 7500) {
      const stale = socket;
      socket = null;
      stale.close();
      retry();
    }
    if (gateSocket && now - (lastGate || gateOpened) > 12000) gateSocket.close();
    refreshBackups(now);
  }, 1500);
  function resume() {
    if (signal.aborted) return;
    timing.clear();
    if (document.hidden) {
      bybit.close();
      // If paper positions or alerts are active, recover their feed even
      // while the tab is in the background. Always handle going offline.
      if (navigator.onLine !== false && !paperSymbols.size) return;
    }
    clearTimeout(trailing);
    clearTimeout(boardTimer);
    boardTimer = undefined;
    trailing = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    if (navigator.onLine === false) {
      priceFeed.reset();
      bybit.close();
      socket?.close();
      gateSocket?.close();
      socket = gateSocket = null;
      lastMessage = lastGate = lastMarket = 0;
      snapshotsAt.Binance = snapshotsAt.Gate = snapshotsAt.Bybit = 0;
      void updateQuietPair(selectedSymbol, false);
      clearTimeout(connectDeadline);
      clearTimeout(reconnect);
      clearTimeout(gateRetry);
      flush(true);
      return;
    }
    if (!socket) connect();
    if (!gateSocket) openGate();
    if (!calibratedAt && Date.now() >= retryClockAt) void syncTime();
    flush(true);
    refreshBackups(Date.now(), true);
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", resume);
  return {
    watchChart(symbol: string, interval: number, receive: (next: LiveCandle) => void) {
      if (!INTERVALS.has(interval) || venue(symbol) !== "Binance") return;
      const focus = {
        symbol,
        interval,
        receive,
        stream: symbol.toLowerCase() + "usdt@kline_" + INTERVALS.get(interval),
      };
      chart = focus;
      queueReconcile();
      return () => {
        if (focus !== chart) return;
        chart = undefined;
        if (!signal.aborted) queueReconcile();
      };
    },
    select(next: string) {
      if (next === selectedSymbol) return;
      priceFeed.reset();
      selectedSymbol = next;
      void updateQuietPair(next, false);
      queueReconcile();
      timing.clear();
      changed = true;
      // A selection is user input. Show any available quote this frame.
      if (!frame && !document.hidden)
        frame = requestAnimationFrame(() => {
          frame = 0;
          flush();
        });
    },
    stop() {
      priceFeed.reset();
      stopWatching();
      clearTimeout(reconcileTimer);
      clearTimeout(trailing);
      clearTimeout(connectDeadline);
      controller.abort();
      clearTimeout(wakeClock);
      bybit.close();
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
      gateSocket?.close();
      clearTimeout(gateRetry);
      socket?.close();
      clearTimeout(reconnect);
      cancelAnimationFrame(frame);
      clearTimeout(boardTimer);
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
  allowAlternateChart = false,
  visiblePrices = true,
) {
  const [watching,setWatching]=useState(false);
  useEffect(()=>observePaperSymbols((pairs)=>setWatching(pairs.size>0)),[]);
  const [visible,setVisible]=useState(true);
  useEffect(()=>{
    const sync=()=>setVisible(!document.hidden);
    document.addEventListener("visibilitychange",sync);
    queueMicrotask(sync);
    return ()=>document.removeEventListener("visibilitychange",sync);
  },[]);
  // A hidden tab must keep every primary trade for an order or alert.
  const active=(visiblePrices&&visible)||watching;
  const [feed, setFeed] = useState<Feed>(empty);
  const [priceFeed] = useState(createCurrentPrice);
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<{ key: string; rows: Candle[] }>();
  const retry = useCallback(() => {
    setFeed(empty);
    setAttempt((n) => n + 1);
  }, []);
  const displayed =
    feed.displayed?.symbol === symbol ? feed.displayed : feed.display.find((t) => t.symbol === symbol);
  const chartSource = allowAlternateChart && displayed?.source ? displayed.source : venue(symbol);
  const key = chartSource + "-" + symbol + "-" + interval + "-" + attempt;

  const stream = useRef<ReturnType<typeof subscribeToMarkets> | null>(null);
  const selectedRef = useRef(symbol);
  useEffect(() => {
    selectedRef.current = symbol;
    stream.current?.select(symbol);
  }, [symbol]);
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      if(!active){setFeed(empty);return;}
      stream.current = subscribeToMarkets(setFeed, selectedRef.current, priceFeed);
    });
    return () => {
      disposed = true;
      stream.current?.stop();
      stream.current = null;
    };
  }, [attempt, priceFeed, active]);

  useEffect(() => {
    if (!needsChart || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let current = chartCache.get(chartSource, symbol, interval, Date.now()) ?? [];
    let detach: (() => void) | undefined;
    let lastPacket: LiveCandle | undefined;
    let lastClose: LiveCandle | undefined;
    let lastRest = 0;
    let busy = false;
    function receive(packet: LiveCandle) {
      if (
        signal.aborted ||
        (lastPacket &&
          (packet.bar.time < lastPacket.bar.time ||
            packet.stamp < lastPacket.stamp ||
            (packet.bar.time === lastPacket.bar.time && lastPacket.bar.closed)))
      )
        return;
      if (packet.bar.closed) lastClose = packet;
      lastPacket = packet;
      const updated = mergeLiveCandle(current, packet.bar, interval);
      if (updated !== current) {
        chartCache.revise(chartSource, symbol, interval, current, updated);
        current = updated;
        setHistory({ key, rows: updated });
      }
    }
    const query =
      "kind=candles&symbol=" +
      encodeURIComponent(symbol) +
      "&interval=" +
      interval +
      (chartSource === venue(symbol) ? "" : "&source=" + chartSource);

    async function loadCandles(request: AbortSignal, suffix = "") {
      const rows = await requestCandles(query + suffix, chartSource, symbol, interval, suffix ? 4 : 720, request);
      if (!rows) throw new Error("Unexpected chart response");
      return rows;
    }

    async function refresh() {
      if (busy || signal.aborted || document.hidden || navigator.onLine === false) return;
      busy = true;
      clearTimeout(timer);
      try {
        const now = Date.now();
        // A healthy live book of candles only needs periodic reconciliation.
        // Never skip the refresh at a bar boundary or after a missed close.
        if (
          lastPacket &&
          now - lastPacket.stamp < 6000 &&
          now - lastRest < 60000 &&
          current.at(-1)?.time === lastPacket.bar.time &&
          current.at(-1)?.closed === false &&
          current.at(-1)?.open === lastPacket.bar.open &&
          current.at(-2)?.closed === true &&
          Math.floor(now / (interval * 60000)) * interval * 60 === lastPacket.bar.time &&
          lastRest >= lastPacket.bar.time * 1000
        )
          return;
        if (current.length && chartCache.recent(chartSource, symbol, interval, now)) return;
        const rows = await chartCache.load(chartSource, symbol, interval, signal, async (request) => {
          if (current.length >= 6) {
            const tail = await loadCandles(request, "&limit=4");
            const extended = extendChart(current, tail, interval);
            if (extended) return extended;
          }
          return loadCandles(request);
        });
        if (!signal.aborted) {
          lastRest = now;
          current =
            chartSource === "Binance"
              ? reconcileLiveChart(rows, current, interval, lastPacket, lastClose)
              : rows;
          if (rows !== current) chartCache.revise(chartSource, symbol, interval, rows, current);
          setHistory({ key, rows: current });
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
    if (current.length)
      queueMicrotask(() => {
        if (!signal.aborted) setHistory({ key, rows: current });
      });
    // A microtask skips the throwaway StrictMode setup without delaying a frame.
    queueMicrotask(() => {
      if (signal.aborted) return;
      if (chartSource === "Binance") detach = stream.current?.watchChart(symbol, interval, receive);
      void refresh();
    });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      controller.abort();
      detach?.();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [symbol, interval, key, needsChart, chartSource, active]);

  const rows = history?.key === key ? history.rows : emptyCandles;
  const quote =
    allowAlternateChart && displayed ? displayed : feed.tickers.find((t) => t.symbol === symbol);
  // A rolling summary can describe the last trade in an earlier candle.
  // Never draw it as a new print in the current bar.
  const price = quote?.snapshotOnly ? undefined : quote?.price;
  const asOf = quote?.asOf;
  const observed = chartSource !== venue(symbol) ? undefined : feed.ranges[symbol + "-" + interval];
  const candles = useMemo(
    () => applyChartPrint(rows, interval, price, asOf, observed),
    [rows, interval, price, asOf, observed],
  );

  const { tickers, status, marketLive, lagMs } = feed;
  return {
    active,
    priceFeed,
    tickers,
    status,
    online: feed.online,
    boardStatus: feed.boardStatus,
    venues: feed.venues,
    delays: feed.delays,
    marketLive,
    lagMs,
    candles,
    display: feed.display,
    primaryRows: feed.primaryRows,
    displayed,
    chartSource,
    loading: history?.key !== key,
    retry,
  };
}
