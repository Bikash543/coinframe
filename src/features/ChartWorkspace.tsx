"use client";
import { LoadingPulse } from "./Loading";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronsRight,
  Crosshair,
  Eye,
  EyeOff,
  Minus,
  Plus,
  RectangleHorizontal,
  Redo2,
  RotateCcw,
  Ruler,
  Trash2,
  Undo2,
  X,
  ChartNoAxesGantt,
  MoveUpRight,
  TrendingUp,
  TrendingDown,
  type LucideIcon,
} from "lucide-react";
import { price } from "@/lib/format";
import levels from "./paperLevels.module.css";
import type { LiveMarket } from "./LiveSpotPrice";
import type { Candle } from "@/lib/market";
import { defaultIndicators, type IndicatorSettings } from "./indicatorMath";
import { isDrawing, type Drawing, type DrawingTool } from "./chartDrawings";
import Chart, { type ChartControls } from "./PriceChart";
import type { PaperChart } from "./paperChart";
import s from "./chartTools.module.css";

const studies = [
  { id: "sma", name: "Simple moving average", short: "SMA", color: "amber" },
  { id: "ema", name: "Exponential moving average", short: "EMA", color: "purple" },
  { id: "bands", name: "Bollinger Bands", short: "BB 20, 2", color: "blue" },
  { id: "rsi", name: "Relative strength index", short: "RSI 14", color: "purple" },
  { id: "macd", name: "MACD", short: "12, 26, 9", color: "blue" },
] as const;
const drawingTools: { id: DrawingTool; label: string; icon: LucideIcon; hint?: string }[] = [
  { id: "cursor", label: "Crosshair", icon: Crosshair },
  {
    id: "trend",
    label: "Trend line",
    icon: MoveUpRight,
    hint: "Choose the start and end points of the line.",
  },
  {
    id: "horizontal",
    label: "Horizontal line",
    icon: Minus,
    hint: "Select a price level on the chart.",
  },
  {
    id: "rectangle",
    label: "Rectangle",
    icon: RectangleHorizontal,
    hint: "Select two opposite corners of the zone.",
  },
  {
    id: "fibonacci",
    label: "Fibonacci retracement",
    icon: ChartNoAxesGantt,
    hint: "Choose two swing points to show retracement levels.",
  },
  {
    id: "long",
    label: "Long position",
    icon: TrendingUp,
    hint: "Pick entry, stop below, then target above. The last point sets width. R:R excludes fees. Drawing only.",
  },
  {
    id: "short",
    label: "Short position",
    icon: TrendingDown,
    hint: "Pick entry, stop above, then target below. The last point sets width. R:R excludes fees. Drawing only.",
  },
  {
    id: "measure",
    label: "Measure price change",
    icon: Ruler,
    hint: "Select two points to measure the price change.",
  },
];
const none: Drawing[] = [];
const maxDrawings = 100;
const validPeriod = (n: number) => Number.isInteger(n) && n >= 2 && n <= 200;

function loadStudies(key: string) {
  const state = { ...defaultIndicators };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved) {
      for (const { id } of studies) if (typeof saved[id] === "boolean") state[id] = saved[id];
      for (const field of ["smaPeriod", "emaPeriod"] as const)
        if (validPeriod(saved[field])) state[field] = saved[field];
    }
  } catch {
    /* Keep the chart usable if storage is disabled. */
  }
  return state;
}

function Period({
  label,
  value,
  update,
}: {
  label: string;
  value: number;
  update: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  function commit() {
    if (validPeriod(Number(draft))) update(Number(draft));
    else setDraft(String(value));
  }
  return (
    <input
      type="number"
      aria-label={label + " period"}
      title="Period in candles (2 to 200)"
      min={2}
      max={200}
      step={1}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}
export type LevelKey = "takeProfit" | "stopLoss";
export type ChartTargets = {
  options: {
    id: string;
    label: string;
    side?: "Long" | "Short";
    entry?: number;
    pending?: boolean;
    takeProfit?: number;
    stopLoss?: number;
  }[];
  selected: string;
  select: (id: string) => void;
  setPrice: (id: string, field: LevelKey, value: number | undefined) => string | null;
  estimate: (id: string, field: LevelKey, value: number) => { text: string; profit: number } | null;
};
type Props = LiveMarket & {
  asOf?: number;
  alternateSource?: string;
  targets?: ChartTargets;
  owner: string | null;
  interval: number;
  line: boolean;
  candles: Candle[];
  orders?: PaperChart;
  loading: boolean;
  retry: () => void;
};

export default function ChartWorkspace({
  alternateSource,
  feed,
  source,
  now,
  asOf,
  owner,
  symbol,
  interval,
  line,
  candles,
  orders,
  loading,
  retry,
  targets,
}: Props) {
  const storage = "coinframe.chart.v1." + (owner ?? "guest");
  const drawingKey = storage + ".drawings." + symbol + (alternateSource ? "." + alternateSource : "");
  const studyKey = storage + ".indicators";
  const [indicators, setIndicators] = useState<IndicatorSettings>(defaultIndicators);
  const [drawings, setDrawings] = useState<Drawing[]>(none);
  const [redo, setRedo] = useState<Drawing[][]>([]);
  const [undo, setUndo] = useState<Drawing[][]>([]);
  const [tool, chooseTool] = useState<DrawingTool>("cursor");
  const [pick, setPick] = useState<{ id: string; pending?: boolean; field: LevelKey } | null>(null);
  const [issue, setIssue] = useState<{ id: string; text: string }>();
  const selected = targets?.options.find((t) => t.id === targets.selected);
  // Switching tickets from the list or filling a pending order ends the old edit.
  if (pick && (selected?.id !== pick.id || selected.pending !== pick.pending)) setPick(null);
  if (issue && issue.id !== selected?.id) setIssue(undefined);
  const picking = pick?.field ?? null;
  const warning = issue?.text;
  const setTool = useCallback((tool: DrawingTool) => {
    chooseTool(tool);
    setPick(null);
    setIssue(undefined);
  }, []);
  function editPrice(field: LevelKey) {
    setTool("cursor");
    if (selected && picking !== field) setPick({ id: selected.id, pending: selected.pending, field });
  }
  function applyPrice(id: string, field: LevelKey, value?: number) {
    if (!targets || !selected || id !== selected.id) return;
    const problem =
      value !== undefined && (!Number.isFinite(value) || value <= 0)
        ? "Enter a positive price."
        : targets.setPrice(id, field, value);
    if (problem) setIssue({ id, text: problem });
    else setTool("cursor");
  }
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [controls, setControls] = useState<ChartControls | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const count = studies.filter((item) => indicators[item.id]).length;
  const activeTool = drawingTools.find((item) => item.id === tool);
  const panels = Number(indicators.rsi) + Number(indicators.macd);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIndicators(loadStudies(studyKey));
      try {
        const saved = JSON.parse(localStorage.getItem(drawingKey) ?? "[]");
        if (Array.isArray(saved)) setDrawings(saved.filter(isDrawing).slice(-maxDrawings));
      } catch {
        setTemporary(true);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [drawingKey, studyKey]);

  function save(key: string, data: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      setTemporary(true);
    }
  }
  function updateStudies(next: IndicatorSettings) {
    setIndicators(next);
    save(studyKey, next);
  }
  const change = useCallback(
    (next: Drawing[]) => {
      setTool("cursor");
      setHidden(false);
      setDrawings(next);
      save(drawingKey, next);
    },
    [drawingKey, setTool],
  );
  const add = useCallback(
    (drawing: Drawing) => {
      if (drawings.length >= maxDrawings) return;
      setUndo((previous) => [...previous.slice(-49), drawings]);
      setRedo([]);
      change([...drawings, drawing]);
    },
    [drawings, change],
  );
  function clear() {
    setUndo((previous) => [...previous.slice(-49), drawings]);
    setRedo([]);
    change([]);
  }
  function step(back: boolean) {
    const past = back ? undo : redo;
    const last = past.at(-1);
    if (!last) return;
    (back ? setUndo : setRedo)(past.slice(0, -1));
    (back ? setRedo : setUndo)((previous) => [...previous, drawings]);
    change(last);
  }
  function snapshot() {
    if (!controls) return;
    const link = document.createElement("a");
    link.download = "Coinframe-" + symbol + "USDT-" + interval + "m.png";
    link.href = controls.screenshot().toDataURL("image/png");
    link.click();
  }
  useEffect(() => {
    if (!open && tool === "cursor" && !picking) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (open) {
        setOpen(false);
        menuButton.current?.focus();
      } else setTool("cursor");
    }
    function away(event: PointerEvent) {
      if (open && !menu.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", away);
    };
  }, [open, tool, picking, setTool]);

  const nothing = !drawings.length;
  const noChart = !controls || !candles.length;
  return (
    <>
      <div className={s.toolbar}>
        <div className={s.picker} ref={menu}>
          <button
            ref={menuButton}
            type="button"
            className={s.studies}
            aria-label="Indicators"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setTool("cursor");
            }}
          >
            <ChartNoAxesCombined size={16} />
            Indicators{count > 0 && <b>{count}</b>}
            <ChevronDown size={13} />
          </button>
          {open && (
            <div className={s.popover} role="group" aria-label="Chart indicators">
              <div className={s.header}>
                <strong>Indicators</strong>
                <button aria-label="Close indicators" onClick={() => setOpen(false)}>
                  <X size={16} />
                </button>
              </div>
              {studies.map(({ id, name, short, color }) => {
                const period = id === "sma" ? "smaPeriod" : id === "ema" ? "emaPeriod" : null;
                return (
                  <div className={s.option} key={id}>
                    <button
                      aria-pressed={indicators[id]}
                      aria-label={name}
                      onClick={() => updateStudies({ ...indicators, [id]: !indicators[id] })}
                    >
                      <span className={s.check}>{indicators[id] && <Check size={14} />}</span>
                      <span>
                        {name}
                        <small data-color={color}>{short}</small>
                      </span>
                    </button>
                    {period && (
                      <Period
                        key={indicators[period]}
                        label={short}
                        value={indicators[period]}
                        update={(v) => updateStudies({ ...indicators, [period]: v })}
                      />
                    )}
                  </div>
                );
              })}
              <div className={s.footer}>
                <button onClick={() => updateStudies(defaultIndicators)}>Reset</button>
                <button onClick={() => setOpen(false)}>Done</button>
              </div>
            </div>
          )}
        </div>

        <div className={s.tools} role="group" aria-label="Drawing tools">
          {drawingTools.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              key={id}
              aria-label={label}
              title={label}
              aria-pressed={tool === id}
              disabled={id !== "cursor" && (noChart || drawings.length >= maxDrawings)}
              onClick={() => {
                if (id !== "cursor") setHidden(false);
                setTool(id === tool ? "cursor" : id);
              }}
            >
              <Icon size={16} />
            </button>
          ))}
          <i />
          <button
            title="Undo"
            aria-label="Undo drawing"
            disabled={!undo.length}
            onClick={() => step(true)}
          >
            <Undo2 size={16} />
          </button>
          <button
            title="Redo"
            aria-label="Redo drawing"
            disabled={!redo.length}
            onClick={() => step(false)}
          >
            <Redo2 size={16} />
          </button>
          <button
            title={hidden ? "Show drawings" : "Hide drawings"}
            aria-label={hidden ? "Show drawings" : "Hide drawings"}
            disabled={nothing}
            onClick={() => {
              setTool("cursor");
              setHidden(!hidden);
            }}
          >
            {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          <button title="Clear drawings" aria-label="Clear drawings" disabled={nothing} onClick={clear}>
            <Trash2 size={15} />
          </button>
        </div>
        <div className={s.view} role="group" aria-label="Chart view">
          <button
            title="Zoom out"
            aria-label="Zoom out"
            disabled={noChart}
            onClick={() => controls?.zoomOut()}
          >
            <Minus size={16} />
          </button>
          <button
            title="Zoom in"
            aria-label="Zoom in"
            disabled={noChart}
            onClick={() => controls?.zoomIn()}
          >
            <Plus size={16} />
          </button>
          <button
            title="Reset view"
            aria-label="Reset view"
            disabled={noChart}
            onClick={() => controls?.reset()}
          >
            <RotateCcw size={15} />
          </button>
          <button
            title="Go to latest candle"
            aria-label="Go to latest candle"
            disabled={noChart}
            onClick={() => controls?.latest()}
          >
            <ChevronsRight size={16} />
          </button>
          <button
            title="Save chart as PNG"
            aria-label="Save chart as PNG"
            disabled={noChart}
            onClick={snapshot}
          >
            <Camera size={16} />
          </button>
        </div>
      </div>
      {(count > 0 || !nothing) && (
        <div className={s.legend}>
          {studies
            .filter(({ id }) => indicators[id])
            .map(({ id, short, color }) => (
              <button
                key={id}
                data-color={color}
                title={"Remove " + id.toUpperCase()}
                aria-label={"Remove " + id.toUpperCase()}
                onClick={() => updateStudies({ ...indicators, [id]: false })}
              >
                {id === "sma"
                  ? "SMA " + indicators.smaPeriod
                  : id === "ema"
                    ? "EMA " + indicators.emaPeriod
                    : id === "macd"
                      ? "MACD " + short
                      : short}
                <X size={11} />
              </button>
            ))}
          {!nothing && (
            <span>
              {drawings.length} {drawings.length === 1 ? "drawing" : "drawings"}
              {hidden ? " hidden" : ""}
            </span>
          )}
        </div>
      )}
      {targets && (
        <div className={s.targets} role="group" aria-label="Set chart exits">
          <select
            title={selected?.label}
            aria-label="Order to manage"
            value={selected?.id ?? ""}
            onChange={(e) => {
              targets.select(e.target.value);
              setTool("cursor");
            }}
          >
            {!selected && (
              <option disabled value="">
                Select order
              </option>
            )}
            {targets.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          {(["takeProfit", "stopLoss"] as const).map((field) => {
            const title = field === "takeProfit" ? "Take profit" : "Stop loss";
            const value = selected?.[field];
            const show = !!value && value > 0 && Number.isFinite(value);
            return (
              <span key={field} data-level={field}>
                <button
                  disabled={!selected || noChart}
                  title={"Set " + title.toLowerCase() + " on chart"}
                  aria-label={"Set " + title.toLowerCase() + " on chart"}
                  aria-pressed={picking === field}
                  onClick={() => editPrice(field)}
                >
                  {show ? (field === "takeProfit" ? "TP " : "SL ") + price(value) : "+ " + title}
                </button>
                {show && (
                  <button
                    title={"Clear " + title.toLowerCase()}
                    aria-label={"Clear " + title.toLowerCase()}
                    onClick={() => selected && applyPrice(selected.id, field)}
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}
      {targets && selected && !picking && (
        <div className={s.estimates}>
          {(["takeProfit", "stopLoss"] as const).map((field) => {
            const value = selected[field];
            const result = value && targets.estimate(selected.id, field, value);
            if (!result) return null;
            return (
              <span key={field}>
                Est. {field === "takeProfit" ? "TP" : "SL"}{" "}
                <b className={result.profit >= 0 ? "positive" : "negative"}>{result.text}</b>
              </span>
            );
          })}
        </div>
      )}
      {picking && selected && (
        <form
          key={selected.id + picking}
          className={levels.precise}
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("level"));
            applyPrice(selected.id, picking, value);
          }}
        >
          <label>
            {picking === "takeProfit" ? "TP" : "SL"}
            <input
              name="level"
              type="number"
              step="any"
              min="0"
              required
              inputMode="decimal"
              aria-label={picking === "takeProfit" ? "Take profit price" : "Stop loss price"}
              defaultValue={selected[picking]}
              placeholder="Price in USDT"
            />
          </label>
          <button type="submit">Set price</button>
          <button type="button" onClick={() => setTool("cursor")}>
            Cancel
          </button>
          <span>Tap or drag on the chart.</span>
        </form>
      )}
      {warning && (
        <p className={s.hint} role="alert">
          {warning}
          <button type="button" onClick={() => setIssue(undefined)}>
            Dismiss
          </button>
        </p>
      )}
      {temporary && (
        <p className={s.hint}>Chart changes are temporary. Browser storage is unavailable.</p>
      )}
      {drawings.length >= maxDrawings && (
        <p className={s.hint}>100 drawings saved for this coin. Remove a drawing to add another.</p>
      )}
      {activeTool?.hint && (
        <div className={s.hint} role="status">
          <span>
            <b>{activeTool.label}</b> · {activeTool.hint}
          </span>
          <button onClick={() => setTool("cursor")}>Cancel</button>
        </div>
      )}
      <div className={s.plot} data-panels={panels}>
        {candles.length ? (
          <Chart
            key={symbol + interval + line}
            {...{ candles, interval, line, orders, indicators, feed, source, now, asOf, symbol }}
            onControls={setControls}
            drawings={hidden ? none : drawings}
            drawingTool={tool}
            onDraw={add}
            exits={
              targets && selected
                ? {
                    ticket: selected,
                    picking,
                    estimate: targets.estimate,
                    apply: applyPrice,
                    edit: editPrice,
                  }
                : undefined
            }
          />
        ) : (
          <div className="chart-placeholder">
            {loading ? (
              <LoadingPulse label="Loading market history" />
            ) : (
              <>
                Chart data unavailable.{" "}
                <button className="link" onClick={retry}>
                  Retry
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
