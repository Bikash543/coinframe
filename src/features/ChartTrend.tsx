"use client";

import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { INTERVALS, type Candle } from "@/lib/market";
import { price } from "@/lib/format";
import { chartTrend } from "./signals";
import s from "./chartTrend.module.css";

const closeTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

export function ChartTrend({
  candles,
  interval,
  now,
  loading = false,
}: {
  candles: Candle[];
  interval: number;
  now: number;
  loading?: boolean;
}) {
  const trend = useMemo(() => chartTrend(candles, interval, now), [candles, interval, now]);
  const close = trend && new Date(trend.closedAt);
  if (!trend || !close || !Number.isFinite(close.getTime())) {
    return (
      <p className={s.unavailable} role="status">
        {loading
          ? "Waiting for closed candles…"
          : Array.isArray(candles) && candles.length < 21
            ? "Trend unavailable · At least 21 closed candles are needed."
            : "Trend unavailable · Recent candles are incomplete or lack usable price or volume data."}
      </p>
    );
  }
  const range = trend.rangeEvent ?? trend.breakout;
  return (
    <details className={s.trend}>
      <summary>
        <span className={s.reading}>
          {trend.alertConflict ? (
            <>
              <b>{INTERVALS.get(interval)} · Conflicting alerts</b>
              <span>No clear direction</span>
            </>
          ) : (
            <>
              <b data-tone={trend.direction}>
                {INTERVALS.get(interval)} {trend.direction}
              </b>
              <span data-tone={range}>{range}</span>
              {trend.volume !== null && <span>Vol {trend.volume.toFixed(2)}×</span>}
              {trend.rsi !== null && <span>RSI {trend.rsi.toFixed(0)}</span>}
            </>
          )}
        </span>
        <span className={s.meta}>
          <time dateTime={close.toISOString()} title={close.toUTCString()}>
            Closed {closeTime.format(close)} UTC
          </time>
          <span className={s.more}>
            Details <ChevronDown size={14} aria-hidden="true" />
          </span>
        </span>
      </summary>
      {trend.alertConflict ? (
        <p>
          The failed break and the pullback warning point in opposite directions on the same closed
          candle. Neither alert takes priority.
        </p>
      ) : (
        <>
          <p>
            <b>Previous 20 candles</b> · A close above {price(trend.high)} is a breakout. A close below{" "}
            {price(trend.low)} is a breakdown. A reclaimed low or rejected high marks a failed break
            back inside the range on elevated volume.
          </p>
          <p>
            The trend is bullish when the close is above the 9-period exponential moving average (EMA)
            and EMA 9 is above EMA 21. The reverse is bearish. Otherwise the trend is sideways.
            Volume compares the last closed candle with the prior 20-candle average. RSI measures
            momentum over 14 periods.
          </p>
        </>
      )}
    </details>
  );
}
