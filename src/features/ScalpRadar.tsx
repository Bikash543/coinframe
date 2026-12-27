"use client";

import { useState, Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { radarMode, radarRatio, updateScalpQuery } from "./scalpNavigation";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartCandlestick,
  ChevronRight,
  History,
  Radio,
  RefreshCw,
  Search,
  Timer,
} from "lucide-react";
import { price, short } from "@/lib/format";
import { STEP, type RadarRatio, type RadarMode, MIN_TRIALS } from "@/lib/scalp";
import { selectMode, selectRatio, type RadarRow } from "@/lib/scalpRanks";
import type { Ticker } from "@/lib/market";
import { Coin } from "./Prices";
import Link from "./IntentLink";
import { LoadingPanel, LoadingPulse } from "./Loading";
import { useRadar, useTouches } from "./useScalp";
import snapshot from "./radarSnapshot.json";
import {
  Estimate,
  ModelNotes,
  ModePicker,
  modeNames,
  duration,
  meanPct,
  RatioPicker,
  hour,
  pct,
  planLink,
  timeSpan,
} from "./ScalpShared";
import s from "./scalp.module.css";

type Ticket = (row: RadarRow, onReview: () => void) => ReactNode;
function Details({
  row,
  ratio,
  mode,
  onChart,
  ticket,
  onReview,
}: {
  row: RadarRow;
  ratio: RadarRatio;
  mode: RadarMode;
  onChart: (coin: string) => void;
  ticket: Ticket;
  onReview: () => void;
}) {
  const { asset, read, study, exchange, last, reason, outcome, archiveEnd, archiveStart } = row;
  const { symbol } = asset;
  const p = read?.plan;
  const direction = p?.side === "Long" ? s.up : s.down;
  const a = p ? Math.min(p.stop, p.target) : 0,
    b = p ? Math.max(p.stop, p.target) : 0;
  const place = (n: number) => Math.max(0, Math.min(100, ((n - a) * 100) / (b - a))) + "%";
  return (
    <section className={s.detail} aria-label="Setup details">
      <div className={s.coinTitle}>
        <Coin symbol={symbol} size={34} />
        <div>
          <h2>
            {symbol}
            <span> / USDT</span>
          </h2>
          <p>
            #{asset.rank} by market cap · {exchange ?? asset.name}
          </p>
        </div>
        {read && (
          <button
            type="button"
            className="icon-button"
            onClick={() => onChart(symbol)}
            aria-label={"Open " + symbol + " 5 minute chart"}
            title="Open 5 minute chart"
          >
            <ChartCandlestick size={19} />
          </button>
        )}
      </div>
      {p ? (
        <>
          <div className={s.infoLine}>
            <span className={direction}>
              {p.side === "Long" ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}
              {p.side} · {p.pattern}
            </span>
            <span>{p.regime} ATR · 5m</span>
          </div>
          {outcome && <div className={s.caution}>{outcome} already touched. This setup has ended.</div>}
          <div className={s.plan}>
            <div>
              <span>Entry · {hour(p.time)} UTC</span>
              <b>{price(p.entry)}</b>
            </div>
            <div>
              <span>Model leverage</span>
              <b>{p.leverage}×</b>
            </div>
            <div>
              <span>Take profit</span>
              <b className={s.up}>{price(p.target)}</b>
            </div>
            <div>
              <span>Stop loss</span>
              <b className={s.down}>{price(p.stop)}</b>
            </div>
          </div>
          <div className={s.priceRail} aria-label="Latest observed price between stop and target">
            <div style={{ background: p.side === "Short" ? "var(--red)" : "var(--green)" }}>
              <span
                style={{
                  background: p.side === "Short" ? "var(--green)" : "var(--red)",
                  width: place(p.entry),
                }}
              />
              <i style={{ left: place(p.entry) }} />
              {last && <b style={{ left: place(last) }} />}
            </div>
            <div className={s.split}>
              <span>Last {last ? price(last) : "—"}</span>
              <span>Entry window ends {hour(p.time + STEP)} UTC</span>
            </div>
          </div>
          <div className={s.split}>
            <span>Net at {p.leverage}× · stop / target</span>
            <b>
              <span className={s.down}>−{(p.risk * p.leverage).toFixed(2)}%</span> /{" "}
              <span className={s.up}>+{(p.reward * p.leverage).toFixed(2)}%</span>
            </b>
          </div>
          <div className={s.split}>
            <span>Risk / reward after costs</span>
            <b>1:{p.ratio}</b>
          </div>
          {read.activity && (
            <div className={s.activity}>
              <b>{mode === "selective" ? p.selection.reason : modeNames[mode]} · 3 vs 48 candles</b>
              <span>
                Range {read.activity.range.toFixed(2)}× · Volume {read.activity.volume.toFixed(2)}× · ATR{" "}
                {read.atrPct.toFixed(2)}%
              </span>
            </div>
          )}
          {mode === "selective" && (
            <div className={s.split}>
              <span>Avg. 5m turnover</span>
              <b>{short(p.selection.turnover)} USDT</b>
            </div>
          )}
          <Estimate study={study} />
          {study?.estimate === null && row.broader?.estimate != null && (
            <p className={s.info}>
              Before the activity filter, {row.broader.hits} of {row.broader.count} matches reached
              target ({pct(row.broader.estimate)}). The focused sample is too small for a rate.
            </p>
          )}
          {study && archiveStart && archiveEnd && (
            <p className={s.info}>
              {timeSpan(archiveStart, archiveEnd)} · {exchange}
            </p>
          )}
          {!outcome && ticket(row, onReview)}
        </>
      ) : (
        <>
          <div className={s.noPlan}>
            <Timer size={21} />
            <strong>
              {row.screened
                ? "Filtered out"
                : read
                  ? "No trigger"
                  : asset.excluded
                    ? "Outside the scan"
                    : "Waiting for data"}
            </strong>
            <p>{reason}</p>
          </div>
          <div className={s.split}>
            <span>Market cap</span>
            <b>{"$" + short(asset.cap)}</b>
          </div>
          {read && (
            <>
              <div className={s.split}>
                <span>Current trend</span>
                <b>{read.trend}</b>
              </div>
              <div className={s.split}>
                <span>Volume vs 20 bars</span>
                <b>{read.volumeRatio.toFixed(2)}×</b>
              </div>
              <div className={s.split}>
                <span>5m ATR</span>
                <b>{read.atrPct.toFixed(3)}%</b>
              </div>
              <div className={s.split}>
                <span>12-bar low</span>
                <b>{price(read.range[0])}</b>
              </div>
              <div className={s.split}>
                <span>12-bar high</span>
                <b>{price(read.range[1])}</b>
              </div>
            </>
          )}
        </>
      )}
      {archiveEnd && (
        <Link
          className={(p && !outcome ? "control " : "primary ") + s.action}
          href={planLink(symbol, ratio, mode, p)}
        >
          <History size={16} />
          {p && study ? "Replay matching setups" : "Explore " + symbol + " history"}
          <ChevronRight size={15} />
        </Link>
      )}
      <p className={s.fine}>
        {p ? "Paper orders use the current quote. " : ""}Historical results can change. Paper simulation
        only.
      </p>
    </section>
  );
}

const options = ["All", "Setups", "Long", "Short"] as const;

function ReplaySummary({ mode, ratio }: { mode: RadarMode; ratio: RadarRatio }) {
  const frames = snapshot.byRatio[ratio],
    sample = frames[mode],
    raw = frames.all;
  const coverage = (sample.count + sample.unresolved) / (raw.count + raw.unresolved);
  const enough = sample.count >= MIN_TRIALS;
  return (
    <section className={s.replaySummary} aria-label="Historical results for entry filter">
      <div>
        <b>{modeNames[mode]} · 5m replay</b>
        <span>
          {timeSpan(Date.parse(snapshot.start) / 1000, Date.parse(snapshot.through) / 1000 + 86400)}
        </span>
      </div>
      <div>
        <span>TP before SL</span>
        <b>
          {enough ? ((100 * sample.hits) / sample.count).toFixed(2) + "%" : "—"}{" "}
          <small>
            ({sample.hits}/{sample.count})
          </small>
        </b>
      </div>
      <div>
        <span>Avg. net at 1×</span>
        <b className={sample.mean < 0 ? s.down : s.up}>{enough ? meanPct(sample.mean) : "—"}</b>
      </div>
      <div>
        <span>Median to exit</span>
        <b>{duration(sample.medianMinutes)}</b>
      </div>
      <div>
        <span>Setups kept</span>
        <b>
          {mode === "all" ? "100%" : (coverage * 100).toFixed(2) + "%"}{" "}
          <small>{sample.markets} markets</small>
        </b>
      </div>
      <Link href={"/scalp-replay?view=timeframes&rr=" + ratio + "&mode=" + mode}>
        Timeframe accuracy <ChevronRight size={14} />
      </Link>
    </section>
  );
}

type RadarProps = {
  ticket: Ticket;
  tickers: Ticker[];
  now: number;
  onChart: (coin: string) => void;
};

export default function ScalpRadar(props: RadarProps) {
  return (
    <Suspense fallback={<LoadingPanel />}>
      <RadarContent {...props} />
    </Suspense>
  );
}

function RadarContent({ tickers, now, onChart, ticket }: RadarProps) {
  const { rows, rank, online, loading, failures, time, retry } = useRadar(now);
  const params = useSearchParams(),
    ratio = radarRatio(params),
    mode = radarMode(params);
  const raw = useTouches(rows, tickers, time, now).map((row) => selectRatio(row, ratio));
  const live = raw.map((row) => selectMode(row, mode));
  const [chosen, setChosen] = useState("");
  const [filter, setFilter] = useState<(typeof options)[number]>("All");
  const [search, setSearch] = useState("");
  const isOpen = (r: RadarRow) => !!r.read?.plan && !r.outcome && online;
  const active = live.filter(isOpen);
  const isFocused = (r: RadarRow) => isOpen(r) && r.read?.plan?.focused === true;
  const openCount = raw.filter(isOpen).length;
  const changeMode = (mode: RadarMode) => {
    setFilter("All");
    setChosen("");
    updateScalpQuery({ mode });
  };
  const reading = live.filter((r) => r.read);
  const long = active.filter((r) => r.read?.plan?.side === "Long").length;
  const waiting = live.filter((r) => !r.asset.excluded && !r.read).length;
  const visible = live
    .filter(
      (r) =>
        (filter === "All" || (isOpen(r) && (filter === "Setups" || r.read?.plan?.side === filter))) &&
        (r.asset.symbol + " " + r.asset.name).toLowerCase().includes(search.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(isOpen(b)) - Number(isOpen(a)) ||
        Number(isFocused(b)) - Number(isFocused(a)) ||
        a.asset.rank - b.asset.rank,
    );
  const selected = visible.find((r) => r.asset.id === chosen) ?? visible[0];
  const remaining = Math.max(0, STEP - (Math.floor(now / 1000) - time));
  const next = Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0");
  const offline = !online || (!rows.length && !loading);
  return (
    <div className={s.root}>
      <div className={s.strip}>
        <div>
          <span>
            <Radio size={15} /> Top 50 by market cap
          </span>
          <b>{rank ? reading.length + " scanned" : "Checking ranks"}</b>
        </div>
        <div>
          <span>Open setups</span>
          <b>{rank ? active.length : "—"}</b>
        </div>
        <div>
          <span>Long / Short</span>
          <b>
            {rank ? (
              <>
                <span className={s.up}>{long}</span> /{" "}
                <span className={s.down}>{active.length - long}</span>
              </>
            ) : (
              "—"
            )}
          </b>
        </div>
        <div>
          <span>
            <Timer size={15} /> Next 5m close
          </span>
          <b>{now && online ? next : "—"}</b>
        </div>
      </div>
      <div className={s.meta}>
        <span>
          {rank
            ? rank.source +
              " ranks · " +
              hour(rank.asOf / 1000) +
              " UTC · " +
              live.length +
              " of 50 loaded"
            : "Checking market cap and spot pairs"}
          {waiting > 0 ? " · " + waiting + " awaiting data" : ""}
        </span>
        <ModePicker value={mode} change={changeMode} />
        <RatioPicker value={ratio} change={(rr) => updateScalpQuery({ rr: String(rr) })} />
        <button type="button" onClick={retry} disabled={loading || !online}>
          <RefreshCw className={loading ? s.spin : ""} size={14} />
          {loading ? "Updating" : "Refresh"}
        </button>
      </div>
      <ReplaySummary ratio={ratio} mode={mode} />
      {offline ? (
        <div className={s.blank} role="status">
          <strong>{online ? "Top 50 temporarily unavailable" : "Radar paused offline"}</strong>
          <p>Fresh ranks and a confirmed close are required to generate setups.</p>
        </div>
      ) : (
        <>
          {!!failures && (
            <p className={s.caution} role="status">
              Some markets could not refresh. Retrying automatically.
            </p>
          )}
          <div className={s.layout}>
            <div className={s.book}>
              <div className={s.toolbar}>
                <div className={s.tabs}>
                  {options.map((option) => (
                    <button
                      key={option}
                      onClick={() => setFilter(option)}
                      aria-pressed={filter === option}
                    >
                      {option === "All" ? "Markets" : option}
                      {option === "Setups" && rank ? " " + active.length : ""}
                    </button>
                  ))}
                </div>
                <label className={s.search}>
                  <Search size={15} />
                  <input
                    aria-label="Filter top 50 markets"
                    placeholder="Find a coin"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    type="search"
                  />
                </label>
              </div>
              {mode !== "all" && (
                <p className={s.frameNote}>
                  <b>
                    {!rank
                      ? "Scanning markets…"
                      : openCount
                        ? active.length + " passing · " + (openCount - active.length) + " filtered out."
                        : "Waiting for a new trigger."}
                  </b>{" "}
                  {mode === "selective"
                    ? "Checks trend and turnover. Longs need quiet expansion. Shorts need a limited drop."
                    : "Last 3 bars vs 48 · Range ≥2× · Volume ≥1.5× · ATR ≥0.20%."}
                  {openCount > active.length && (
                    <>
                      {" "}
                      <button type="button" className="link" onClick={() => changeMode("all")}>
                        See all setups
                      </button>
                    </>
                  )}
                </p>
              )}
              <div className={s.heading}>
                <span>Rank / Market</span>
                <span>5m setup</span>
                <span>Volume</span>
                <span>TP before SL</span>
                <span />
              </div>
              {visible.map((row) => {
                const { asset, study, read } = row;
                const plan = read?.plan;
                return (
                  <button
                    type="button"
                    className={s.market}
                    key={asset.id}
                    aria-pressed={row === selected}
                    onClick={() => {
                      setChosen(asset.id);
                      if (window.innerWidth < 1050)
                        document.getElementById("setup-detail")?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <span>
                      <small>{asset.rank}</small>
                      <Coin symbol={asset.symbol} size={24} />
                      <span>
                        <b>{asset.symbol}</b>
                        <small>{row.exchange ?? asset.name}</small>
                      </span>
                    </span>
                    <span>
                      {plan ? (
                        <>
                          <b className={row.outcome ? "" : plan.side === "Long" ? s.up : s.down}>
                            {row.outcome
                              ? row.outcome + " hit"
                              : plan.side + " · " + plan.leverage + "×"}
                          </b>
                          <small>
                            {mode === "all" && plan.focused ? "Focused · " : ""}
                            {plan.pattern}
                          </small>
                        </>
                      ) : (
                        <>
                          <b>
                            {asset.excluded
                              ? "Excluded"
                              : row.screened
                                ? "Filtered"
                                : read
                                  ? "Watching"
                                  : "Pending"}
                          </b>
                          <small>{row.reason}</small>
                        </>
                      )}
                    </span>
                    <span>{read ? read.volumeRatio.toFixed(2) + "×" : "—"}</span>
                    <span>
                      {study ? (
                        <>
                          <b>{pct(study.estimate)}</b>
                          <small>{study.count} resolved</small>
                        </>
                      ) : plan ? (
                        "No match"
                      ) : (
                        "—"
                      )}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                );
              })}
              {!visible.length && (
                <div className={s.blank}>
                  {loading ? (
                    <LoadingPulse label="Scanning five-minute candles" />
                  ) : (
                    <>
                      <strong>{search ? "No matching market" : "No open setups in this filter"}</strong>
                      <p>The next scan follows the five-minute close.</p>
                      <button
                        className="link"
                        onClick={() => {
                          setSearch("");
                          setFilter("All");
                        }}
                      >
                        Show all markets
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className={s.sticky} id="setup-detail">
              {selected ? (
                <Details
                  row={selected}
                  ratio={ratio}
                  mode={mode}
                  onChart={onChart}
                  ticket={ticket}
                  onReview={() => setChosen(selected.asset.id)}
                />
              ) : (
                <div className={s.blank}>
                  <Radio size={22} />
                  <strong>Setup details</strong>
                  <p>Pick a market to see what triggered or what is missing.</p>
                </div>
              )}
              <ModelNotes />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
