"use client";

import { useMemo } from "react";
import type { Candle } from "@/lib/market";
import { INTERVALS } from "@/lib/market";
import { clock, price } from "@/lib/format";
import { chartTrend } from "./signals";
import s from "./chartTrend.module.css";

export function ChartTrend({
  candles,
  interval,
  now,
}: {
  candles: Candle[];
  interval: number;
  now: number;
}) {
  const trend = useMemo(() => chartTrend(candles, interval, now), [candles, interval, now]);
  if (!trend)
    return <p className={s.unavailable}>Trend unavailable · Waiting for recent closed candles</p>;
  return (
    <details className={s.trend}>
      <summary>
        <b data-tone={trend.direction}>
          {INTERVALS.get(interval)} {trend.direction}
        </b>
        <span data-tone={trend.rangeEvent ?? trend.breakout}>{trend.rangeEvent ?? trend.breakout}</span>
        {trend.volume !== null && <span>Vol {trend.volume.toFixed(2)}×</span>}
        {trend.rsi !== null && <span className={s.rsi}>RSI {trend.rsi.toFixed(0)}</span>}
        <span className={s.time}>Closed {clock(trend.closedAt).slice(0, 5)} UTC</span>
        <span className={s.more}>Details</span>
      </summary>
      <p>
        Bullish means the close is above the 9-period EMA and that average is above the 21-period EMA.
        Bearish means the reverse. Otherwise the trend is sideways. The previous 20 candles set the
        range. A close above {price(trend.high)} is a breakout and one below {price(trend.low)} is a
        breakdown. A reclaimed low or rejected high marks a failed break back inside the range on
        elevated volume. Volume compares the last closed candle with the previous 20.
      </p>
    </details>
  );
}
