"use client";
import { useState } from "react";
import { ChevronDown, Download, Info } from "lucide-react";
import { MIN_TRIALS, type RadarRatio, type RadarMode } from "@/lib/scalp";
import report from "./radarTimeframes.json";
import { duration, modeNames } from "./ScalpShared";
import s from "./scalp.module.css";

type RecordSet = (typeof report.records)[number];
type FrameKey = "table" | "three" | "window" | "windowThree";
const fmt = new Intl.NumberFormat("en-US");
const percent = (n: number | null, d = 2) => (n === null ? "—" : n.toFixed(d) + "%");
const date = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));
const options = ["3 months", "1 year", "December check"];
const ranked = date(new Date(report.rankedAt).toISOString());

function exportSet(
  data: RecordSet,
  mode: RadarMode,
  key: FrameKey,
  ratio: RadarRatio,
  windowed: boolean,
) {
  const csv = [
    "Sample,Reward R,Exit rule,From UTC,Through UTC,Timeframe,Markets with setups,Resolved,Unresolved,Target,Stop,Timeout,Profitable,Target first %,Profitable %,Avg net % at 1x,95% low,95% high,Distinct entry times,Busiest entry UTC,Simultaneous entries,Simultaneous hits,Excluding busiest entry date setups,Excluding date target %,Excluding date avg net %,Median exit minutes",
    ...data[key]
      .map((t) => (mode === "all" ? t : t[mode]))
      .map((t) =>
        [
          modeNames[mode],
          ratio,
          windowed ? "6 bars" : "TP or SL",
          data.start,
          data.through,
          t.label,
          t.markets,
          t.count,
          t.unresolved,
          t.hits,
          t.stops,
          t.timeout,
          t.positive,
          t.hitPct,
          t.winPct,
          t.mean,
          ...(t.interval ?? [null, null]),
          t.distinctTimes,
          t.cluster ? new Date(t.cluster.time * 1000).toISOString() : null,
          t.cluster?.count,
          t.cluster?.hits,
          t.cluster?.withoutDay.count,
          t.cluster?.withoutDay.hitPct,
          t.cluster?.withoutDay.mean,
          t.medianMinutes,
        ].join(","),
      ),
  ].join("\r\n");
  const href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = href;
  link.download =
    "coinframe-radar-" +
    data.id +
    "-" +
    ratio +
    "r-" +
    (windowed ? "6bars" : "levels") +
    ("-" + mode) +
    ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
type Frame = RecordSet["table"][number]["focused"];
function rate(row: Frame, hits: number) {
  if (!row.count) return "—";
  return row.count < MIN_TRIALS ? hits + "/" + row.count : percent((100 * hits) / row.count);
}
function ChangeRange({ row }: { row: RecordSet["table"][number] }) {
  const p = row.selective;
  if (!("delta" in p) || !p.delta || p.count < MIN_TRIALS || p.hitPct === null || row.hitPct === null)
    return null;
  const {
    hit: [low, high],
  } = p.delta;
  if (low === null || high === null) return null;
  const signed = (x: number) => (x > 0 ? "+" : "") + x.toFixed(2);
  return (
    <p>
      <b>{signed(p.hitPct - row.hitPct)} percentage points</b> vs all setups. The 95% range by entry day
      is {signed(low)} to {signed(high)} points.
      {low <= 0 && high >= 0 && " The difference could be due to chance."}
    </p>
  );
}
function Baseline({ row, mode }: { row: RecordSet["table"][number]; mode: RadarMode }) {
  const compare = mode === "focused" ? "focused" : "selective";
  const chosen = row[compare];
  return (
    <div className={s.compareFocus} aria-label="Entry filter comparison">
      <strong>{row.label} · Entry filters</strong>
      <div>
        <span>Sample</span>
        <span>Resolved</span>
        <span>Target hit</span>
        <span>Avg. net</span>
      </div>
      {[row, row.focused, row.selective].map((item, i) => (
        <div key={i}>
          <span>{["All", "Focused", "Selective"][i]}</span>
          <b>{fmt.format(item.count)}</b>
          <b>{rate(item, item.hits)}</b>
          <b className={item.mean === null ? "" : item.mean < 0 ? s.down : s.up}>
            {item.count >= MIN_TRIALS ? percent(item.mean, 3) : "—"}
          </b>
        </div>
      ))}
      {mode === "selective" && <ChangeRange row={row} />}
      {row.count > 0 && (
        <p>
          {modeNames[compare]} kept{" "}
          {percent((100 * (chosen.count + chosen.unresolved)) / (row.count + row.unresolved))} of setups.{" "}
          {chosen.count < MIN_TRIALS
            ? "Too few resolved setups to compare rates."
            : "A higher target hit rate can still produce a lower return after costs."}
        </p>
      )}
    </div>
  );
}
export default function RadarTimeframes({ mode, ratio }: { mode: RadarMode; ratio: RadarRatio }) {
  const [windowed, setWindowed] = useState(false);
  const key: FrameKey = windowed
    ? ratio === 3
      ? "windowThree"
      : "window"
    : ratio === 3
      ? "three"
      : "table";
  const [period, setPeriod] = useState(0);
  const [chosen, setChosen] = useState(5);
  const record = report.records[period];
  const fullRow = record[key].find((item) => item.minutes === chosen)!;
  const row = mode === "all" ? fullRow : fullRow[mode];
  const table = record[key].map((r) => (mode === "all" ? r : r[mode]));
  const measured = table.filter((t) => t.count >= MIN_TRIALS);
  const losses = measured.filter((t) => t.mean !== null && t.mean < 0).length;
  return (
    <>
      <div className={s.frameIntro}>
        <div>
          <h2>Radar accuracy by timeframe</h2>
          <p>
            {date(record.start)} – {date(record.through)} UTC · {record.symbols.length} eligible markets
          </p>
        </div>
        <div className={s.tabs} role="group" aria-label="Backtest period">
          {options.map((name, i) => (
            <button key={name} aria-pressed={period === i} onClick={() => setPeriod(i)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className={s.frameLayout}>
        <section className={s.book} aria-label="Timeframe results">
          <div className={s.toolbar}>
            <div className={s.tabs} role="group" aria-label="Replay exit">
              <button aria-pressed={!windowed} onClick={() => setWindowed(false)}>
                TP or SL
              </button>
              <button aria-pressed={windowed} onClick={() => setWindowed(true)}>
                6 bars
              </button>
            </div>
            <button className={s.inline} onClick={() => exportSet(record, mode, key, ratio, windowed)}>
              <Download size={14} />
              Export CSV
            </button>
          </div>
          <div className={s.frameTitle}>
            <span>Bars</span>
            <span>Resolved</span>
            <span>Target hit</span>
            <span>{windowed ? "Profitable" : "Unresolved"}</span>
            <span>Avg. net</span>
          </div>
          {table.map((r) => (
            <button
              type="button"
              key={r.minutes}
              className={s.frameRow}
              aria-pressed={r.minutes === chosen}
              onClick={() => setChosen(r.minutes)}
            >
              <b>{r.label}</b>
              <span>
                {fmt.format(r.count)}
                {r.count > 0 && r.count < MIN_TRIALS ? "*" : ""}
              </span>
              <span>
                {r.count >= MIN_TRIALS && <i aria-hidden style={{ width: (r.hitPct ?? 0) + "%" }} />}
                {rate(r, r.hits)}
              </span>
              <span>{windowed ? rate(r, r.positive) : fmt.format(r.unresolved)}</span>
              <b className={r.mean === null ? "" : r.mean < 0 ? s.down : s.up}>
                {r.count >= MIN_TRIALS
                  ? (r.mean !== null && r.mean > 0 ? "+" : "") + percent(r.mean, 3)
                  : "—"}
              </b>
            </button>
          ))}
          <p className={s.frameNote}>
            {windowed
              ? "Six-bar replay only. Timeouts count as misses."
              : "TP or SL has no timer. Gaps and the end of the archive leave some setups unresolved. Rates use resolved setups."}{" "}
            * Below {MIN_TRIALS} resolved trades we show counts only. Averages include costs at 1×.
          </p>
        </section>
        <section className={s.detail} aria-live="polite">
          <h2>{row.label} results</h2>
          {row.count ? (
            <>
              <div className={s.proof}>
                <div className={s.label}>Reached target before stop</div>
                <div className={s.rate}>
                  <strong>{rate(row, row.hits)}</strong>
                  <span>
                    {fmt.format(row.hits)} of {fmt.format(row.count)} resolved
                    <br />
                    {row.interval && row.count >= MIN_TRIALS
                      ? "95% interval " + percent(row.interval[0], 1) + "–" + percent(row.interval[1], 1)
                      : "Small sample"}
                  </span>
                </div>
                <div className={s.bars} aria-hidden="true">
                  <i style={{ width: (100 * row.hits) / row.count + "%" }} />
                  <i style={{ width: (100 * row.stops) / row.count + "%" }} />
                </div>
                <div className={s.legend}>
                  <span>
                    Target <b>{fmt.format(row.hits)}</b>
                  </span>
                  <span>
                    Stop <b>{fmt.format(row.stops)}</b>
                  </span>
                  <span>
                    {windowed ? "Timeout" : "Unresolved"}{" "}
                    <b>{fmt.format(windowed ? row.timeout : row.unresolved)}</b>
                  </span>
                </div>
              </div>
              <div className={s.split}>
                <span>Profitable after costs</span>
                <b>{rate(row, row.positive)}</b>
              </div>
              <div className={s.split}>
                <span>Mean return at 1×</span>
                <b className={(row.mean ?? 0) < 0 ? s.down : s.up}>
                  {row.count >= MIN_TRIALS ? percent(row.mean, 3) : "—"}
                </b>
              </div>
              <div className={s.split}>
                <span>Modeled risk / reward</span>
                <b>1:{ratio}</b>
              </div>
              <div className={s.split}>
                <span>Median time to exit</span>
                <b>{duration(row.medianMinutes)}</b>
              </div>
              <div className={s.split}>
                <span>Replay exit</span>
                <b>
                  {!windowed
                    ? "TP or SL"
                    : row.minutes < 10
                      ? row.minutes * 6 + " min"
                      : row.minutes / 10 + " hours"}
                </b>
              </div>
              <div className={s.split}>
                <span>Markets with signals</span>
                <b>
                  {row.markets} of {record.symbols.length}
                </b>
              </div>
              <div className={s.split}>
                <span>Most signals</span>
                <b>
                  {row.largest} · {fmt.format(row.largestCount)}
                </b>
              </div>
              <div className={s.split}>
                <span>Distinct entry times</span>
                <b>{fmt.format(row.distinctTimes)}</b>
              </div>
              {row.cluster && row.cluster.count >= 2 && row.cluster.count * 10 >= row.count && (
                <p className={s.caution}>
                  {row.cluster.count} setups opened together on {date(row.cluster.day)} at{" "}
                  {new Date(row.cluster.time * 1000).toISOString().slice(11, 16)} UTC. {row.cluster.hits}{" "}
                  reached target.
                  {row.cluster.withoutDay.count > 0 && (
                    <>
                      {" "}
                      Excluding that UTC day leaves {row.cluster.withoutDay.count} setups with{" "}
                      {row.cluster.withoutDay.hits} target hits
                      {row.cluster.withoutDay.count >= MIN_TRIALS
                        ? " and " + percent(row.cluster.withoutDay.mean, 3) + " average net"
                        : ""}
                      .
                    </>
                  )}
                </p>
              )}
              {(row.count < MIN_TRIALS || row.markets < 5 || row.largestCount * 3 >= row.count) && (
                <p className={s.caution}>
                  {row.largestCount * 3 >= row.count
                    ? row.largest +
                      " accounts for " +
                      percent((100 * row.largestCount) / row.count, 1) +
                      " of resolved trades. Results may vary by market."
                    : "Limited coverage. Few trades or markets account for this result."}
                </p>
              )}
            </>
          ) : (
            <p className={s.caution}>
              {row.unresolved ? row.unresolved + " unresolved." : "No qualifying setups."} No estimate
              available.
            </p>
          )}
          <Baseline row={fullRow} mode={mode} />
          <p className={s.info}>
            {windowed
              ? "A timeout can still close in profit. The profitable rate counts all positive trades after fees and slippage."
              : "A trade stays open until TP or SL. Unresolved entries are excluded from the hit rate and average return."}
          </p>
        </section>
      </div>
      <div className={s.frameWarning}>
        <Info size={16} />
        <span>
          {mode === "selective" &&
            period === 1 &&
            "The one-year sample includes months used to develop this filter. "}
          {measured.length > 0 && losses === measured.length
            ? "All intervals with 30 or more trades lost money on average after costs. "
            : ""}
          Each row counts individual setups. Trades can overlap. Historical results cannot predict the
          next trade.
        </span>
      </div>
      <details className={s.notes}>
        <summary>
          <Info size={15} />
          Method and market coverage
          <ChevronDown size={15} />
        </summary>
        <div>
          <p>
            The same Radar rules ran on UTC candles from five minutes to one day. The backtest enters at
            the next open, targeting {ratio} times the modeled loss after costs. Both replays require six
            complete bars after entry so they use identical setups. TP or SL then follows the trade until
            either price is reached, a candle is missing or the archive ends. The 6 bars option is a
            comparison only. Paper positions have no timer. Five-minute candles determine which price was
            reached first. If both prices are hit in the same candle, the stop wins unless the open
            already passed a level.
          </p>
          <p>
            The 6 bars comparison counts timeouts as misses. Net return includes 0.05% fees and 0.01%
            slippage per side at 1×. Funding and borrowing are excluded. Shorts are simulations. The
            replay assumes fills at quoted levels even when a candle has zero recorded volume. An
            interval describes sampling uncertainty using the Wilson method. Signals may be correlated.
          </p>
          <p>
            Selective uses the 48-bar direction and average turnover. Longs look for quiet markets with
            recent range and volume expansion. Shorts check for higher volatility and limited downside
            extension. The rules were developed on 5-minute candles from December 2024 to August 2026 and
            fixed before testing the filtered results for September–November. The year includes
            development data. Higher timeframes use the same bar counts and turnover per bar and are
            exploratory.
          </p>
          <p>
            The 5m TP or SL comparison resamples whole UTC entry days 5,000 times, including days without
            setups. It compares Selective with All on the same sampled days. The range reflects variation
            between days and cannot account for a different future market.
          </p>
          <p>
            The Focused filter was explored on 5m data from December 2025 to May 2026 and compared on
            June–August 2026. The one-year result includes those months. Other intervals use the same
            thresholds without additional tuning.
          </p>
          <p>
            Markets come from the {report.source} top 50 on {ranked}, filtered for verified pairs and
            available history. Using one snapshot can bias results toward surviving assets. The
            twelve-month and December checks use the same {report.records[1].symbols.length} markets. The
            three-month test overlaps the year. HYPE starts in October where included. Gaps in OKB and
            VVV remove the affected windows. The volatility filter leaves few daily trades.
          </p>
          <p>
            <b>Included markets</b> · {record.symbols.join(", ")}
          </p>
        </div>
      </details>
    </>
  );
}
