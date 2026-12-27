"use client";
import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Pause, Play, RotateCcw } from "lucide-react";
import Link from "./IntentLink";
import sample from "./scalpSample.json";
import type { Trial } from "@/lib/scalp";
import s from "@/app/landing.module.css";

const [time, side, pattern, entry, stop, target, , outcome, exit, duration, net, regime, focused] =
  sample.trial as Trial;
const candles = sample.candles;
const lead = candles.length - duration;
const maximum = Math.max(target, stop, ...candles.map((c) => c[1]));
const minimum = Math.min(target, stop, ...candles.map((c) => c[2]));
const y = (price: number) => 16 + (172 * (maximum - price)) / (maximum - minimum);
const x = (index: number) => ((index + 0.5) * 376) / candles.length;
const funds = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const label = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
}).format(time * 1000);
const end = outcome === "Target" ? "Target reached" : "Stop reached";
const replay =
  "/scalp-replay?coin=BTC&rr=2&side=" +
  side +
  "&pattern=" +
  pattern +
  "&regime=" +
  regime +
  (focused ? "&mode=focused" : "&mode=all");

export default function ScalpPreview() {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const done = step === duration;
  const last = done ? exit : step ? candles[lead + step - 1][3] : entry;
  useEffect(() => {
    if (!playing || done) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) {
        setPlaying(false);
        return;
      }
      setStep(step + 1);
      if (step + 1 === duration) setPlaying(false);
    }, 850);
    return () => window.clearTimeout(timer);
  }, [playing, step, done]);

  return (
    <section className={s.spotlight} aria-labelledby="sample-title">
      <div className={s.wrap}>
        <div className={s.explain}>
          <span className={s.eyebrow}>Scalp radar &amp; replay</span>
          <h2 id="sample-title">
            Would this trade <br />
            hit its target?
          </h2>
          <p>
            Play through a past Bitcoin {pattern.toLowerCase()} in five-minute steps. Then compare
            similar setups to see how often the target came first and what fees cost.
          </p>
          <div className={s.previewLinks}>
            <Link href="/scalp-radar">
              Open radar <ArrowRight size={16} />
            </Link>
            <Link href={replay}>
              Compare setups <ArrowUpRight size={15} />
            </Link>
          </div>
        </div>
        <div className={s.replay}>
          <div className={s.replayHead}>
            <div>
              <strong>BTC / USDT</strong>
              <span>5m · {side} · 1:2</span>
            </div>
            <span>Historical · {label}</span>
          </div>
          <div className={s.replayPlot}>
            <svg
              viewBox="0 0 376 204"
              preserveAspectRatio="none"
              role="img"
              aria-label={
                "BTC " +
                side.toLowerCase() +
                " trade, " +
                step * 5 +
                " minutes elapsed. Price " +
                funds.format(last) +
                " USDT."
              }
            >
              <rect
                x={x(lead)}
                y={y(Math.max(target, entry))}
                width={376 - x(lead)}
                height={Math.abs(y(target) - y(entry))}
                fill="var(--green)"
                fillOpacity=".09"
              />
              <rect
                x={x(lead)}
                y={y(Math.max(stop, entry))}
                width={376 - x(lead)}
                height={Math.abs(y(stop) - y(entry))}
                fill="var(--red)"
                fillOpacity=".08"
              />
              {[target, entry, stop].map((p, i) => (
                <line
                  x1={0}
                  x2={376}
                  y1={y(p)}
                  y2={y(p)}
                  key={p}
                  stroke={["var(--green)", "var(--blue)", "var(--red)"][i]}
                  strokeDasharray="4 5"
                  strokeOpacity=".75"
                />
              ))}
              {candles.slice(0, lead + step).map(([o, h, l, c], i) => {
                const color = c >= o ? "var(--green)" : "var(--red)";
                return (
                  <g key={i} fill={color}>
                    <path d={"M" + x(i) + " " + y(h) + "V" + y(l)} stroke={color} strokeWidth={1.5} />
                    <rect
                      x={x(i) - 5}
                      width={10}
                      y={y(Math.max(o, c))}
                      height={Math.max(1.8, Math.abs(y(o) - y(c)))}
                    />
                  </g>
                );
              })}
              <circle
                cx={x(lead + Math.max(0, step - 1))}
                cy={y(last)}
                r="4.5"
                stroke="var(--surface)"
                strokeWidth={1.8}
                fill="var(--blue)"
              />
            </svg>
            {[
              [target, "Target", "green"],
              [entry, "Entry", "blue"],
              [stop, "Stop", "red"],
            ].map(([p, name, color]) => (
              <div
                key={name}
                style={{ top: (y(Number(p)) / 204) * 100 + "%", color: "var(--" + color + ")" }}
              >
                {name}
                <b>{funds.format(Number(p))}</b>
              </div>
            ))}
          </div>
          <div className={s.player}>
            <button
              type="button"
              onClick={() => {
                if (done) setStep(0);
                setPlaying(!playing);
              }}
              aria-label={playing ? "Pause replay" : done ? "Restart replay" : "Play replay"}
            >
              {playing ? (
                <Pause size={15} />
              ) : done ? (
                <RotateCcw size={15} />
              ) : (
                <Play size={15} fill="currentColor" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={duration}
              step={1}
              value={step}
              aria-label="Replay elapsed time"
              aria-valuetext={step * 5 + " minutes"}
              onChange={(e) => {
                setPlaying(false);
                setStep(Number(e.target.value));
              }}
            />
            <span>
              {step * 5} / {duration * 5} min
            </span>
          </div>
          <div className={s.replayMeta} role="status">
            <span>
              {done ? end : step ? "In progress" : "At entry"} · {funds.format(last)}
            </span>
            <span>
              {done
                ? (net > 0 ? "+" : "") + net.toFixed(3) + "% net at 1×"
                : sample.source +
                  " spot · UTC " +
                  new Date((time + step * 300) * 1000).toISOString().slice(11, 16)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
