"use client";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  createChart,
  createSeriesMarkers,
  LineStyle,
  type ISeriesMarkersPluginApi,
  type Time,
  CandlestickSeries,
  AreaSeries,
  HistogramSeries,
  ColorType,
  CrosshairMode,
  type UTCTimestamp,
} from "lightweight-charts";
import { price, priceDigits, short } from "@/lib/format";
import { applyChartPrint } from "@/lib/chartPrint";
import { useLivePrice, type LiveMarket } from "./LiveSpotPrice";
import type { Candle } from "@/lib/market";
import type { PaperChart } from "./paperChart";
import { createExitLayer, type ChartExits } from "./chartExits";
import s from "./paperLevels.module.css";
import { createDrawings, type DrawingProps } from "./chartDrawings";
import { createIndicators, type IndicatorSettings } from "./chartIndicators";

export type ChartControls = {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  latest: () => void;
  screenshot: () => HTMLCanvasElement;
};

type ChartProps = DrawingProps &
  LiveMarket & {
    asOf?: number;
    candles: Candle[];
    line: boolean;
    interval: number;
    orders?: PaperChart;
    exits?: ChartExits;
    indicators: IndicatorSettings;
    onControls: (controls: ChartControls | null) => void;
  };

function chartPalette() {
  const dark = document.documentElement.dataset.theme === "dark";
  const up = dark ? "#25c99b" : "#0aaa7d",
    down = dark ? "#ff7182" : "#f05260";
  return {
    dark,
    layout: {
      background: { type: ColorType.Solid as const, color: dark ? "#131d2b" : "#fff" },
      textColor: dark ? "#a0b0c6" : "#7b879a",
    },
    grid: {
      vertLines: { color: dark ? "#1b283a" : "#f3f5f8" },
      horzLines: { color: dark ? "#223044" : "#edf0f5" },
    },
    borderColor: dark ? "#27364a" : "#eef1f5",
    candle: { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down },
    line: {
      lineColor: dark ? "#68acff" : "#156ce0",
      topColor: dark ? "#409cff4d" : "#1975ec33",
      bottomColor: "#1975ec02",
    },
    buy: dark ? "#42d7aa" : "#078362",
    sell: dark ? "#ff8493" : "#d83b50",
    neutral: dark ? "#80baff" : "#0b6bcb",
    volumeUp: dark ? "#20594f" : "#a7e3d4",
    volumeDown: dark ? "#733c49" : "#ffc0c5",
  };
}
const bar = (c: Candle) => ({ ...c, time: c.time as UTCTimestamp });
const area = (c: Candle) => ({ time: c.time as UTCTimestamp, value: c.close });

export default memo(function PriceChart(props: ChartProps) {
  const { candles: history, line, interval, orders, onControls } = props;
  // Follow the selected venue independently of the full dashboard. Leave the
  // 500-market table, historical replay and closed-candle studies untouched.
  const print = useLivePrice(props, props.asOf);
  const candles = useMemo(
    () => applyChartPrint(history, interval, print?.price, print?.asOf, print?.bounds?.get(interval)),
    [history, interval, print],
  );
  const publishControls = useEffectEvent((value: ChartControls | null) => onControls(value));
  const container = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const updater = useRef<(next: ChartProps) => void>(() => {});
  const [hover, setHover] = useState<Candle>();
  const firstPrice = candles[0]?.open || 1;
  const digits = priceDigits(firstPrice);
  const isPaper = orders !== undefined;
  const editable = !!props.exits;
  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let palette = chartPalette();
    const vol = (c: Candle) => ({
      time: c.time as UTCTimestamp,
      value: c.volume,
      color: c.close >= c.open ? palette.volumeUp : palette.volumeDown,
    });
    const chart = createChart(target, {
      autoSize: true,
      layout: {
        ...palette.layout,
        fontFamily: "Inter Variable, sans-serif",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: palette.grid,
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.07, bottom: 0.24 },
        minimumWidth: 72,
      },
      timeScale: {
        timeVisible: interval !== 1440,
        secondsVisible: false,
        borderColor: palette.borderColor,
        // Leave room for the newest fill label, even at minimum zoom.
        ...(isPaper ? { rightOffsetPixels: target.clientWidth > 560 ? 100 : 48 } : { rightOffset: 3 }),
        barSpacing: target.clientWidth > 650 ? 7 : 5.5,
        minBarSpacing: 2,
      },
      handleScroll: { vertTouchDrag: false, mouseWheel: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    const priceFormat = { type: "price" as const, precision: digits, minMove: 10 ** -digits };
    const candleSeries = !line
      ? chart.addSeries(CandlestickSeries, { ...palette.candle, borderVisible: false, priceFormat })
      : null;
    const lineSeries = line
      ? chart.addSeries(AreaSeries, { ...palette.line, lineWidth: 2, priceFormat })
      : null;
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    let prev: Candle[] = [];
    const series = candleSeries ?? lineSeries!;
    const drawings = createDrawings(chart, series, interval);
    const exits = overlay.current ? createExitLayer(overlay.current, chart, series, digits) : null;
    const ind = createIndicators(chart);
    let previous: ChartProps | undefined;
    const scale = chart.timeScale();
    const zoom = (factor: number) => {
      const range = scale.getVisibleLogicalRange();
      if (!range) return;
      scale.setVisibleLogicalRange({
        from: range.to - (range.to - range.from) * factor,
        to: range.to,
      });
    };
    publishControls({
      zoomIn: () => zoom(0.8),
      zoomOut: () => zoom(1.25),
      latest() {
        const { rightOffsetPixels, barSpacing } = scale.options();
        if (rightOffsetPixels) scale.scrollToPosition(rightOffsetPixels / barSpacing, true);
        else scale.scrollToRealTime();
      },
      reset() {
        scale.resetTimeScale();
        for (const pane of chart.panes()) pane.priceScale("right").setAutoScale(true);
      },
      screenshot: () => chart.takeScreenshot(true, false),
    });
    let markers: ISeriesMarkersPluginApi<Time> | undefined;

    function drawFills() {
      if (!previous?.orders?.fills.length) {
        markers?.setMarkers([]);
        return;
      }
      // The library snaps missing times to a neighbouring bar. Wait for the real candle.
      const available = new Set(prev.map((c) => c.time));
      markers ??= createSeriesMarkers(series, [], { zOrder: "aboveSeries" });
      markers.setMarkers(
        previous.orders.fills
          .filter((fill) => available.has(fill.time))
          .map(({ time, buy, count }) => ({
            time: time as UTCTimestamp,
            position: buy ? "belowBar" : "aboveBar",
            shape: buy ? "arrowUp" : "arrowDown",
            color: buy ? palette.buy : palette.sell,
            text: (buy ? "Buy" : "Sell") + (count > 1 ? " ×" + count : ""),
          })),
      );
    }

    function drawLevels() {
      for (const level of series.priceLines()) series.removePriceLine(level);
      for (const { price, title, tone } of previous?.orders?.levels ?? []) {
        series.createPriceLine({
          price,
          // On narrow screens the legend carries the text so labels can't cover the latest fill.
          title:
            target!.clientWidth > 560 &&
            title.length <= 12 &&
            !(editable && (title.includes("TP") || title.includes("SL")))
              ? title
              : "",
          color: palette[tone],
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
        });
      }
    }

    // Update the existing canvas, preserving the user's zoom and scroll position.
    const observer = new MutationObserver(() => {
      palette = chartPalette();
      chart.applyOptions({
        layout: palette.layout,
        grid: palette.grid,
        timeScale: { borderColor: palette.borderColor },
      });
      candleSeries?.applyOptions(palette.candle);
      lineSeries?.applyOptions(palette.line);
      volume.setData(prev.map(vol));
      if (previous) {
        drawings.update(prev, previous, palette.dark);
        ind.update(prev, previous.indicators, palette.dark);
      }
      drawFills();
      drawLevels();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    chart.subscribeCrosshairMove((event) => {
      const point = event.logical;
      setHover(point === undefined ? undefined : prev[Math.round(point)]);
    });
    updater.current = (next) => {
      const { candles: rows, orders: nextOrders } = next;
      if (!rows.length) return;
      const last = rows[rows.length - 1];
      // Short REST refreshes can correct the preceding three bars. A live
      // print replaces only the last bar, so it retains the fast update path.
      const newHistory =
        prev[0] !== rows[0] ||
        prev.length !== rows.length ||
        prev.at(-2) !== rows.at(-2) ||
        prev.at(-3) !== rows.at(-3) ||
        prev.at(-4) !== rows.at(-4);
      if (newHistory) {
        candleSeries?.setData(rows.map(bar));
        lineSeries?.setData(rows.map(area));
        volume.setData(rows.map(vol));
      } else if (rows !== prev) {
        candleSeries?.update(bar(last));
        lineSeries?.update(area(last));
        volume.update(vol(last));
      }
      drawings.update(rows, next, palette.dark);
      exits?.update(next.exits, next.drawingTool !== "cursor");
      if (prev !== rows || previous?.indicators !== next.indicators) {
        ind.update(rows, next.indicators, palette.dark);
      }
      prev = rows;
      const changed = nextOrders !== previous?.orders;
      previous = next;
      if (changed || newHistory) drawFills();
      if (changed) drawLevels();
    };
    return () => {
      observer.disconnect();
      updater.current = () => {};
      publishControls(null);
      exits?.destroy();
      drawings.destroy();
      ind.destroy();
      chart.remove();
    };
  }, [line, interval, digits, isPaper, editable]);
  useEffect(() => {
    updater.current(candles === history ? props : { ...props, candles });
  }, [props, candles, history]);
  const c = hover ?? candles.at(-1);
  return (
    <>
      {c && (
        <div className="ohlc">
          {[
            ["O", price(c.open)],
            ["H", price(c.high)],
            ["L", price(c.low)],
            ["C", price(c.close)],
            ["Vol", short(c.volume)],
          ].map(([label, value]) => (
            <span key={label}>
              {label}{" "}
              <b className={label === "Vol" ? "" : c.close >= c.open ? "positive" : "negative"}>
                {value}
              </b>
            </span>
          ))}
        </div>
      )}
      <div className="chart-canvas">
        <div
          ref={container}
          aria-label={
            isPaper
              ? "Price and volume in UTC. Up arrows mark paper buys and down arrows mark paper sells."
              : "Interactive price and volume chart in UTC"
          }
          role="img"
        />
        {props.exits && <div className={s.surface} ref={overlay} />}
      </div>
    </>
  );
});
