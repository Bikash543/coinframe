import Image from "next/image";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { memo, useId } from "react";

import iconSymbols from "@/lib/icon-symbols.json";
const icons = new Set(iconSymbols);
export function Coin({ symbol, size = 28 }: { symbol: string; size?: number }) {
  if (!icons.has(symbol)) {
    const hue = (symbol.charCodeAt(0) * 71 + symbol.charCodeAt(symbol.length - 1) * 23) % 360;
    return (
      <span
        className="coin initial"
        aria-hidden
        style={{
          width: size,
          height: size,
          backgroundColor: "hsl(" + hue + " 48% 42%)",
          fontSize: size * 0.4,
        }}
      >
        {symbol.slice(0, 2)}
      </span>
    );
  }
  return (
    <Image
      unoptimized
      className="coin"
      src={"/coins/" + symbol + ".svg"}
      width={size}
      height={size}
      alt=""
    />
  );
}
export function Delta({ value, badge = false }: { value: number; badge?: boolean }) {
  const Arrow = value < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <span
      className={
        "delta " + (value < 0 ? "negative" : value > 0 ? "positive" : "neutral") + (badge ? " badge" : "")
      }
    >
      {badge && value !== 0 ? <Arrow size={14} strokeWidth={2.4} aria-hidden /> : null}
      <span className={badge ? "sr-only" : ""}>{value < 0 ? "−" : value > 0 ? "+" : ""}</span>
      {Math.abs(value).toFixed(2)}%
    </span>
  );
}
export const Spark = memo(function Spark({ data, down }: { data?: number[]; down: boolean }) {
  const id = useId().replace(/:/g, "");
  if (!data || data.length < 2) return null;
  const low = Math.min(...data),
    range = Math.max(...data) - low;
  const path = data
    .map(
      (v, i) =>
        (i ? "L" : "M") +
        ((i / (data.length - 1)) * 110).toFixed(2) +
        " " +
        (range ? 40 - ((v - low) / range) * 35 : 21).toFixed(2),
    )
    .join(" ");
  return (
    <svg
      viewBox="0 0 110 50"
      preserveAspectRatio="none"
      className={"spark " + (down ? "negative" : "positive")}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity=".21" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + " L110 50 L0 50 Z"} fill={"url(#" + id + ")"} />
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        fill="none"
      />
    </svg>
  );
});
