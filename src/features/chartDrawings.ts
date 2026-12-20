import type {
  IChartApi,
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesType,
} from "lightweight-charts";
import type { Candle } from "@/lib/market";

type Anchor = { time: number; price: number };
export type Drawing =
  | PositionDrawing
  | { type: "horizontal"; price: number }
  | { type: "trend" | "rectangle" | "fibonacci" | "measure"; from: Anchor; to: Anchor };
export type DrawingTool = "cursor" | Drawing["type"];
export type DrawingProps = {
  drawingTool: DrawingTool;
  drawings: Drawing[];
  onDraw: (drawing: Drawing) => void;
};

const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
export type PositionDrawing = { type: "long" | "short"; from: Anchor; to: Anchor; stop: number };

export function rewardRisk(drawing: PositionDrawing) {
  const sign = drawing.type === "long" ? 1 : -1;
  const risk = sign * (drawing.from.price - drawing.stop);
  const reward = sign * (drawing.to.price - drawing.from.price);
  if (
    !positive(risk) ||
    !positive(reward) ||
    !positive(drawing.stop) ||
    !positive(drawing.to.price) ||
    !positive(drawing.from.price) ||
    !positive(reward / risk)
  )
    return null;
  return {
    risk,
    reward,
    ratio: reward / risk,
    lossPct: (risk / drawing.from.price) * 100,
    gainPct: (reward / drawing.from.price) * 100,
  };
}
function isAnchor(value: unknown): value is Anchor {
  return (
    !!value &&
    typeof value === "object" &&
    "time" in value &&
    positive(value.time) &&
    "price" in value &&
    positive(value.price)
  );
}
export function isDrawing(value: unknown): value is Drawing {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  if (value.type === "long" || value.type === "short")
    return (
      "from" in value &&
      isAnchor(value.from) &&
      "to" in value &&
      isAnchor(value.to) &&
      "stop" in value &&
      positive(value.stop) &&
      !!rewardRisk({ type: value.type, from: value.from, to: value.to, stop: value.stop })
    );
  if (value.type === "horizontal") return "price" in value && positive(value.price);
  return (
    (value.type === "trend" ||
      value.type === "rectangle" ||
      value.type === "fibonacci" ||
      value.type === "measure") &&
    "from" in value &&
    isAnchor(value.from) &&
    "to" in value &&
    isAnchor(value.to)
  );
}

// Preserve sub-candle placement when changing intervals. Interpolate across real
// exchange bars, extrapolating only in the empty space outside the loaded history.
export function timeAt(rows: Candle[], index: number, seconds: number) {
  const i = Math.max(0, Math.min(rows.length - 1, Math.floor(index)));
  const step = index < 0 || i === rows.length - 1 ? seconds : rows[i + 1].time - rows[i].time;
  return rows[i].time + (index - i) * step;
}

export function indexAt(rows: Candle[], time: number, seconds: number) {
  let left = 0;
  let right = rows.length - 1;
  if (time <= rows[0].time) return (time - rows[0].time) / seconds;
  if (time >= rows[right].time) return right + (time - rows[right].time) / seconds;
  while (right - left > 1) {
    const mid = Math.floor((left + right) / 2);
    if (rows[mid].time > time) right = mid;
    else left = mid;
  }
  return left + (time - rows[left].time) / (rows[right].time - rows[left].time);
}

const ratios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

export function createDrawings(chart: IChartApi, series: ISeriesApi<SeriesType>, interval: number) {
  const surface = chart.chartElement();
  const scale = chart.timeScale();
  const seconds = interval * 60;
  let rows: Candle[] = [];
  let props: DrawingProps | undefined;
  let dark = false;
  let start: Anchor | undefined;
  let stopAt: Anchor | undefined;
  let preview: Anchor | undefined;
  let pressed: PointerEvent | undefined;
  let redraw: () => void = () => {};

  // Lightweight Charts accepts only integer indices in logicalToCoordinate().
  function geometry() {
    const origin = scale.logicalToCoordinate(0 as Logical);
    const next = scale.logicalToCoordinate(1 as Logical);
    if (!rows.length || origin === null || next === null || next <= origin) return;
    return { origin, spacing: next - origin };
  }

  function anchor(event: PointerEvent): Anchor | undefined {
    const size = chart.paneSize(0);
    const box = surface.getBoundingClientRect();
    const x = event.clientX - box.left - chart.priceScale("left").width();
    const y = event.clientY - box.top;
    if (x < 0 || y < 0 || x >= size.width || y >= size.height) return;
    const axis = geometry();
    const price = series.coordinateToPrice(y);
    if (!axis || !positive(price)) return;
    return { time: timeAt(rows, (x - axis.origin) / axis.spacing, seconds), price };
  }

  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      if (!props?.drawings.length && !start && !preview) return;
      const axis = geometry();
      if (!axis || !props) return;
      const { drawingTool, drawings } = props;
      const x = (t: number) => axis.origin + indexAt(rows, t, seconds) * axis.spacing;
      const format = series.priceFormatter();
      const blue = dark ? "#75b5ff" : "#196bd6";
      const green = dark ? "#42d7aa" : "#087e60";
      const red = dark ? "#ff8493" : "#d03248";
      const purple = dark ? "#bb9aff" : "#7950ce";
      const bg = dark ? "#131d2b" : "#ffffff";
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
        ctx.lineJoin = ctx.lineCap = "round";
        ctx.font = "600 11px Inter Variable, sans-serif";
        ctx.textBaseline = "middle";
        function segment(x1: number, y1: number, x2: number, y2: number) {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        function dot(cx: number, cy: number) {
          ctx.beginPath();
          ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.stroke();
        }
        function tag(text: string, left: number, cy: number, color: string) {
          if (cy < 0 || cy > height) return;
          const w = ctx.measureText(text).width + 10;
          const tx = Math.max(0, Math.min(left, width - w));
          const ty = Math.max(8, Math.min(height - 8, cy));
          ctx.fillStyle = bg;
          ctx.fillRect(tx, ty - 8, w, 16);
          ctx.fillStyle = color;
          ctx.fillText(text, tx + 5, ty);
        }
        function plan(drawing: PositionDrawing) {
          const result = rewardRisk(drawing);
          if (!result) return;
          const startX = x(drawing.from.time),
            endX = x(drawing.to.time);
          const entry = series.priceToCoordinate(drawing.from.price);
          const goal = series.priceToCoordinate(drawing.to.price);
          const stop = series.priceToCoordinate(drawing.stop);
          if (entry === null || stop === null || goal === null) return;
          const left = Math.min(startX, endX);
          const right = Math.max(left + 85, startX, endX);
          if (left >= width || right < 0 || Math.min(goal, stop) > height || Math.max(goal, stop) < 0)
            return;
          const origin = Math.max(left, 0) + 5;
          function region(level: number, color: string, entryY: number) {
            ctx.fillStyle = color + (dark ? "40" : "2b");
            ctx.fillRect(left, entryY, right - left, level - entryY);
            ctx.strokeStyle = color;
            segment(left, level, right, level);
          }
          ctx.lineWidth = 1.4;
          region(goal, green, entry);
          region(stop, red, entry);
          ctx.strokeStyle = blue;
          segment(left, entry, right, entry);
          const d = drawing.type === "long" ? 1 : -1;
          const tpText =
            "TP " + format.format(drawing.to.price) + "  +" + result.gainPct.toFixed(2) + "%";
          const slText = "SL " + format.format(drawing.stop) + "  −" + result.lossPct.toFixed(2) + "%";
          const entryText =
            (d === 1 ? "Long" : "Short") +
            " " +
            format.format(drawing.from.price) +
            "  ·  R:R 1:" +
            result.ratio.toFixed(2);
          const center = Math.max(28, Math.min(height - 28, entry));
          tag(entryText, origin, center, blue);
          tag(
            tpText,
            origin,
            Math.max(9, Math.min(height - 9, center - d * Math.max(19, Math.abs(goal - center)))),
            green,
          );
          tag(
            slText,
            origin,
            Math.max(9, Math.min(height - 9, center + d * Math.max(19, Math.abs(stop - center)))),
            red,
          );
        }
        function paint(drawing: Drawing) {
          if ("stop" in drawing) return plan(drawing);
          ctx.lineWidth = 1.7;
          ctx.strokeStyle = blue;
          if (drawing.type === "horizontal") {
            const y = series.priceToCoordinate(drawing.price);
            if (y === null) return;
            segment(0, y, width, y);
            tag(format.format(drawing.price), 5, y, blue);
            return;
          }
          const { from, to, type } = drawing;
          const x1 = x(from.time);
          const x2 = x(to.time);
          const y1 = series.priceToCoordinate(from.price);
          const y2 = series.priceToCoordinate(to.price);
          if (y1 === null || y2 === null || Math.min(x1, x2) > width || Math.max(x1, x2) < 0) return;
          const dx = x2 - x1;
          const dy = y2 - y1;
          if (type === "fibonacci") {
            ctx.lineWidth = 1.2;
            let lastLabel = -Infinity;
            for (const ratio of ratios) {
              const y = y2 - ratio * dy;
              const level = to.price - ratio * (to.price - from.price);
              const color = ratio === 0.618 ? green : ratio === 0.5 ? purple : blue;
              ctx.strokeStyle = color;
              segment(x1, y, x2, y);
              if (Math.abs(y - lastLabel) < 16 || y < 0 || y > height) continue;
              const text = Math.abs(dx) > 165 ? ratio + " · " + format.format(level) : String(ratio);
              tag(text, Math.max(0, Math.min(x1, x2)) + 3, y, color);
              lastLabel = y;
            }
          } else if (type === "rectangle") {
            ctx.fillStyle = blue + "24";
            ctx.fillRect(x1, y1, dx, dy);
            ctx.strokeRect(x1, y1, dx, dy);
          } else if (type === "measure") {
            const pct = (to.price / from.price - 1) * 100;
            const color = pct >= 0 ? green : red;
            ctx.strokeStyle = color;
            ctx.fillStyle = color + "1c";
            ctx.fillRect(x1, y1, dx, dy);
            segment(x1, y1, x2, y2);
            tag((pct >= 0 ? "+" : "") + pct.toFixed(2) + "%", x1 + dx / 2 - 25, y1 + dy / 2, color);
          } else {
            segment(x1, y1, x2, y2);
          }
          dot(x1, y1);
          dot(x2, y2);
        }

        for (const item of drawings) paint(item);
        if (drawingTool === "cursor") return;
        if (drawingTool === "long" || drawingTool === "short") {
          const sign = drawingTool === "long" ? 1 : -1;
          const point = start ?? preview;
          if (!point) return;
          const px = x(point.time);
          const y = series.priceToCoordinate(point.price);
          if (y === null) return;
          if (start && stopAt && preview && sign * (preview.price - start.price) > 0) {
            ctx.setLineDash([4, 3]);
            plan({ type: drawingTool, from: start, to: preview, stop: stopAt.price });
            return;
          }
          ctx.strokeStyle = blue;
          dot(px, y);
          ctx.setLineDash([5, 3]);
          segment(px, y, width, y);
          tag("Entry " + format.format(point.price), px + 6, y, blue);
          if (stopAt) {
            const sy = series.priceToCoordinate(stopAt.price);
            if (sy !== null) {
              ctx.fillStyle = red + "28";
              ctx.fillRect(px, y, Math.max(85, x(stopAt.time) - px), sy - y);
              ctx.strokeStyle = red;
              segment(px, sy, width, sy);
              tag("SL " + format.format(stopAt.price), px + 6, sy, red);
            }
          }
          if (start) {
            const next = stopAt
              ? "Target " + (sign === 1 ? "above" : "below") + " entry"
              : "Stop " + (sign === 1 ? "below" : "above") + " entry";
            const py = preview ? series.priceToCoordinate(preview.price) : null;
            const validStop = preview && !stopAt && sign * (start.price - preview.price) > 0;
            if (validStop && py !== null) {
              ctx.strokeStyle = red;
              segment(px, py, width, py);
            }
            const yLabel = py !== null && Math.abs(py - y) > 18 ? py : y > height / 2 ? y - 23 : y + 23;
            tag(
              validStop && preview ? "SL " + format.format(preview.price) : next,
              px + 6,
              yLabel,
              validStop ? red : blue,
            );
          }
          return;
        }
        if (preview && drawingTool === "horizontal") {
          ctx.setLineDash([5, 4]);
          paint({ type: "horizontal", price: preview.price });
        } else if (preview && start && drawingTool !== "horizontal") {
          ctx.setLineDash([5, 4]);
          paint({ type: drawingTool, from: start, to: preview });
        } else if (start || preview) {
          const point = (start ?? preview)!;
          const y = series.priceToCoordinate(point.price);
          if (y !== null) {
            ctx.strokeStyle = blue;
            ctx.lineWidth = 2;
            dot(x(point.time), y);
          }
        }
      });
    },
  };
  const views = [{ renderer: () => renderer }];
  const primitive: ISeriesPrimitive = {
    attached({ requestUpdate }) {
      redraw = requestUpdate;
    },
    paneViews: () => views,
  };
  series.attachPrimitive(primitive);

  // Native pointer events keep rapid pairs of taps distinct. Drags and pinches
  // remain available for the chart's normal pan and zoom behaviour.
  function down(event: PointerEvent) {
    pressed =
      props && props.drawingTool !== "cursor" && event.isPrimary && event.button === 0 && anchor(event)
        ? event
        : undefined;
    if (pressed && event.pointerType === "touch") {
      preview = anchor(event);
      redraw();
    }
  }
  function move(event: PointerEvent) {
    if (!props || props.drawingTool === "cursor") return;
    if (pressed && Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > 6) {
      pressed = undefined;
    }
    preview =
      event.isPrimary && (!event.buttons || event.pointerType === "touch") ? anchor(event) : undefined;
    redraw();
  }
  function leave() {
    if (!pressed && !preview) return;
    pressed = preview = undefined;
    redraw();
  }
  function up(event: PointerEvent) {
    const previous = pressed;
    pressed = undefined;
    if (!previous || previous.pointerId !== event.pointerId || !props || props.drawingTool === "cursor")
      return;
    const end = anchor(event);
    if (!end || Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY) > 6)
      return;
    preview = undefined;
    const type = props.drawingTool;
    if (type === "horizontal") {
      props.onDraw({ type, price: end.price });
    } else if (!start) {
      start = end;
    } else if (type === "long" || type === "short") {
      const sign = type === "long" ? 1 : -1;
      if (!stopAt) {
        if (sign * (start.price - end.price) > 0) stopAt = end;
      } else if (sign * (end.price - start.price) > 0) {
        const drawing = { type, from: start, to: end, stop: stopAt.price } as const;
        if (rewardRisk(drawing)) {
          props.onDraw(drawing);
          start = stopAt = undefined;
        }
      }
    } else if (start.time !== end.time || start.price !== end.price) {
      props.onDraw({ type, from: start, to: end });
      start = undefined;
    }
    redraw();
  }
  surface.addEventListener("pointerdown", down);
  surface.addEventListener("pointermove", move);
  surface.addEventListener("pointerup", up);
  surface.addEventListener("pointerleave", leave);
  surface.addEventListener("pointercancel", leave);

  return {
    update(next: Candle[], nextProps: DrawingProps, nextDark: boolean) {
      const toolChanged = props?.drawingTool !== nextProps.drawingTool;
      const changed = toolChanged || props?.drawings !== nextProps.drawings;
      if (toolChanged || props?.drawings.length !== nextProps.drawings.length) {
        start = stopAt = preview = pressed = undefined;
      }
      if (changed || dark !== nextDark) redraw();
      rows = next;
      props = nextProps;
      dark = nextDark;
    },
    destroy() {
      surface.removeEventListener("pointerdown", down);
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("pointerup", up);
      surface.removeEventListener("pointerleave", leave);
      surface.removeEventListener("pointercancel", leave);
      series.detachPrimitive(primitive);
    },
  };
}
