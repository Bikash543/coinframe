import { INTERVALS, isRow, parseCandle, type Candle } from "./market";

// Use UTC klines only. They carry cumulative base volume, so duplicate
// packets must never add to the running total or trigger a paper order.
export function readLiveCandle(message: unknown, symbol: string, minutes: number, now: number) {
  if (!isRow(message) || message.e !== "kline" || message.s !== symbol + "USDT" || !isRow(message.k))
    return;
  const k = message.k;
  const step = minutes * 60000;
  const stamp = message.E;
  if (
    !INTERVALS.has(minutes) ||
    k.s !== message.s ||
    k.i !== INTERVALS.get(minutes) ||
    typeof stamp !== "number" ||
    !Number.isSafeInteger(stamp) ||
    stamp > now + 5000 ||
    now - stamp > 10000 ||
    typeof k.t !== "number" ||
    !Number.isSafeInteger(k.t) ||
    k.t % step !== 0 ||
    typeof k.T !== "number" ||
    k.T !== k.t + step - 1 ||
    stamp < k.t ||
    typeof k.x !== "boolean" ||
    (k.x ? stamp < k.T || now < k.T : stamp > k.T + 2000) ||
    now - k.T > 10000
  )
    return;
  const bar = parseCandle([k.t, k.o, k.h, k.l, k.c, k.v]);
  if (bar) return { stamp, bar: { ...bar, closed: k.x, streamAsOf: stamp } };
}

export type LiveCandle = NonNullable<ReturnType<typeof readLiveCandle>>;

// A stream can start mid-chart. Wait for a REST repair if the previous
// candle never closed, and never allow an old packet to rewind volume.
export function mergeLiveCandle(rows: Candle[], next: Candle, minutes: number): Candle[] {
  const last = rows.at(-1);
  if (!last) return rows;
  if (next.time === last.time + minutes * 60 && last.closed === true) return [...rows.slice(-719), next];
  if (last.time !== next.time || last.closed === true || last.open !== next.open) return rows;
  if (
    last.streamAsOf !== undefined &&
    next.streamAsOf !== undefined &&
    next.streamAsOf < last.streamAsOf
  )
    return rows;
  if (
    next.closed !== true &&
    (next.volume < last.volume ||
      next.high < last.high ||
      next.low > last.low ||
      (next.volume === last.volume &&
        next.close === last.close &&
        next.high === last.high &&
        next.low === last.low))
  )
    return rows;
  return [...rows.slice(0, -1), next];
}

// A REST request can straddle a close. Apply corrections from the snapshot,
// but retain fresher streamed bars, including a newly opened next interval.
// Only a confirmed close may bridge to a following bar.
export function reconcileLiveChart(
  snapshot: Candle[],
  previous: Candle[],
  minutes: number,
  packet?: LiveCandle,
  close?: LiveCandle,
) {
  const tail = snapshot.at(-1);
  if (!tail) return previous;
  let result = snapshot;
  for (const live of previous.slice(-2)) {
    if (!live.streamAsOf || live.time < tail.time) continue;
    result = mergeLiveCandle(result, live, minutes);
  }
  if (close) result = mergeLiveCandle(result, close.bar, minutes);
  if (packet) result = mergeLiveCandle(result, packet.bar, minutes);
  const last = previous.at(-1);
  if (last && last.time > result.at(-1)!.time) return previous;
  return result;
}
