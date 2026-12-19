import {
  createTextWatermark,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ITextWatermarkPluginApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { priceDigits } from "@/lib/format";
import type { Candle } from "@/lib/market";
import { createIndicatorFeed, type IndicatorKey, type IndicatorSettings } from "./indicatorMath";

export { defaultIndicators, type IndicatorSettings } from "./indicatorMath";

type Series = ISeriesApi<"Line"> | ISeriesApi<"Histogram">;
type Group = "sma" | "ema" | "bands" | "rsi" | "macd";
type Layer = {
  plots: Map<IndicatorKey, Series>;
  label?: ITextWatermarkPluginApi<Time>;
};

const groups: Group[] = ["sma", "ema", "bands", "rsi", "macd"];
const shared = { priceLineVisible: false, lastValueVisible: false };

function colors(dark: boolean) {
  const amber = dark ? "#ffbc55" : "#cf7905";
  const purple = dark ? "#bb99ff" : "#8445dc";
  const blue = dark ? "#62acff" : "#1972dd";
  return {
    sma: amber,
    ema: purple,
    basis: blue + "99",
    upper: blue,
    lower: blue,
    rsi: purple,
    macd: blue,
    signal: amber,
    histogram: "transparent",
    up: dark ? "#248772" : "#76cfb6",
    down: dark ? "#b24d63" : "#f68b98",
    text: dark ? "#c0cce0" : "#516178",
  };
}

function createLayer(chart: IChartApi, group: Group, precision: number): Layer {
  const main = chart.panes()[0];
  const oscillator = group === "rsi" || group === "macd";
  // Use pane references. Removing the last series in a pane renumbers all later panes.
  const pane = oscillator ? chart.addPane() : main;
  const plots = new Map<IndicatorKey, Series>();
  const layer: Layer = { plots };
  if (oscillator) {
    pane.setStretchFactor(main.getStretchFactor() / 3);
    layer.label = createTextWatermark(pane, { horzAlign: "left", vertAlign: "top" });
  }
  const digits = group === "rsi" ? 1 : group === "macd" ? Math.min(precision + 2, 12) : precision;
  const priceFormat = { type: "price" as const, precision: digits, minMove: 10 ** -digits };
  function line(key: IndicatorKey) {
    const series = pane.addSeries(LineSeries, {
      ...shared,
      priceFormat,
      lineWidth: 1,
      lineStyle: key === "basis" ? LineStyle.Dashed : LineStyle.Solid,
      crosshairMarkerVisible: false,
      // Leave price and volume zoom alone while plotting overlays.
      autoscaleInfoProvider:
        group === "rsi"
          ? () => ({ priceRange: { minValue: 0, maxValue: 100 } })
          : oscillator
            ? null
            : () => null,
    });
    plots.set(key, series);
    return series;
  }
  if (group === "bands") {
    line("upper");
    line("basis");
    line("lower");
  } else if (group === "rsi") {
    const rsi = line("rsi");
    for (const price of [30, 70]) {
      rsi.createPriceLine({
        price,
        color: "#8d95b899",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
    }
  } else if (group === "macd") {
    plots.set("histogram", pane.addSeries(HistogramSeries, { ...shared, priceFormat }));
    line("macd");
    line("signal");
  } else {
    line(group);
  }
  if (oscillator) pane.priceScale("right").applyOptions({ scaleMargins: { top: 0.2, bottom: 0.06 } });
  return layer;
}

export function createIndicators(chart: IChartApi) {
  const layers = new Map<Group, Layer>();
  let previous: IndicatorSettings | undefined;
  let previousDark: boolean | undefined;
  let feed: ReturnType<typeof createIndicatorFeed> | undefined;

  function remove(group: Group, layer: Layer) {
    layer.label?.detach();
    for (const series of layer.plots.values()) chart.removeSeries(series);
    layers.delete(group);
  }

  function update(candles: Candle[], settings: IndicatorSettings, dark: boolean) {
    const configChanged =
      !previous ||
      groups.some((group) => previous?.[group] !== settings[group]) ||
      previous.smaPeriod !== settings.smaPeriod ||
      previous.emaPeriod !== settings.emaPeriod;
    const themeChanged = dark !== previousDark;
    if (configChanged || themeChanged) {
      const palette = colors(dark);
      for (const group of groups) {
        const existing = layers.get(group);
        if (!settings[group]) {
          if (existing) remove(group, existing);
          continue;
        }
        if (existing && !themeChanged) continue;
        const layer = existing ?? createLayer(chart, group, priceDigits(candles[0]?.open ?? 1));
        layers.set(group, layer);
        for (const [key, series] of layer.plots) series.applyOptions({ color: palette[key] });
        layer.label?.applyOptions({
          lines: [
            {
              text: group === "rsi" ? "RSI 14" : "MACD 12 · 26 · 9",
              color: palette.text,
              fontSize: 10,
              lineHeight: 18,
              fontFamily: "Inter Variable, sans-serif",
              fontStyle: "600",
            },
          ],
        });
      }
      previous = { ...settings };
      previousDark = dark;
      feed = layers.size ? createIndicatorFeed(previous) : undefined;
    }
    if (!feed) return;
    const { points, replace } = feed(candles);
    if (!replace && !points.length) return;
    const palette = colors(dark);
    for (const { plots } of layers.values()) {
      for (const [key, series] of plots) {
        const data = [];
        for (const point of points) {
          const value = point[key];
          if (value === undefined) continue;
          const time = point.time as UTCTimestamp;
          data.push(
            key === "histogram"
              ? { time, value, color: value >= 0 ? palette.up : palette.down }
              : { time, value },
          );
        }
        if (replace) series.setData(data);
        else for (const sample of data) series.update(sample);
      }
    }
  }

  function destroy() {
    for (const [group, layer] of layers) remove(group, layer);
    previous = undefined;
    feed = undefined;
  }

  return { update, destroy };
}
