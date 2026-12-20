import type { IChartApi, ISeriesApi, ISeriesPrimitive, SeriesType } from "lightweight-charts";
import type { ChartTargets, LevelKey } from "./ChartWorkspace";
import { price } from "@/lib/format";
import s from "./paperLevels.module.css";

export type ChartExits = {
  ticket: ChartTargets["options"][number];
  picking: LevelKey | null;
  estimate: ChartTargets["estimate"];
  apply: (id: string, field: LevelKey, value: number) => void;
  edit: (field: LevelKey) => void;
};

type Gesture = {
  pointer: number;
  field: LevelKey;
  origin: number;
  offset: number;
  placed: boolean;
};

const fields = ["takeProfit", "stopLoss"] as const;
const valid = (v: number | undefined): v is number => !!v && v > 0 && Number.isFinite(v);

// A dedicated layer captures just the exit handles and armed price picks. The chart keeps
// its ordinary pan/zoom and drawing gestures elsewhere, including in the indicator panes.
export function createExitLayer(
  surface: HTMLDivElement,
  chart: IChartApi,
  series: ISeriesApi<SeriesType>,
  digits: number,
) {
  let config: ChartExits | undefined;
  let drag: Gesture | undefined;
  let frame = 0;
  let range: { minValue: number; maxValue: number } | undefined;
  let invalidate = () => {};
  const preview = document.createElement("div");
  preview.className = s.guide;
  preview.hidden = true;
  const label = document.createElement("span");
  preview.append(label);
  const handles = fields.map((field) => {
    const handle = document.createElement("button");
    handle.className = s.handle;
    handle.type = "button";
    handle.dataset.field = field;
    handle.addEventListener("click", (e) => {
      if (e.detail === 0) config?.edit(field);
    });
    handle.hidden = true;
    surface.append(handle);
    return handle;
  });
  surface.append(preview);

  function layout() {
    frame = 0;
    if (!config) return;
    const size = chart.paneSize(0);
    surface.style.width = size.width + "px";
    surface.style.height = size.height + "px";
    const { ticket, picking } = config;
    const ys = fields.map((field) =>
      valid(ticket[field]) ? series.priceToCoordinate(ticket[field]) : null,
    );
    // When a trailing stop approaches the target keep both grab points reachable.
    const crowded = ys[0] !== null && ys[1] !== null && Math.abs(ys[0] - ys[1]) < 32;
    handles.forEach((button, index) => {
      const field = fields[index];
      const y = ys[index];
      button.hidden = !!picking || y === null || y < 0 || y > size.height;
      if (button.hidden || y === null) return;
      const name = index === 0 ? "Take profit" : "Stop loss";
      button.style.top = Math.max(14, Math.min(y, size.height - 14)) + "px";
      button.style.left = crowded && index === 1 ? "64px" : "6px";
      const text = index === 0 ? "TP" : "SL";
      if (button.textContent !== text) button.textContent = text;
      button.title = name + " " + price(ticket[field]!) + " · " + ticket.label + " · Drag to adjust";
      button.setAttribute("aria-label", "Adjust " + name.toLowerCase() + " for " + ticket.label);
    });
  }

  function schedule() {
    if (config && !frame) frame = requestAnimationFrame(layout);
  }
  const primitive: ISeriesPrimitive = {
    attached({ requestUpdate }) {
      invalidate = requestUpdate;
    },
    updateAllViews: schedule,
    autoscaleInfo: () => (range ? { priceRange: range } : null),
  };
  series.attachPrimitive(primitive);

  function previewAt(event: PointerEvent) {
    if (!config) return;
    const field = drag?.field ?? config.picking;
    if (!field) return;
    const rect = surface.getBoundingClientRect();
    const y = event.clientY - rect.top - (drag?.offset ?? 0);
    const raw = series.coordinateToPrice(y);
    if (
      raw === null ||
      y < 0 ||
      y >= rect.height ||
      event.clientX < rect.left ||
      event.clientX >= rect.right
    ) {
      preview.hidden = true;
      return;
    }
    const value = Number(raw.toFixed(digits));
    const result = valid(value) ? config.estimate(config.ticket.id, field, value) : null;
    const short = field === "takeProfit" ? "TP" : "SL";
    preview.hidden = false;
    preview.style.top = y + "px";
    preview.dataset.field = field;
    preview.dataset.above = String(y >= 62);
    label.textContent =
      short +
      " " +
      price(value) +
      " · " +
      (result ? "Est. " + result.text : "Check price and order settings");
    return value;
  }

  function cancel() {
    const pointer = drag?.pointer;
    drag = undefined;
    preview.hidden = true;
    delete surface.dataset.dragging;
    if (pointer !== undefined && surface.hasPointerCapture(pointer))
      surface.releasePointerCapture(pointer);
  }
  function down(event: PointerEvent) {
    if (drag || !event.isPrimary) return cancel();
    if (!config || event.button !== 0) return;
    const field = config.picking ?? fields.find((_, index) => event.target === handles[index]);
    if (!field) return;
    event.preventDefault();
    const value = config.ticket[field];
    const y = !config.picking && valid(value) ? series.priceToCoordinate(value) : null;
    const offset = y === null ? 0 : event.clientY - surface.getBoundingClientRect().top - y;
    drag = { pointer: event.pointerId, field, origin: event.clientY, offset, placed: !!config.picking };
    surface.dataset.dragging = "true";
    surface.setPointerCapture(event.pointerId);
    previewAt(event);
  }
  function move(event: PointerEvent) {
    if (event.isPrimary && (!drag || event.pointerId === drag.pointer)) previewAt(event);
  }
  function up(event: PointerEvent) {
    if (!config || !drag || event.pointerId !== drag.pointer) return;
    const { field, origin, placed } = drag;
    const next = previewAt(event);
    cancel();
    if (next !== undefined && (placed || Math.abs(event.clientY - origin) > 2)) {
      config.apply(config.ticket.id, field, next);
    } else if (!placed && next !== undefined) {
      config.edit(field);
    }
  }
  function leave() {
    if (!drag) preview.hidden = true;
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      cancel();
      return;
    }
    if (!config || drag) return;
    const field = fields.find((_, index) => event.target === handles[index]);
    const value = field && config.ticket[field];
    if (field && valid(value) && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const step = (event.shiftKey ? 10 : 1) * 10 ** -digits;
      config.apply(
        config.ticket.id,
        field,
        Number((value + (event.key === "ArrowUp" ? step : -step)).toFixed(digits)),
      );
    }
  }
  const events = new AbortController();
  const { signal } = events;
  surface.addEventListener("pointerdown", down, { signal });
  surface.addEventListener("pointermove", move, { signal });
  surface.addEventListener("pointerup", up, { signal });
  surface.addEventListener("pointerleave", leave, { signal });
  surface.addEventListener("pointercancel", cancel, { signal });
  surface.addEventListener("lostpointercapture", cancel, { signal });
  window.addEventListener("blur", cancel, { signal });
  window.addEventListener("keydown", key, { capture: true, signal });

  return {
    update(next: ChartExits | undefined, drawing: boolean) {
      const last = config?.ticket;
      const ticket = next?.ticket;
      const changed =
        last?.id !== ticket?.id ||
        last?.pending !== ticket?.pending ||
        last?.entry !== ticket?.entry ||
        last?.takeProfit !== ticket?.takeProfit ||
        last?.stopLoss !== ticket?.stopLoss;
      if (changed || config?.picking !== next?.picking || drawing) cancel();
      if (changed) {
        // Scale to only the managed ticket. Draft fields may contain incomplete numbers as users type.
        const levels =
          ticket && ticket.id !== "new"
            ? [ticket.entry, ticket.takeProfit, ticket.stopLoss].filter(valid)
            : [];
        range = levels.length
          ? { minValue: Math.min(...levels), maxValue: Math.max(...levels) }
          : undefined;
        invalidate();
      }
      config = next;
      surface.hidden = !next || drawing;
      surface.dataset.picking = String(!!next?.picking);
      schedule();
    },
    destroy() {
      events.abort();
      cancel();
      series.detachPrimitive(primitive);
      cancelAnimationFrame(frame);
      surface.replaceChildren();
    },
  };
}
