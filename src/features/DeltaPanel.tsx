"use client";

import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clock, short } from "@/lib/format";
import type { Trade } from "@/lib/market";
import { sampleSizes, volumeDelta, type DeltaPoint, type SampleSize } from "./volumeDelta";
import s from "./delta.module.css";

const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
function amount(value: number, signed = false) {
  const n = Math.abs(value);
  const text = n > 0 && n < 0.01 ? n.toPrecision(2) : money.format(n);
  return (value < 0 ? "−" : signed && n > 0 ? "+" : "") + text;
}

function axisLabel(value: number) {
  return value !== 0 && Math.abs(value) < 0.01 ? value.toExponential(1) : short(value);
}

function tone(n: number) {
  return n > 0 ? "positive" : n < 0 ? "negative" : "neutral";
}

function trace(points: DeltaPoint[]) {
  const values = points.map((point) => point.delta);
  const low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const y = (value: number) => (high === low ? 50 : 7 + 86 * ((high - value) / (high - low)));
  const zero = y(0);
  const coords = values.map((value, i) => ({ x: ((i + 1) * 100) / points.length, y: y(value) }));
  const line = "M0 " + zero + coords.map((p) => " L" + p.x.toFixed(3) + " " + p.y.toFixed(3)).join("");
  return { low, high, zero, coords, line };
}

function DeltaChart({ points }: { points: DeltaPoint[] }) {
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const { low, high, zero, coords, line } = useMemo(() => trace(points), [points]);
  const at = Math.min(cursor ?? points.length - 1, points.length - 1);
  const point = points[at],
    dot = coords[at];
  const stamp = new Date(point.time).toISOString().slice(11, 23);
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - box.left) / box.width;
    setCursor(Math.max(0, Math.min(points.length - 1, Math.round(ratio * points.length) - 1)));
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    switch (e.key) {
      case "ArrowDown":
      case "ArrowLeft":
        setCursor(Math.max(0, at - 1));
        break;
      case "ArrowUp":
      case "ArrowRight":
        setCursor(Math.min(points.length - 1, at + 1));
        break;
      case "Home":
        setCursor(0);
        break;
      case "End":
        setCursor(points.length - 1);
        break;
      case "Escape":
        setCursor(null);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  return (
    <div className={s.graph}>
      <div className={s.axis} aria-hidden>
        {zero > 23 && <span style={{ top: "7%" }}>{axisLabel(high)}</span>}
        <span style={{ top: zero + "%" }}>0</span>
        {zero < 77 && <span style={{ top: "93%" }}>{axisLabel(low)}</span>}
      </div>
      <div
        className={s.plot}
        role="slider"
        tabIndex={0}
        aria-label="Inspect cumulative volume delta"
        aria-valuemin={1}
        aria-valuemax={points.length}
        aria-valuenow={at + 1}
        aria-valuetext={`Trade ${at + 1} of ${points.length}, ${stamp} UTC, ${point.value > 0 ? "buy" : "sell"} ${amount(Math.abs(point.value))} USDT, cumulative delta ${amount(point.delta, true)} USDT`}
        onPointerDown={(e) => {
          e.currentTarget.focus({ preventScroll: true });
          inspect(e);
        }}
        onPointerMove={inspect}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setCursor(null);
        }}
        onPointerCancel={() => setCursor(null)}
        onKeyDown={navigate}
        onBlur={() => setCursor(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient
              id={id + "-line"}
              x1="0"
              x2="0"
              y1="0"
              y2="100"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset={zero + "%"} stopColor="var(--green)" />
              <stop offset={zero + "%"} stopColor="var(--red)" />
            </linearGradient>
            <linearGradient
              id={id + "-fill"}
              x1="0"
              x2="0"
              y1="0"
              y2="100"
              gradientUnits="userSpaceOnUse"
            >
              <stop stopColor="var(--green)" stopOpacity=".25" />
              <stop offset={zero + "%"} stopColor="var(--green)" stopOpacity=".03" />
              <stop offset={zero + "%"} stopColor="var(--red)" stopOpacity=".03" />
              <stop offset="1" stopColor="var(--red)" stopOpacity=".25" />
            </linearGradient>
          </defs>
          {[7, 50, 93]
            .filter((y) => Math.abs(y - zero) > 5)
            .map((y) => (
              <line
                key={y}
                x1="0"
                x2="100"
                y1={y}
                y2={y}
                stroke="var(--line)"
                strokeOpacity=".65"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          <line
            x1="0"
            x2="100"
            y1={zero}
            y2={zero}
            stroke="var(--muted)"
            strokeDasharray="4 4"
            strokeOpacity=".75"
            vectorEffect="non-scaling-stroke"
          />
          <path d={line + " L100 " + zero + " Z"} fill={`url(#${id}-fill)`} />
          <path
            d={line}
            stroke={`url(#${id}-line)`}
            fill="none"
            strokeWidth="1.8"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {cursor !== null && (
          <>
            <i className={s.guide} style={{ left: dot.x + "%" }} />
            <div
              className={s.tooltip}
              aria-hidden
              style={{
                left: `clamp(0px, calc(${dot.x}% - 85px), 100% - 170px)`,
                top: dot.y < 50 ? "51%" : "2%",
              }}
            >
              <span>
                #{at + 1} · {stamp} UTC
              </span>
              <div>
                {point.value > 0 ? "Buy" : "Sell"} · {amount(Math.abs(point.value))} USDT
              </div>
              <b className={tone(point.delta)}>CVD {amount(point.delta, true)} USDT</b>
            </div>
          </>
        )}
        <i
          aria-hidden
          className={s.dot + " " + tone(point.delta)}
          style={{ left: dot.x + "%", top: dot.y + "%" }}
        />
      </div>
    </div>
  );
}

function range(start: number, end: number) {
  const sameDate = Math.floor(start / 86400000) === Math.floor(end / 86400000);
  const time = (n: number) =>
    !sameDate
      ? new Date(n).toISOString().slice(5, 19).replace("T", " ")
      : end - start < 1000
        ? new Date(n).toISOString().slice(11, 23)
        : clock(n);
  return time(start) + " – " + time(end) + " UTC";
}

export default function DeltaPanel({
  symbol,
  trades,
  now,
}: {
  symbol: string;
  trades: Trade[];
  now: number;
}) {
  const [size, setSize] = useState<SampleSize>(100);
  const data = useMemo(() => volumeDelta(trades, symbol, size, now), [trades, symbol, size, now]);
  const count = data?.points.length ?? 0;
  return (
    <section className={"panel " + s.panel} aria-label="Cumulative volume delta">
      <header className={s.heading}>
        <div className={s.title}>
          <h2>Cumulative volume delta</h2>
          <span>{symbol}/USDT</span>
          {data?.stale && (
            <b className={s.stale} title="No trade in the last 90 seconds">
              Stale
            </b>
          )}
        </div>
        <div className={s.choices} role="group" aria-label="CVD sample size">
          Last
          {sampleSizes.map((n) => (
            <button
              type="button"
              key={n}
              onClick={() => setSize(n)}
              aria-pressed={size === n}
              aria-label={n + " trades"}
            >
              {n}
            </button>
          ))}
          trades
        </div>
      </header>
      {data ? (
        <>
          <dl className={s.stats}>
            <div>
              <dt>Net delta</dt>
              <dd className={tone(data.delta)}>
                {amount(data.delta, true)} <small>USDT</small>
              </dd>
            </div>
            <div>
              <dt>
                <i aria-hidden className="positive" />
                Taker buys
              </dt>
              <dd>{amount(data.buys)}</dd>
            </div>
            <div>
              <dt>
                <i aria-hidden className="negative" />
                Taker sells
              </dt>
              <dd>{amount(data.sells)}</dd>
            </div>
          </dl>
          <DeltaChart key={symbol + "-" + size} points={data.points} />
          <div className={s.caption}>
            <span>
              {count < size ? count + " of " + size : count} trades · Taker buys minus sells in USDT
            </span>
            <span>{range(data.start, data.end)}</span>
          </div>
        </>
      ) : (
        <p className={s.empty}>Waiting for {symbol}/USDT trades…</p>
      )}
    </section>
  );
}
