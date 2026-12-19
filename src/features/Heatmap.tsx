"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { clock, short } from "@/lib/format";
import type { DepthBook } from "@/lib/depth";
import { binPrice, heatGrid, keepBook } from "./heatGrid";
import s from "./orderFlow.module.css";

type Grid = NonNullable<ReturnType<typeof heatGrid>>;
function draw(canvas: HTMLCanvasElement, grid: Grid) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const w = (canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio)));
  const h = (canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio)));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const stepX = w / grid.columns.length;
  const stepY = h / grid.rows;
  ctx.strokeStyle = "#273853";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(0, (h * i) / 4);
    ctx.lineTo(w, (h * i) / 4);
    ctx.stroke();
  }
  ctx.beginPath();
  let previous = false;
  grid.columns.forEach((col, i) => {
    if (!col) {
      previous = false;
      return;
    }
    const x = i * stepX;
    col.cells.forEach(({ bid, ask }, row) => {
      if (!bid && !ask) return;
      // A bid and an ask can land in the same bin on a moving market.
      const unit = bid && ask ? stepY / 2 : stepY;
      for (const isAsk of [true, false]) {
        const amount = isAsk ? ask : bid;
        if (!amount) continue;
        ctx.fillStyle = isAsk ? "#ff657e" : "#17e7b0";
        ctx.globalAlpha = 0.12 + 0.88 * Math.sqrt(amount / grid.peak);
        ctx.fillRect(x, row * stepY + (isAsk ? 0 : stepY - unit), stepX + 0.3, Math.max(1, unit - 0.45));
      }
    });
    const y = ((grid.top - col.mid) / grid.step) * stepY;
    if (!previous) ctx.moveTo(x, y);
    ctx.lineTo(x + stepX * 0.5, y);
    if (!grid.columns[i + 1]) ctx.lineTo(x + stepX, y);
    previous = true;
  });
  ctx.strokeStyle = "#fff1b5";
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.45 * ratio;
  ctx.stroke();
}
function Plot({ grid }: { grid: Grid }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const resize = () => draw(canvas, grid);
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    return () => observer.disconnect();
  }, [grid]);
  const i = hover
    ? Math.min(grid.columns.length - 1, Math.floor(hover.x * grid.columns.length))
    : grid.columns.length - 1;
  const row = hover ? Math.min(grid.rows - 1, Math.floor(hover.y * grid.rows)) : 0;
  const col = grid.columns[i];
  const cell = col?.cells[row];
  return (
    <>
      <div className={s.plot}>
        <div
          className={s.chart}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setHover({
              x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
              y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)),
            });
          }}
        >
          <canvas
            ref={ref}
            role="img"
            aria-label={
              "Visible bid and ask liquidity by price, " +
              grid.columns.filter(Boolean).length +
              " observations. Peak " +
              short(grid.peak) +
              " USDT."
            }
          />
          {hover && (
            <>
              <i className={s.crossX} style={{ left: hover.x * 100 + "%" }} />
              <i className={s.crossY} style={{ top: hover.y * 100 + "%" }} />
              <div
                className={s.tip}
                style={{
                  [hover.x > 0.5 ? "right" : "left"]: "7px",
                  [hover.y > 0.5 ? "top" : "bottom"]: "6px",
                }}
              >
                {clock((grid.start + i) * 1000)} UTC ·{" "}
                {binPrice(grid.top - (row + 0.5) * grid.step, grid.step)}
                <br />
                {cell ? "Bid " + short(cell.bid) + " · Ask " + short(cell.ask) + " USDT" : "No snapshot"}
              </div>
            </>
          )}
        </div>
        <div className={s.axis}>
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n}>{binPrice(grid.top - (grid.step * grid.rows * n) / 4, grid.step)}</span>
          ))}
        </div>
        <div className={s.time}>
          {[grid.start, Math.floor((grid.start + grid.end) / 2), grid.end].map((t) => (
            <span key={t}>{clock(t * 1000)}</span>
          ))}
        </div>
      </div>
      <div className={s.legend}>
        <span>
          <i /> Bids
        </span>
        <span>
          <i /> Asks
        </span>
        <span>
          <i /> Mid
        </span>
        <span>Peak bin · {short(grid.peak)} USDT</span>
      </div>
    </>
  );
}

export default memo(function Heatmap({ book, levels }: { book: DepthBook | null; levels: number }) {
  const [history, setHistory] = useState<DepthBook[]>([]);
  const [seconds, setSeconds] = useState(60);
  useEffect(() => {
    if (!book) return;
    const handle = requestAnimationFrame(() => setHistory((previous) => keepBook(previous, book)));
    return () => cancelAnimationFrame(handle);
  }, [book]);
  const grid = useMemo(() => heatGrid(history, levels, seconds), [history, levels, seconds]);
  return (
    <section className={"panel " + s.tile} aria-label="Order book heatmap">
      <div className={s.heading}>
        <h2>Liquidity heatmap</h2>
        <div className="tabs" role="group" aria-label="Heatmap window">
          {[30, 60, 300].map((n) => (
            <button key={n} aria-pressed={seconds === n} onClick={() => setSeconds(n)}>
              {n < 60 ? n + "s" : n / 60 + "m"}
            </button>
          ))}
        </div>
      </div>
      {grid && book ? (
        <Plot grid={grid} />
      ) : (
        <div className={s.missing}>Waiting for depth snapshots…</div>
      )}
      <p className={s.caption}>
        One snapshot per second since opening this market. Brighter levels show more visible value. Gaps
        indicate missing snapshots.
      </p>
    </section>
  );
});
