"use client";
import { memo, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Download, Plus, RefreshCw, X } from "lucide-react";
import { venue, type Ticker, type Candle } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short } from "@/lib/format";
import { Coin, Delta } from "./Prices";
import { compareMarkets, spans, type Span } from "./marketComparison";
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
type Results = { key: string; data: Series; failures: string[] };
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
  const [cursor, setCursor] = useState<number | null>(null);
  const last = times.length - 1,
    index = cursor ?? last;
  const extent = useMemo(() => {
    const all = lines.flatMap((l) => l.values.filter((n) => n !== null));
    const hi = Math.max(0, ...all),
      lo = Math.min(0, ...all);
    const scale = Math.max(0.01, (hi - lo) / 4);
    const mag = 10 ** Math.floor(Math.log10(scale));
    const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((t) => mag * t >= scale) ?? 10) * mag;
    const top = Math.max(1, Math.ceil(hi / step)),
      base = Math.min(-1, Math.floor(lo / step));
    return {
      top: top * step,
      base: base * step,
      labels: Array.from({ length: top - base + 1 }, (_, i) => (top - i) * step),
    };
  }, [lines]);
  const x = (i: number) => (1000 * i) / last;
  const y = (v: number) => (300 * (extent.top - v)) / (extent.top - extent.base);
  const strokes = lines.map(({ values }) =>
    values
      .map((v, i) =>
        v === null ? "" : (values[i - 1] == null ? "M" : "L") + x(i).toFixed(2) + " " + y(v).toFixed(2),
      )
      .join(" "),
  );
  return (
    <>
      <div className={s.hover} aria-live="off">
        <time>{stamp(times[index], span, true)} UTC</time>
        {lines.map((l, i) => (
          <span key={l.symbol} data-series={i}>
            <i />
            {l.symbol} <b>{l.values[index] == null ? "—" : signed(l.values[index])}</b>
          </span>
        ))}
      </div>
      <div
        className={s.plot}
        role="slider"
        tabIndex={0}
        aria-label="Performance at candle close"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={[
          stamp(times[index], span, true) + " UTC",
          ...lines.map(
            (l) => l.symbol + " " + (l.values[index] == null ? "unavailable" : signed(l.values[index])),
          ),
        ].join(", ")}
        onKeyDown={(e) => {
          if (
            !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Escape"].includes(e.key)
          )
            return;
          e.preventDefault();
          setCursor(
            e.key === "Escape"
              ? null
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? last
                  : Math.min(
                      last,
                      Math.max(0, index + (e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1)),
                    ),
          );
        }}
        onBlur={() => setCursor(null)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setCursor(null);
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setCursor(
            Math.max(0, Math.min(last, Math.round((last * (e.clientX - box.left)) / box.width))),
          );
        }}
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setCursor(
            Math.max(0, Math.min(last, Math.round((last * (e.clientX - box.left)) / box.width))),
          );
        }}
      >
        {extent.labels.map((n) => (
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
        {cursor !== null && <div className={s.ruler} style={{ left: x(index) / 10 + "%" }} />}
        {lines.map((l, i) =>
          l.values[index] === null ? null : (
            <i
              data-series={i}
              key={i}
              className={s.dot}
              style={{ left: x(index) / 10 + "%", top: y(l.values[index]) / 3 + "%" }}
            />
          ),
        )}
        <div className={s.times}>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <span key={i}>{stamp(times[Math.round((last * i) / 6)], span)}</span>
          ))}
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
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<Results>();
  const key = span + ":" + markets.join("-");
  useEffect(() => {
    const abort = new AbortController();
    const interval = spans[span].minutes;
    const period = interval * 60_000;
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    async function load() {
      if (pending || document.hidden || abort.signal.aborted) return;
      pending = true;
      const start = Date.now();
      const failed: string[] = [];
      const rows = await Promise.all(
        markets.map(async (symbol) => {
          try {
            const res = await fetch(
              "/api/markets?kind=candles&symbol=" +
                encodeURIComponent(symbol) +
                "&interval=" +
                interval +
                (spans[span].count < 120 ? "&limit=120" : ""),
              { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(14000)]) },
            );
            if (!res.ok) throw Error();
            const body = await res.json();
            if (body.symbol !== symbol || body.interval !== interval || !Array.isArray(body.candles))
              throw Error();
            return body.candles as Candle[];
          } catch {
            failed.push(symbol);
            return [];
          }
        }),
      );
      if (abort.signal.aborted) return;
      const data = compareMarkets(Object.fromEntries(markets.map((m, i) => [m, rows[i]])), span, start);
      setResult({ key, data, failures: failed });
      pending = false;
      const partial =
        data.lines.some((l) => l.gaps > 0) ||
        Math.floor(start / period) !== Math.floor(Date.now() / period);
      timer = setTimeout(
        load,
        Math.min(partial ? 60000 : period, period - (Date.now() % period) + 15000),
      );
    }
    const resume = () => {
      if (!document.hidden) {
        clearTimeout(timer);
        void load();
      }
    };
    timer = setTimeout(load, 0);
    document.addEventListener("visibilitychange", resume);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [key, markets, span, reload]);
  const data = result?.key === key ? result.data : null;
  const ready = data?.lines.some((l) => l.values.some((n, i) => i > 0 && n !== null));
  const incomplete = data?.lines.filter((l) => l.gaps).map((l) => l.symbol) ?? [];
  const activeCloses =
    data?.lines.filter((line) => line.change !== null).sort((a, b) => b.change! - a.change!) ?? [];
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
            title="Refresh"
            disabled={!data}
            onClick={() => {
              setResult(undefined);
              setReload((x) => x + 1);
            }}
          >
            <RefreshCw size={16} />
          </button>
          <button className="control" onClick={() => data && chartCSV(data)} disabled={!ready}>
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
        {!ready || !data ? (
          <div className={s.empty} role="status">
            {!data
              ? "Aligning market data…"
              : "No comparable candles for this period. Try a shorter period or refresh."}
          </div>
        ) : (
          <Plot key={key} data={data} span={span} />
        )}
        {incomplete.length > 0 && (
          <p role="status" className={s.warning}>
            {incomplete.join(", ")}{" "}
            {result?.failures.length ? "data unavailable or incomplete." : "missing candles."} Missing
            values and incomplete extremes are excluded.{" "}
            <button
              className="link"
              onClick={() => {
                setResult(undefined);
                setReload((x) => x + 1);
              }}
            >
              Retry
            </button>
          </p>
        )}
        <div className={s.info}>
          Each line starts at 0% at the first close.{" "}
          {spans[span].minutes === 15 ? "15m" : spans[span].minutes / 60 + "h"} closes · UTC · USDT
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
                const l = data?.lines[i];
                return (
                  <tr key={m}>
                    <td>
                      <button className={s.asset} onClick={() => select(m)} title={coinNames[m]}>
                        <Coin symbol={m} size={24} />
                        <b>{m}</b> <small>{venue(m)}</small>
                        <ArrowUpRight size={14} />
                      </button>
                    </td>
                    <td>{t ? price(t.price) : "—"}</td>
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
          range and drawdown. Spot prices older than 90 seconds are omitted.
        </p>
      </section>
    </div>
  );
});
