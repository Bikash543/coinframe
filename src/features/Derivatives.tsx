"use client";
import { memo, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ExternalLink, Pause, Play, RefreshCw } from "lucide-react";
import { maxBiasAge, periods, type Period } from "@/lib/derivativeBias";
import { clock, short } from "@/lib/format";
import { usePerpetual } from "@/lib/usePerpetual";
import { perpetualQuote, type LiquidationOrder } from "@/lib/perpetualStream";
import type { DerivativePoint, FundingRecord, DerivativesSnapshot } from "@/lib/derivatives";
import { accountShares, interestChange, liquidationWindow } from "./positioning";
import { levelPrice } from "./heatGrid";
import { LoadingPulse } from "./Loading";
import s from "./derivatives.module.css";

const date = (time: number) => new Date(time).toISOString().slice(5, 16).replace("T", " ");
const percent = (n: number) => (n > 0 ? "+" : "") + (100 * n).toFixed(4) + "%";
const empty: DerivativePoint[] = [];
function timer(ms: number) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

// The dashboard remounts on each symbol change. Keep only recent verified
// contracts in this tab and revalidate immediately, including on a cache hit.
const recent = new Map<string, { savedAt: number; data: DerivativesSnapshot }>();

function currentFunding(quote: DerivativesSnapshot["funding"], now: number) {
  return quote && now > 0 && quote.asOf <= now + 5000 && quote.next > now && now - quote.asOf < 60_000
    ? quote
    : null;
}

function currentPoint(points: DerivativePoint[], now: number) {
  const latest = points.at(-1);
  return latest && now > 0 && latest.time <= now + 5000 && now - latest.time <= maxBiasAge
    ? latest
    : null;
}

function cachedSnapshot(symbol: string, now: number) {
  const entry = recent.get(symbol);
  if (!entry || entry.savedAt > now + 5000 || now - entry.savedAt >= 60_000) return;
  const { data } = entry;
  if (currentPoint(data.points, now) || currentFunding(data.funding, now)) return data;
}

function remember(result: DerivativesSnapshot) {
  const savedAt = Date.now();
  const previous = cachedSnapshot(result.symbol, savedAt);
  recent.delete(result.symbol);
  if (!result.contract) return result;

  // The endpoint can return one resource while another is unavailable.
  // Never carry a quote past settlement or combine different contract names.
  const data = { ...result };
  if (previous?.contract === result.contract) {
    const quote = currentFunding(previous.funding, savedAt);
    if (quote && (!data.funding || quote.asOf>data.funding.asOf)) data.funding = quote;
    if (!data.points.length && currentPoint(previous.points, savedAt)) data.points = previous.points;
    if (!data.fundingHistory.length && quote && data.funding?.next === quote.next)
      data.fundingHistory = previous.fundingHistory;
  }
  recent.set(result.symbol, { savedAt, data });
  if (recent.size > 8) recent.delete(recent.keys().next().value!);
  return data;
}

function useSnapshot(symbol: string, now: number) {
  const [snapshot, setSnapshot] = useState(() => cachedSnapshot(symbol, now));
  const data = snapshot?.symbol === symbol ? snapshot : undefined;
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    async function poll() {
      if (signal.aborted || pending || document.hidden) return;
      pending = true;
      setBusy(true);
      try {
        const res = await fetch("/api/derivatives?symbol=" + encodeURIComponent(symbol), {
          cache: "no-store",
          priority: "high",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15500)]),
        });
        if (!res.ok) throw Error();
        const result: DerivativesSnapshot = await res.json();
        if (
          result.symbol !== symbol ||
          (result.contract !== null && typeof result.contract !== "string") ||
          !Array.isArray(result.points) ||
          !Array.isArray(result.fundingHistory)
        )
          throw Error();
        if (!signal.aborted) {
          setSnapshot(remember(result));
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        pending = false;
        if (!signal.aborted) {
          setBusy(false);
          timer = setTimeout(poll, 16_000);
        }
      }
    }
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", resume);
    queueMicrotask(poll);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [revision, symbol]);
  return { data, busy, failed, retry: () => setRevision((i) => i + 1) };
}

function navigateBars(e: KeyboardEvent<HTMLButtonElement>) {
  const button = e.currentTarget;
  const target = {
    ArrowRight: button.nextElementSibling,
    ArrowLeft: button.previousElementSibling,
    Home: button.parentElement?.firstElementChild,
    End: button.parentElement?.querySelector("button:last-of-type"),
  }[e.key];
  if (target === undefined) return;
  e.preventDefault();
  if (target instanceof HTMLButtonElement) target.focus();
}

const Liquidations = memo(function Liquidations({
  points,
  through,
  minutes,
  setMinutes,
}: {
  minutes: Period;
  setMinutes: (period: Period) => void;
  points: DerivativePoint[];
  through: number;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const stats = useMemo(() => liquidationWindow(points, minutes, through), [points, minutes, through]);
  const selected = stats?.buckets.find((b) => b.time === chosen);
  const focusTime = selected?.time ?? stats?.buckets.at(-1)?.time;
  return (
    <section className={"panel " + s.card} aria-label="Liquidation tracker">
      <div className={s.heading}>
        <h2>Liquidations</h2>
        <div className="tabs" role="group" aria-label="Liquidation window">
          {periods.map((n) => (
            <button
              key={n}
              aria-pressed={n === minutes}
              onClick={() => {
                setMinutes(n);
                setChosen(null);
              }}
            >
              {n === 15 ? "15m" : n === 60 ? "1h" : "4h"}
            </button>
          ))}
        </div>
      </div>
      <div className={s.amounts}>
        <div>
          Longs<b className="negative">{stats?.observed ? short(stats.longs) : "—"}</b>
        </div>
        <div>
          Shorts<b className="positive">{stats?.observed ? short(stats.shorts) : "—"}</b>
        </div>
        <div>
          {stats && stats.observed < minutes ? "Recorded" : "Total"} · USDT
          <b>{stats?.observed ? short(stats.longs + stats.shorts) : "—"}</b>
        </div>
      </div>
      {stats && stats.observed > 0 ? (
        <div>
          <div
            className={s.histogram}
            role="group"
            aria-label="Liquidations by time. Use the left and right arrow keys to explore."
            onPointerLeave={() => setChosen(null)}
            onBlur={() => setChosen(null)}
          >
            {stats.buckets.map((b) => {
              const label =
                clock(b.time) +
                " UTC · " +
                (b.observed
                  ? "Longs " +
                    short(b.longs) +
                    " · Shorts " +
                    short(b.shorts) +
                    " USDT" +
                    (b.observed < stats.span ? " · Partial" : "")
                  : "No data");
              return (
                <button
                  key={b.time}
                  className={s.bucket}
                  data-incomplete={b.observed !== stats.span}
                  aria-label={label}
                  aria-pressed={selected?.time === b.time}
                  onPointerEnter={() => setChosen(b.time)}
                  onFocus={() => setChosen(b.time)}
                  onClick={() => setChosen(b.time)}
                  tabIndex={b.time === focusTime ? 0 : -1}
                  onKeyDown={navigateBars}
                >
                  {b.longs > 0 && (
                    <i style={{ height: Math.max(1, (b.longs / stats.peak) * 48) + "%" }} />
                  )}
                  {b.shorts > 0 && (
                    <b style={{ height: Math.max(1, (b.shorts / stats.peak) * 48) + "%" }} />
                  )}
                </button>
              );
            })}
            {!stats.peak && <span className={s.noVolume}>No liquidations in reported minutes</span>}
          </div>
          <div className={s.axis}>
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i}>
                {clock(stats.start + Math.floor((i * minutes) / 4) * 60_000).slice(0, 5)}
              </span>
            ))}
          </div>
          <p className={s.info}>
            {selected ? (
              <>
                {clock(selected.time)} UTC ·{" "}
                {selected.observed ? (
                  <>
                    <span className="negative">Longs {short(selected.longs)}</span> ·{" "}
                    <span className="positive">Shorts {short(selected.shorts)}</span> USDT
                  </>
                ) : (
                  "Missing data"
                )}{" "}
                {selected.observed !== stats.span && " · Partial"}
              </>
            ) : (
              <>
                {stats.span}m bars · {stats.observed} of {minutes} minutes · Window ends{" "}
                {clock(stats.end)} UTC {stats.observed < minutes && "· Partial totals"}
              </>
            )}
          </p>
        </div>
      ) : (
        <div className={s.empty}>No recent liquidation totals.</div>
      )}
    </section>
  );
});

function PositionSplit({ label, ratio }: { label: string; ratio: number | null | undefined }) {
  const shares = accountShares(ratio);
  return (
    <div className={s.split}>
      <div className={s.heading}>
        <h3>{label}</h3>
        <strong>{ratio == null ? "—" : ratio.toFixed(3)}</strong>
      </div>
      <div className="balance-bar">
        {shares && (
          <>
            <span className="buy-part" style={{ width: shares.long + "%" }} />
            <span className="sell-part" style={{ width: shares.short + "%" }} />
          </>
        )}
      </div>
      <div className={s.heading}>
        <span className="positive">Long {shares ? shares.long.toFixed(1) + "%" : "—"}</span>
        <span className="negative">Short {shares ? shares.short.toFixed(1) + "%" : "—"}</span>
      </div>
    </div>
  );
}

const FundingHistory = memo(function FundingHistory({ history }: { history: FundingRecord[] }) {
  const [time, setTime] = useState<number | null>(null);
  const active = history.find((item) => item.time === time) ?? history.at(-1);
  const peak = Math.max(1e-15, ...history.map((item) => Math.abs(item.rate)));
  return (
    <section className={"panel " + s.card} aria-label="Funding history">
      <div className={s.heading}>
        <h2>Funding history</h2>
        <small>
          {history.length} {history.length === 1 ? "settlement" : "settlements"}
        </small>
      </div>
      {active ? (
        <>
          <div className={s.latest}>
            <strong>{percent(active.rate)}</strong> · {date(active.time)} UTC
          </div>
          <div
            className={s.history}
            role="group"
            aria-label="Settled funding rates. Use the left and right arrow keys to explore."
            onPointerLeave={() => setTime(null)}
            onBlur={() => setTime(null)}
          >
            {history.map(({ time, rate }) => (
              <button
                key={time}
                className={s.bucket}
                onPointerEnter={() => setTime(time)}
                onFocus={() => setTime(time)}
                onClick={() => setTime(time)}
                tabIndex={active.time === time ? 0 : -1}
                onKeyDown={navigateBars}
                aria-pressed={active.time === time}
                aria-label={date(time) + " UTC, " + percent(rate)}
              >
                <span
                  style={{
                    [rate < 0 ? "top" : "bottom"]: "50%",
                    height: Math.max(1, (Math.abs(rate) / peak) * 48) + "%",
                    background: rate < 0 ? "var(--red)" : rate === 0 ? "var(--muted)" : "var(--blue)",
                  }}
                />
              </button>
            ))}
          </div>
          <div className={s.axis}>
            <span>{date(history[0].time)}</span>
            <span>UTC</span>
            <span>{date(history.at(-1)!.time)}</span>
          </div>
        </>
      ) : (
        <div className={s.empty}>No settled rates available.</div>
      )}
    </section>
  );
});

const Tape = memo(function Tape({ events, live }: { events: LiquidationOrder[]; live: boolean }) {
  const [paused, setPaused] = useState<LiquidationOrder[] | null>(null);
  const visible = paused ?? events;
  return (
    <section className={"panel " + s.card} aria-label="Liquidation orders">
      <div className={s.heading}>
        <h2>Liquidation orders</h2>
        <div className={s.row}>
          <span className={s.state} data-live={live && !paused}>
            {paused ? "Paused" : live ? "Listening" : "Offline"}
          </span>
          {visible.length > 0 && (
            <button className="link" onClick={() => setPaused(paused ? null : events)}>
              {paused ? <Play size={13} /> : <Pause size={13} />}
              {paused ? "Resume" : "Pause"}
            </button>
          )}
        </div>
      </div>
      {!visible.length ? (
        <div className={s.empty}>
          {live ? "Waiting for a liquidation on this contract." : "Waiting for the live order stream."}
        </div>
      ) : (
        <div className={s.tape}>
          <table>
            <thead>
              <tr>
                <th scope="col">Time · UTC</th>
                <th scope="col">Price · USDT</th>
                <th scope="col">Contracts</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((e, i) => (
                <tr key={e.time + "-" + i}>
                  <td title={new Date(e.time).toUTCString()}>{clock(e.time)}</td>
                  <td>{levelPrice(e.price)}</td>
                  <td>{Math.abs(e.size).toLocaleString("en-US", { maximumFractionDigits: 10 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={s.info}>
        {visible[0] ? "Latest order " + date(visible[0].time) + " UTC. " : ""}Up to 50 orders this
        session. Minute totals are separate.
      </p>
    </section>
  );
});

export default memo(function Derivatives({
  symbol,
  now,
  period,
  setPeriod,
}: {
  symbol: string;
  now: number;
  period: Period;
  setPeriod: (n: Period) => void;
}) {
  const { data, busy, failed, retry } = useSnapshot(symbol, now);
  const feed = usePerpetual(data?.contract ?? null);
  const live = perpetualQuote(feed, data?.funding ?? null, now);
  const funding = currentFunding(data?.funding ?? null, now);
  const asOf = live?.time ?? funding?.asOf;
  const header = (
    <div className={s.heading}>
      <div className={s.row}>
        <h2 title={data?.contract ?? undefined}>
          {data?.contract
            ? data.contract.replace("_", "/") + " · Gate perpetual"
            : symbol + "/USDT · Perpetuals"}
        </h2>
        {data?.contract && (
          <span className={s.state} data-live={!!live} role="status">
            {live
              ? "Live"
              : funding
                ? "Snapshot"
                : feed.status === "connecting"
                  ? "Connecting"
                  : "Quote unavailable"}
          </span>
        )}
        {asOf && <small>{clock(asOf)} UTC</small>}
      </div>
      <button
        className="control"
        disabled={busy}
        aria-label={`${busy ? "Updating" : "Refresh"} ${symbol} derivatives`}
        aria-busy={busy}
        onClick={retry}
      >
        <RefreshCw size={14} aria-hidden="true" />
        <span>{busy ? "Updating…" : "Refresh"}</span>
      </button>
    </div>
  );

  if (!data?.contract) {
    return (
      <section className={"panel " + s.contract} aria-label="Perpetual contract">
        {header}
        <div className={s.fallback}>
          {busy ? (
            <LoadingPulse label={`Checking ${symbol} perpetual data…`} />
          ) : (
            <p role="status">
              {failed
                ? "Could not load Gate data. Retrying automatically."
                : "No verified Gate perpetual for this market. Try another coin or refresh."}
            </p>
          )}
        </div>
      </section>
    );
  }

  const rate = live?.rate ?? funding?.rate;
  const mark = live?.mark ?? funding?.mark;
  const index = live?.index ?? funding?.index;
  const point = currentPoint(data.points, now);
  const oiDelta = interestChange(data.points, point);
  const through = point?.time ?? 0;
  return (
    <>
      <section className={"panel " + s.contract} aria-label="Perpetual contract">
        {header}
        {(failed || !point) && (
          <p role="status" className={"offline-note " + s.notice}>
            {failed
              ? "Could not refresh Gate data. Retrying automatically."
              : "Waiting for recent Gate contract data. Dashes mark unavailable values."}
          </p>
        )}
        <div className={s.metrics}>
          <div className={s.metric}>
            <span>Funding rate</span>
            <strong>{rate == null ? "—" : percent(rate)}</strong>
            <small>
              {rate == null
                ? "Rate unavailable"
                : rate > 0
                  ? "Longs pay shorts"
                  : rate < 0
                    ? "Shorts pay longs"
                    : "Zero funding rate"}
            </small>
          </div>
          <div className={s.metric}>
            <span>Next funding</span>
            <strong>{funding && now ? timer(funding.next - now) : "—"}</strong>
            <small>
              {funding
                ? clock(funding.next) + " UTC · " + funding.intervalHours + "h"
                : "Schedule unavailable"}
            </small>
          </div>
          <div className={s.metric}>
            <span>Mark price · USDT</span>
            <strong>{mark ? levelPrice(mark) : "—"}</strong>
            <small>Index · {index ? levelPrice(index) : "—"}</small>
          </div>
          <div className={s.metric}>
            <span>Open interest · USDT</span>
            <strong>{point?.oi == null ? "—" : short(point.oi)}</strong>
            <small>
              {oiDelta !== null && (
                <span>
                  {oiDelta > 0 ? "+" : ""}
                  {oiDelta.toFixed(2)}% 1h ·{" "}
                </span>
              )}
              {point?.oi != null ? clock(point.time) + " UTC" : "No recent sample"}
            </small>
          </div>
        </div>
      </section>
      <div className={s.pair}>
        <Liquidations
          minutes={period}
          setMinutes={setPeriod}
          points={point ? data.points : empty}
          through={through}
        />
        <section className={"panel " + s.card} aria-label="Long/short ratio">
          <div className={s.heading}>
            <h2>Long/short ratio</h2>
            <small>{point ? clock(point.time) + " UTC" : "No recent data"}</small>
          </div>
          <PositionSplit label="All accounts" ratio={point?.ratio} />
          <PositionSplit label="Top trader accounts" ratio={point?.topRatio} />
          <p className={s.info}>
            A ratio of 1 means equal numbers of long and short accounts. Position sizes may differ.
          </p>
        </section>
      </div>
      <div className={s.pair}>
        <FundingHistory history={data.fundingHistory} />
        <Tape key={data.contract} events={feed.events} live={feed.subscribed} />
      </div>
      <details className={"panel " + s.note}>
        <summary>Data sources and timing</summary>
        <p>
          All contract readings come from Gate USDT perpetuals. Spot quotes in the selector can differ.
          Funding is the current rate for the displayed cycle and can change before settlement. Each
          history bar shows a settled rate. Open interest change compares two USDT values exactly one
          hour apart. Price changes affect both values.
        </p>
        <p>
          The contract and overall liquidation charts share one duration. Each uses its latest available
          completed UTC minute, so the displayed end times can differ. Red bars above the center show
          longs, green bars below show shorts. Shading marks missing minutes. Reported totals exclude
          gaps. The live order list can miss events during disconnections.
        </p>
        <a
          className="link"
          href="https://www.gate.com/docs/developers/futures/ws/en/"
          target="_blank"
          rel="noreferrer"
        >
          Gate market data <ExternalLink size={13} />
        </a>
      </details>
    </>
  );
});
