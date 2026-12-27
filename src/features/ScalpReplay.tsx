"use client";

import dynamic from "next/dynamic";
import Link from "./IntentLink";
import { useSearchParams } from "next/navigation";
import { radarMode, radarRatio, updateScalpQuery as updateReplay } from "./scalpNavigation";
import { memo, useState, Suspense, useMemo, useEffect } from "react";
import { ChevronLeft, ChevronRight, Download, History, Info } from "lucide-react";
import {
  summarizeScalps,
  MIN_TRIALS,
  type Replay,
  type ReplayTrial as Trial,
  type RadarRatio,
  type RadarMode,
} from "@/lib/scalp";
import { RANK_TTL, type Universe } from "@/lib/scalpRanks";
import { price } from "@/lib/format";
import { getScalp } from "./useScalp";
import { Coin } from "./Prices";
import {
  Estimate,
  ModelNotes,
  ModePicker,
  RatioPicker,
  hour,
  stamp,
  pct,
  meanPct,
  timeSpan,
} from "./ScalpShared";
import { LoadingPulse, LoadingPanel } from "./Loading";
import s from "./scalp.module.css";

type Ranking = Universe & { snapshot: string };
type Series = Replay & { snapshot: string };
const RadarTimeframes = dynamic(() => import("./RadarTimeframes"), { loading: LoadingPanel });
const patterns = ["Both setups", "Breakout", "Pullback"];
const sides = ["Both sides", "Long", "Short"];
const speeds = ["All speeds", "Calm", "Normal", "Fast"];
const periods = ["Entire archive", "Earlier 70%", "Latest 30%"];
const outcomes = ["All outcomes", "Target", "Stop", "Unresolved"];
const pageSize = 12;
const choice = (val: string | null, opts: string[]) => (val && opts.includes(val) ? val : opts[0]);

function Select({
  name,
  options,
  value,
  set,
}: {
  name: string;
  options: string[];
  value: string;
  set: (v: string) => void;
}) {
  return (
    <label>
      {name}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {options.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </label>
  );
}

function download(coin: string, series: Trial[], ratio: RadarRatio, mode: RadarMode) {
  const csv = [
    "UTC,Direction,Setup,Entry,Stop,Target,Model leverage,Outcome,Exit,Observed 5m bars,Net 1x percent,ATR group,Focused (1=yes),Selective (1=yes),Reward R",
    ...series.map(([time, ...rest]) => [new Date(time * 1000).toISOString(), ...rest, ratio].join(",")),
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "coinframe-" + coin + "-scalp-" + mode + "-" + ratio + "r.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Outcomes({ trades }: { trades: Trial[] }) {
  const [filter, set] = useState(outcomes[0]);
  const [page, setPage] = useState(0);
  const [expanded, open] = useState<number | null>(null);
  const matches = trades.filter((t) => filter === outcomes[0] || filter === t[7]).reverse();
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const index = Math.min(page, pages - 1);
  return (
    <section className={s.book} aria-label="Historical trades">
      <div className={s.toolbar}>
        <h2>
          <History size={17} /> Individual setups
        </h2>
        <select
          className="control"
          aria-label="Filter historical outcomes"
          value={filter}
          onChange={(e) => {
            set(e.target.value);
            setPage(0);
            open(null);
          }}
        >
          {outcomes.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      <div className={s.tradeHead}>
        <span>Open · UTC</span>
        <span>Setup</span>
        <span>Entry</span>
        <span>Exit</span>
        <span>Outcome</span>
        <span>Net · 1×</span>
        <span />
      </div>
      {matches.slice(index * pageSize, (index + 1) * pageSize).map((t) => {
        const [time, side, pattern, entry, stop, target, lev, outcome, exit, bars, net, speed] = t;
        return (
          <div key={time}>
            <button
              className={s.trade}
              aria-expanded={expanded === time}
              onClick={() => open(expanded === time ? null : time)}
            >
              <span>
                {stamp(time)}
                <small>{hour(time)}</small>
              </span>
              <span>
                <b className={side === "Long" ? s.up : s.down}>{side}</b>
                <small>{pattern}</small>
              </span>
              <span>{price(entry)}</span>
              <span>{exit === null ? "—" : price(exit)}</span>
              <span>{outcome}</span>
              <b className={net === null ? "" : net > 0 ? s.up : net < 0 ? s.down : ""}>
                {meanPct(net)}
              </b>
              <ChevronRight size={14} />
            </button>
            {expanded === time && (
              <div className={s.tradeInfo}>
                <div>
                  <span>Entry</span>
                  <b>{price(entry)}</b>
                </div>
                <div>
                  <span>Target</span>
                  <b>{price(target)}</b>
                </div>
                <div>
                  <span>Stop</span>
                  <b>{price(stop)}</b>
                </div>
                <div>
                  <span>Exit</span>
                  <b>{exit === null ? "—" : price(exit)}</b>
                </div>
                <div>
                  <span>{net === null ? "Last observed" : "Exit"} · UTC</span>
                  <b>
                    {stamp(time + bars * 300)} {hour(time + bars * 300)}
                  </b>
                </div>
                <div>
                  <span>ATR group</span>
                  <b>{speed}</b>
                </div>
                <div>
                  <span>Leverage</span>
                  <b>{lev}×</b>
                </div>
                <div>
                  <span>Net at {lev}×</span>
                  <b>{meanPct(net === null ? null : net * lev)}</b>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {!matches.length && <p className={s.blank}>No setups with this outcome in the selected period.</p>}
      <div className={s.pager}>
        <span>{matches.length} results</span>
        <button aria-label="Previous trials" disabled={!index} onClick={() => setPage(index - 1)}>
          <ChevronLeft size={17} />
        </button>
        <span>
          {index + 1} / {pages}
        </span>
        <button
          aria-label="Next trials"
          disabled={index >= pages - 1}
          onClick={() => setPage(index + 1)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  );
}

function Comparison({ trades: rows }: { trades: Trial[] }) {
  const stats = summarizeScalps(rows);
  const unresolved = stats.unresolved;
  return (
    <div className={s.mix}>
      <div className={s.bars} aria-hidden>
        <i style={{ width: (stats.hits * 100) / rows.length + "%" }} />
        <i style={{ width: (stats.stops * 100) / rows.length + "%" }} />
      </div>
      <div className={s.legend}>
        <span>
          Target <b>{stats.hits}</b>
        </span>
        <span>
          Stop <b>{stats.stops}</b>
        </span>
        <span>
          Unresolved <b>{unresolved}</b>
        </span>
      </div>
    </div>
  );
}

function SplitResults({ rows, split }: { rows: Trial[]; split: number }) {
  const early = rows.filter((t) => t[0] + t[9] * 300 <= split);
  const late = rows.filter((t) => t[0] >= split);
  return (
    <section className={s.hold}>
      <h3>Did the pattern hold up?</h3>
      <p>Trades crossing the split and unresolved setups are omitted.</p>
      <div className={s.splitHead}>
        <span>Period</span>
        <span>Resolved</span>
        <span>Target</span>
        <span>Avg. net</span>
      </div>
      {[early, late].map((group, i) => {
        const result = summarizeScalps(group);
        return (
          <div key={i} className={s.period}>
            <b>{i ? "Latest 30%" : "Earlier 70%"}</b>
            <span>{result.count}</span>
            <span>{pct(result.estimate)}</span>
            <span>{meanPct(result.mean)}</span>
          </div>
        );
      })}
    </section>
  );
}

const Inspect = memo(function Inspect({
  series,
  mode,
  pattern,
  side,
  speed,
  period,
}: {
  series: Series;
  mode: RadarMode;
  pattern: string;
  side: string;
  speed: string;
  period: string;
}) {
  const { symbol, trades, archive } = series;
  const split = archive.start + Math.floor(((archive.end - archive.start) * 7) / 3000) * 300;
  const group = useMemo(
    () =>
      trades.filter(
        (t) =>
          (mode === "all" || (mode === "focused" ? t[12] === 1 : t[13] === 1)) &&
          (side === sides[0] || t[1] === side) &&
          (pattern === patterns[0] || t[2] === pattern) &&
          (speed === speeds[0] || t[11] === speed),
      ),
    [trades, pattern, side, speed, mode],
  );
  const rows =
    period === periods[0]
      ? group
      : group.filter((t) => (period === periods[1] ? t[0] + t[9] * 300 <= split : t[0] >= split));
  const study = summarizeScalps(rows);
  const start = period === periods[2] ? split : archive.start;
  const end = period === periods[1] ? split : archive.end;
  const all = pattern === patterns[0] || side === sides[0] || speed === speeds[0];
  return (
    <>
      <div className={s.meta}>
        <span className={s.inline}>
          <Coin symbol={symbol} size={22} />
          <b>{symbol}/USDT</b> · {archive.source} · {timeSpan(start, end)}
        </span>
        <button disabled={!rows.length} onClick={() => download(symbol, rows, archive.ratio, mode)}>
          <Download size={14} /> Export CSV
        </button>
      </div>
      {rows.length ? (
        <div className={s.replay}>
          <div>
            <div className={s.summary}>
              <div className={s.split}>
                <h2>
                  {rows.length} {mode !== "all" ? mode : all ? "historical" : "matching"} setups
                </h2>
                <span>5 min · 1:{archive.ratio} · TP / SL</span>
              </div>
              <Comparison trades={rows} />
              <div className={s.quality}>
                <Info size={14} />
                {all
                  ? "Combined groups. Use the exact setup, direction and ATR group to match a radar signal."
                  : "Same direction, setup, venue and ATR group. The estimate is historical."}
              </div>
            </div>
            <Outcomes
              trades={rows}
              key={[symbol, archive.ratio, period, speed, pattern, side, mode].join(":")}
            />
          </div>
          <div className={s.sticky}>
            <div className={s.detail}>
              <Estimate study={study} />
              <SplitResults rows={group} split={split} />
              <p className={s.info}>
                At least {MIN_TRIALS} resolved trades are needed for a rate. Unresolved setups have no
                exit or return. Net returns include simulated fees and slippage.
              </p>
            </div>
            <ModelNotes />
          </div>
        </div>
      ) : (
        <div className={s.blank}>
          <strong>No matching setups</strong>
          <p>Try a broader period or a different volatility group. No estimate was made.</p>
          {mode !== "all" && (
            <button className="link" type="button" onClick={() => updateReplay({ mode: "all" })}>
              Compare all setups
            </button>
          )}
        </div>
      )}
    </>
  );
});

function MarketHistory({ now, mode }: { now: number; mode: RadarMode }) {
  const params = useSearchParams();
  const ratio = radarRatio(params);
  const side = choice(params.get("side"), sides);
  const pattern = choice(params.get("pattern"), patterns);
  const speed = choice(params.get("regime"), speeds);
  const period = choice(params.get("period"), periods);
  const coin = params.get("coin")?.toUpperCase() || "BTC";
  const [ranks, setRanks] = useState<Ranking | null>(null);
  const [data, setData] = useState<Series | null>(null);
  const [problem, setProblem] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let timer = 0;
    let controller: AbortController | null = null;
    async function load() {
      window.clearTimeout(timer);
      controller?.abort();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const ranked = await getScalp<Ranking>("view=ranks", signal);
        if (signal.aborted) return;
        setRanks(ranked);
        setProblem("");
        timer = window.setTimeout(
          () => void load(),
          Math.max(10000, Math.min(300000, ranked.asOf + RANK_TTL - Date.now())),
        );
      } catch (e) {
        if (signal.aborted) return;
        setRanks(null);
        setProblem(e instanceof Error ? e.message : "Rankings unavailable.");
        timer = window.setTimeout(() => void load(), 30000);
      }
    }
    void load();
    document.addEventListener("visibilitychange", load);
    window.addEventListener("online", load);
    return () => {
      controller?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("online", load);
    };
  }, [attempt]);
  const fresh = !!ranks && now < ranks.asOf + RANK_TTL;
  const asset = fresh ? ranks.assets.find((a) => a.symbol === coin && !a.excluded) : null;
  const snapshot = asset ? ranks?.snapshot : null;
  const [issue, setIssue] = useState<{
    coin: string;
    ratio: RadarRatio;
    snapshot: string;
    reason: string;
  } | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const controller = new AbortController();
    const { signal } = controller;
    getScalp<Series>("view=history&market=" + coin + "&rr=" + ratio, signal)
      .then((payload) => {
        if (signal.aborted) return;
        if (payload.symbol !== coin || payload.archive.ratio !== ratio || payload.snapshot !== snapshot)
          throw Error("Ranks changed. Refresh the list.");
        setData(payload);
        setIssue(null);
      })
      .catch((e) => {
        if (!signal.aborted)
          setIssue({ coin, ratio, snapshot, reason: e.message || "History unavailable." });
      });
    return () => controller.abort();
  }, [snapshot, coin, attempt, ratio]);
  const issueText =
    problem ||
    (issue?.coin === coin && issue.ratio === ratio && issue.snapshot === snapshot ? issue.reason : "");
  const series =
    data && snapshot === data.snapshot && data.archive.ratio === ratio && coin === data.symbol
      ? data
      : null;
  const reset = () => updateReplay({ side: null, pattern: null, regime: null, period: null });
  return (
    <div className={s.root}>
      <div className={s.filters}>
        <label>
          Top 50 by market cap
          <select
            aria-label="Replay market"
            disabled={!fresh}
            value={asset ? coin : ""}
            onChange={(e) => {
              updateReplay({ coin: e.target.value });
              setIssue(null);
            }}
          >
            {!asset && (
              <option value="" disabled>
                {fresh ? "Select a coin" : "Checking ranks…"}
              </option>
            )}
            {fresh &&
              ranks.assets.map((a) => (
                <option key={a.id} disabled={!!a.excluded} value={a.excluded ? a.id : a.symbol}>
                  #{a.rank} · {a.symbol}
                  {a.excluded ? " · " + a.excluded : ""}
                </option>
              ))}
          </select>
        </label>
        <Select
          name="Setup"
          options={patterns}
          value={pattern}
          set={(pattern) => updateReplay({ pattern })}
        />
        <Select name="Direction" options={sides} value={side} set={(side) => updateReplay({ side })} />
        <Select
          name="Volatility"
          options={speeds}
          value={speed}
          set={(regime) => updateReplay({ regime })}
        />
        <Select
          name="Test period"
          options={periods}
          value={period}
          set={(period) => updateReplay({ period })}
        />
        <button onClick={reset}>Reset</button>
      </div>
      {issueText ? (
        <div className={s.blank} role="status">
          <p>{issueText}</p>
          <button
            className="link"
            onClick={() => {
              setIssue(null);
              setProblem("");
              retry((x) => x + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : fresh && !asset ? (
        <div className={s.blank}>
          <strong>This market cannot be replayed.</strong>
          <p>Choose a supported coin in the current top 50.</p>
        </div>
      ) : series ? (
        <Inspect series={series} {...{ side, pattern, speed, period, mode }} />
      ) : (
        <div className={s.blank}>
          <LoadingPulse label={asset ? "Loading historical outcomes" : "Checking current top 50"} />
        </div>
      )}
    </div>
  );
}

function ReplayContent({ now }: { now: number }) {
  const params = useSearchParams();
  const compare = params.get("view") === "timeframes";
  const mode = radarMode(params);
  const ratio = radarRatio(params);
  const history = new URLSearchParams(params);
  history.delete("view");
  const single = history.size ? "/scalp-replay?" + history.toString() : "/scalp-replay";
  history.set("view", "timeframes");
  return (
    <div className={s.root}>
      <nav aria-label="Replay view" className={s.frameTabs}>
        <Link href={single} aria-current={!compare ? "page" : undefined}>
          5m by market
        </Link>
        <Link href={"/scalp-replay?" + history.toString()} aria-current={compare ? "page" : undefined}>
          Timeframe accuracy
        </Link>
      </nav>
      <div className={s.modeRow}>
        <RatioPicker value={ratio} change={(r) => updateReplay({ rr: String(r) })} />
        <ModePicker value={mode} change={(m) => updateReplay({ mode: m })} />
        <p>
          {mode === "selective"
            ? "Selective checks the 48-bar trend, volatility and turnover before entry. Higher timeframes are exploratory."
            : mode === "focused"
              ? "Focused compares 3 closed bars with 48. Range ≥2×, volume ≥1.5× and ATR ≥0.20%."
              : "Every eligible trigger, with the same entries, stops and reward ratios used in both filters."}
        </p>
      </div>
      {compare ? <RadarTimeframes mode={mode} ratio={ratio} /> : <MarketHistory now={now} mode={mode} />}
    </div>
  );
}

export default function ScalpReplay(props: { now: number }) {
  return (
    <Suspense fallback={<LoadingPanel />}>
      <ReplayContent {...props} />
    </Suspense>
  );
}
