"use client";
import { memo, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Download, Plus, RefreshCw, X } from "lucide-react";
import { venue, type Ticker } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { type compareMarkets, spans, type Span } from "./marketComparison";
import { comparisonView, createCompareFeed, type CompareSnapshot } from "./compareFeed";
import s from "./compare.module.css";
import { isFreshQuote } from "./marketTiles";

const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";
function stamp(sec: number, span: Span, full = false) {
  const iso = new Date(sec * 1000).toISOString();
  return full
    ? iso.slice(0, 16).replace("T", " ")
    : span === "24h"
      ? iso.slice(11, 16)
      : iso.slice(5, 10);
}
type Series = ReturnType<typeof compareMarkets>;
function chartCSV({ times, lines }: Series) {
  const rows = [["UTC", ...lines.flatMap((l) => [l.symbol + " USDT", l.symbol + " change (%)"])]];
  times.forEach((t, i) =>
    rows.push([
      new Date(t * 1000).toISOString(),
      ...lines.flatMap((l) => [String(l.prices[i] ?? ""), l.values[i]?.toFixed(6) ?? ""]),
    ]),
  );
  const url = URL.createObjectURL(
    new Blob([rows.map((row) => row.join(",")).join("\r\n")], { type: "text/csv" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "Coinframe-comparison-" + times.at(-1) + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const Plot = memo(function Plot({ data, span }: { data: Series; span: Span }) {
  const { lines, times } = data;
  const [cursor, setCursor] = useState<{ time: number; series: number } | null>(null);
  // Keep the inspected UTC close fixed when the comparison window rolls forward.
  const last = times.length - 1;
  const selected = cursor ? times.indexOf(cursor.time) : -1;
  const index = selected < 0 ? last : selected;
  const date = stamp(times[index], span, true) + " UTC";
  const left = (100 * index) / last + "%";
  const { labels, y, strokes } = useMemo(() => {
    const all = lines.flatMap((l) => l.values.filter((n) => n !== null));
    const hi = Math.max(0, ...all),
      lo = Math.min(0, ...all);
    const scale = Math.max(0.01, (hi - lo) / 4);
    const mag = 10 ** Math.floor(Math.log10(scale));
    const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((t) => mag * t >= scale) ?? 10) * mag;
    const top = Math.max(1, Math.ceil(hi / step)),
      base = Math.min(-1, Math.floor(lo / step));
    const y = (v: number) => (300 * (top * step - v)) / ((top - base) * step);
    const strokes = lines.map(({ values }) =>
      values
        .map((v, i) => {
          if (v === null) return "";
          const start = values[i - 1] == null;
          // A lone close needs a round stroke, since a move alone draws nothing.
          const point = start && values[i + 1] == null ? "h0" : "";
          return (start ? "M" : "L") + ((1000 * i) / last).toFixed(2) + " " + y(v).toFixed(2) + point;
        })
        .join(" "),
    );
    return { labels: Array.from({ length: top - base + 1 }, (_, i) => (top - i) * step), y, strokes };
  }, [lines, last]);
  const guide = cursor && selected >= 0 ? lines[cursor.series]?.values[index] : null;

  function inspect(e: React.PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary) return;
    const box = e.currentTarget.getBoundingClientRect();
    const at = Math.max(0, Math.min(last, Math.round((last * (e.clientX - box.left)) / box.width)));
    const target = (300 * (e.clientY - box.top)) / box.height;
    let series = -1;
    let distance = Infinity;
    lines.forEach(({ values }, i) => {
      const value = values[at];
      if (value === null) return;
      const delta = Math.abs(y(value) - target);
      if (delta < distance) {
        series = i;
        distance = delta;
      }
    });
    if (selected !== at || cursor?.series !== series) setCursor({ time: times[at], series });
  }

  function navigate(e: React.KeyboardEvent<HTMLDivElement>) {
    const page = Math.round(last / 6);
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      PageDown: index - page,
      PageUp: index + page,
      Home: 0,
      End: last,
    };
    if (e.key === "Escape") {
      setCursor(null);
    } else {
      if (!Object.hasOwn(targets, e.key)) return;
      const at = Math.max(0, Math.min(last, targets[e.key]));
      const series =
        cursor && cursor.series >= 0 ? cursor.series : lines.findIndex((l) => l.values[at] != null);
      setCursor({ time: times[at], series });
    }
    e.preventDefault();
  }

  return (
    <>
      <div className={s.hover} aria-live="off">
        <time dateTime={new Date(times[index] * 1000).toISOString()}>{date}</time>
        {lines.map((l, i) => (
          <span key={l.symbol} data-series={i} data-active={guide != null && cursor?.series === i}>
            <i />
            {l.symbol} <b>{l.values[index] == null ? "—" : signed(l.values[index])}</b>
          </span>
        ))}
      </div>
      <span id="comparison-controls" hidden>
        Arrow keys move one close. Page Up and Page Down jump by one sixth of the period. Home and End go to
        the first and last close. Escape returns to the latest close.
      </span>
      <div
        className={s.plot}
        role="slider"
        tabIndex={0}
        aria-label="Performance at candle close"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={[
          date,
          ...lines.map(
            (l) => l.symbol + " " + (l.values[index] == null ? "unavailable" : signed(l.values[index])),
          ),
        ].join(", ")}
        aria-describedby="comparison-controls"
        onKeyDown={navigate}
        onBlur={() => setCursor(null)}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.focus({ preventScroll: true });
          inspect(e);
        }}
        onPointerMove={inspect}
        onPointerCancel={() => setCursor(null)}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setCursor(null);
        }}
      >
        {labels.map((n) => (
          <div key={n} className={s.grid} data-base={n === 0} style={{ top: y(n) / 3 + "%" }}>
            <span>{Number(n.toFixed(4))}%</span>
          </div>
        ))}
        <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
          {strokes.map((d, i) => (
            <path
              key={i}
              data-series={i}
              d={d}
              fill="none"
              stroke="var(--series)"
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {selected >= 0 && <div className={s.ruler} style={{ left }} />}
        {guide != null && (
          <div className={s.level} data-series={cursor?.series} style={{ top: y(guide) / 3 + "%" }} />
        )}
        {lines.map((l, i) =>
          l.values[index] === null ? null : (
            <i
              data-series={i}
              key={i}
              className={s.dot}
              data-active={guide != null && cursor?.series === i}
              style={{ left, top: y(l.values[index]) / 3 + "%" }}
            />
          ),
        )}
        <div className={s.times} aria-hidden>
          {selected >= 0 ? (
            <time style={{ left: `clamp(0px, calc(${left} - 74px), 100% - 148px)` }}>{date}</time>
          ) : (
            [0, 1, 2, 3, 4, 5, 6].map((i) => (
              <span key={i}>{stamp(times[Math.round((last * i) / 6)], span)}</span>
            ))
          )}
        </div>
      </div>
    </>
  );
});

type Props = {
  markets: string[];
  now: number;
  tickers: Ticker[];
  select: (symbol: string) => void;
  openSearch: () => void;
  remove: (symbol: string) => void;
};
export default memo(function Compare({ markets, tickers, select, openSearch, remove, now }: Props) {
  const [span, setSpan] = useState<Span>("7D");
  const [snapshot, setSnapshot] = useState<CompareSnapshot>();
  const [feed] = useState(() => createCompareFeed(setSnapshot));
  useEffect(() => feed.stop, [feed]);
  useEffect(() => feed.select(markets, span), [feed, markets, span]);
  const key = span + ":" + markets.join("-");
  const { data, busy, offline, failures, canRefresh, canRetry } = useMemo(
    () => comparisonView(snapshot, markets, span),
    [snapshot, markets, span],
  );
  const ready = data.lines.some((l) => l.values.some((n, i) => i > 0 && n !== null));
  const incomplete = data.lines.filter((l) => l.gaps).map((l) => l.symbol);
  const activeCloses = data.lines
    .filter((line) => line.change !== null)
    .sort((a, b) => b.change! - a.change!);
  const leader = activeCloses[0],
    laggard = activeCloses.at(-1);
  return (
    <div className={s.workspace}>
      <section className={"panel " + s.chart} aria-label="Relative performance">
        <div className={s.header}>
          <h2>Relative performance</h2>
          <div className="tabs" role="group" aria-label="Comparison period">
            {(Object.keys(spans) as Span[]).map((k) => (
              <button key={k} aria-pressed={span === k} onClick={() => setSpan(k)}>
                {k}
              </button>
            ))}
          </div>
          <button
            className="icon-button"
            aria-label="Refresh comparison"
            title={busy ? "Updating closes" : "Refresh"}
            aria-busy={busy}
            disabled={busy || offline || !canRefresh}
            onClick={feed.refresh}
          >
            <RefreshCw size={16} />
          </button>
          <button
            className="control"
            onClick={() => chartCSV(data)}
            disabled={!ready || (busy && incomplete.length > 0)}
          >
            <Download size={15} /> CSV
          </button>
        </div>
        <div className={s.selection}>
          {markets.map((m, i) => (
            <div className={s.chip} key={m} data-series={i}>
              <Coin symbol={m} size={19} />
              {m}{" "}
              {markets.length > 1 && (
                <button aria-label={"Remove " + m} onClick={() => remove(m)}>
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
          {markets.length < 4 && (
            <button className="control" onClick={openSearch}>
              <Plus size={15} /> Add market
            </button>
          )}
        </div>
        {leader && laggard && activeCloses.length > 1 && (
          <p className={s.lead} role="status">
            <strong>{span} spread</strong>{" "}
            {leader.change === laggard.change ? (
              "Equal returns"
            ) : (
              <>
                <b>{leader.symbol}</b> ahead of <b>{laggard.symbol}</b> by{" "}
                {(leader.change! - laggard.change!).toFixed(2)} percentage points
              </>
            )}
            {activeCloses.length !== markets.length &&
              " · " + activeCloses.length + " of " + markets.length + " markets"}
          </p>
        )}
        {!ready ? (
          <div className={s.empty} role="status">
            {offline
              ? "Offline. Comparison will resume when you reconnect."
              : busy
                ? "Aligning market data…"
                : "No comparable candles for this period. Try a shorter period or refresh."}
          </div>
        ) : (
          <Plot key={key} data={data} span={span} />
        )}
        {!busy && !offline && (incomplete.length > 0 || failures.length > 0) && (
          <p role="status" className={s.warning}>
            {failures.length > 0 && "Couldn’t refresh " + failures.join(", ") + ". "}
            {incomplete.length > 0
              ? "Missing closes for " + incomplete.join(", ") + ". Gaps hide the range and drawdown. "
              : "Showing previously confirmed closes. "}
            {canRetry ? (
              <button className="link" onClick={feed.retry}>
                Retry
              </button>
            ) : (
              "Retrying automatically."
            )}
          </p>
        )}
        <div className={s.info}>
          Each line starts at 0% at the first close.{" "}
          {spans[span].minutes === 15 ? "15m" : spans[span].minutes / 60 + "h"} closes · UTC · USDT
          <span role="status">
            {ready && (offline ? " · Offline" : busy ? " · Updating closes…" : "")}
          </span>
        </div>
      </section>
      <section className="panel" aria-label="Comparison details">
        <div className="panel-heading">
          <h2>Market breakdown</h2>
          <span className="subtle">Select a market to open its chart</span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Market",
                  "Spot price",
                  span + " change",
                  "Highest change",
                  "Lowest change",
                  "Max drawdown",
                  "24h volume",
                ].map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {markets.map((m, i) => {
                const t = tickers.find((q) => q.symbol === m && isFreshQuote(q, now));
                const l = data.lines[i];
                return (
                  <tr key={m}>
                    <td>
                      <button className={s.asset} onClick={() => select(m)} title={coinNames[m]}>
                        <Coin symbol={m} size={24} />
                        <b>{m}</b> <small>{venue(m)} closes</small>
                        <ArrowUpRight size={14} />
                      </button>
                    </td>
                    <td>{t ? price(t.price) : "—"}{t?.source && t.source!==venue(m) && <small className="quote-source">{t.source} spot</small>}</td>
                    {[l?.change, l?.high, l?.low, l?.drawdown].map((v, j) => (
                      <td key={j}>{v == null ? "—" : <Delta value={v} />}</td>
                    ))}
                    <td>{t ? short(t.volume) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className={s.foot}>
          Max drawdown is the largest drop from an earlier closing high in this period. Gaps hide the
          range and drawdown. Spot price and 24h volume use the indicated spot venue. Prices older than 90 seconds are omitted.
        </p>
      </section>
    </div>
  );
});
