"use client";

import { memo, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Minus, RefreshCw } from "lucide-react";
import { clock, short } from "@/lib/format";
import { maxBiasAge, periods, type DerivativeOverview, type Period } from "@/lib/derivativeBias";
import { TRACKED } from "@/lib/market";
import { LoadingPulse } from "./Loading";
import s from "./derivativeOverview.module.css";

const percent = (n: number) => n.toFixed(1) + "%";
const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const tone = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "");
const periodName = (n: Period) => (n === 15 ? "15m" : n === 60 ? "1h" : "4h");
const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const value = (n: number) => amount.format(n) + " USDT";

function nextRefresh(sample: DerivativeOverview | undefined, now: number) {
  const close = now - (now % 60_000);
  const untilNext = close + 60_000 - now;
  // Only a complete sample can wait for the next close. The API caches
  // partial and failed samples for at most 15 seconds.
  const complete =
    sample?.windows.length === periods.length &&
    sample.windows.every((w) => w.through === close && w.stats?.count === sample.symbols.length);
  return complete ? untilNext : Math.min(16_000, untilNext);
}

function useOverview() {
  const [sample, setSample] = useState<DerivativeOverview>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (signal.aborted || pending || document.hidden) return;
      pending = true;
      setBusy(true);
      let result: DerivativeOverview | undefined;
      try {
        const res = await fetch("/api/derivatives?view=overall", {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]),
        });
        if (!res.ok) throw Error();
        const data: DerivativeOverview = await res.json();
        if (
          !Array.isArray(data.windows) ||
          !Array.isArray(data.symbols) ||
          !data.windows.some((w) => w.stats)
        )
          throw Error();
        if (!signal.aborted) {
          result = data;
          setSample(data);
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        pending = false;
        if (!signal.aborted) {
          setBusy(false);
          timer = setTimeout(load, nextRefresh(result, Date.now()));
        }
      }
    }
    function resume() {
      clearTimeout(timer);
      if (!document.hidden) void load();
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    timer = setTimeout(load, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [retry]);
  return { sample, busy, failed, refresh: () => refresh((i) => i + 1) };
}

function Indicator({
  title,
  vote,
  share,
  left,
  right,
  reverse = false,
}: {
  title: string;
  vote: number;
  share: number | null;
  left: string;
  right: string;
  reverse?: boolean;
}) {
  const Icon = vote > 0 ? ArrowUpRight : vote < 0 ? ArrowDownRight : Minus;
  return (
    <div className={s.indicator}>
      <div className={s.label}>
        <h3>{title}</h3>
        <span
          role="img"
          className={tone(vote)}
          aria-label={vote > 0 ? "Bullish" : vote < 0 ? "Bearish" : "Neutral"}
          title={vote > 0 ? "Bullish" : vote < 0 ? "Bearish" : "Neutral"}
        >
          <Icon size={16} aria-hidden="true" />
        </span>
      </div>
      <div className={s.bar} aria-hidden="true" data-reverse={reverse}>
        {share !== null && (
          <>
            <i style={{ width: share + "%" }} />
            <i style={{ width: 100 - share + "%" }} />
          </>
        )}
      </div>
      <div className={s.split}>
        <span className={reverse ? "negative" : "positive"}>{left}</span>
        <span className={reverse ? "positive" : "negative"}>{right}</span>
      </div>
    </div>
  );
}

// The clock ticks every second. Format a reading only when its inputs change.
const Readings = memo(function Readings({
  data,
  symbols,
  period,
  onChoose,
  failed,
}: {
  data: NonNullable<DerivativeOverview["windows"][number]["stats"]>;
  symbols: string[];
  period: Period;
  onChoose: (symbol: string) => void;
  failed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const direction = data.bias === "Bullish" ? 1 : data.bias === "Bearish" ? -1 : 0;
  const missing = open
    ? symbols.filter((symbol) => !data.markets.some((row) => row.symbol === symbol))
    : [];
  const Icon = direction > 0 ? ArrowUpRight : direction < 0 ? ArrowDownRight : Minus;
  return (
    <>
      <div className={s.summary}>
        <div className={s.verdict} aria-label="Overall bias">
          <strong className={tone(direction)} aria-live="polite">
            <Icon size={21} aria-hidden="true" />
            {data.bias}
            {direction !== 0 ? " bias" : ""}
          </strong>
          <p>{data.reason}</p>
        </div>
        <div>
          <span>Mark prices · {periodName(period)}</span>
          <b>
            <span className="positive">{data.rising} up</span> <span className={s.separator}>/</span>{" "}
            <span className="negative">{data.falling} down</span>
          </b>
          <small>{data.count - data.rising - data.falling} unchanged</small>
        </div>
        <div>
          <span>Open interest · USDT</span>
          <b title={value(data.oi)}>{short(data.oi)}</b>
          <small>
            {signed(data.oiChange)} over {periodName(period)}
          </small>
        </div>
        <div>
          <span>Liquidations · USDT</span>
          <b title={value(data.longs + data.shorts)}>{short(data.longs + data.shorts)}</b>
          <small>
            {data.shortLiquidated === null
              ? "No liquidations"
              : data.shortLiquidated === 50
                ? "Even split"
                : data.shortLiquidated > 50
                  ? percent(data.shortLiquidated) + " shorts"
                  : percent(100 - data.shortLiquidated) + " longs"}
          </small>
        </div>
      </div>
      <div className={s.indicators}>
        <Indicator
          title="All accounts"
          vote={data.votes.accounts}
          share={data.longShare}
          left={"Long " + percent(data.longShare)}
          right={"Short " + percent(100 - data.longShare)}
        />
        <Indicator
          title="Top trader accounts"
          vote={data.votes.top}
          share={data.topShare}
          left={"Long " + percent(data.topShare)}
          right={"Short " + percent(100 - data.topShare)}
        />
        <Indicator
          title="Taker volume"
          vote={data.votes.takers}
          share={data.buyShare}
          left={"Buy " + percent(data.buyShare)}
          right={"Sell " + percent(100 - data.buyShare)}
        />
        <Indicator
          title="Liquidations · USDT"
          vote={data.votes.liquidations}
          reverse
          share={data.shortLiquidated === null ? null : 100 - data.shortLiquidated}
          left={"Long " + short(data.longs)}
          right={"Short " + short(data.shorts)}
        />
      </div>
      {failed && (
        <p role="status" className={s.notice}>
          Refresh failed. Showing the last available reading. Retrying automatically.
        </p>
      )}
      <details className={s.details} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          Market breakdown <ChevronDown size={14} aria-hidden />
        </summary>
        {open && (
          <>
            <p>
              Sorted by total liquidations in USDT. Select a market to view its contract below.{" "}
              <span className={s.scrollHint}>Scroll sideways for more columns.</span>
            </p>
            {missing.length > 0 && <p>Excluded from this window · {missing.join(", ")}</p>}
            <div className={s.table} role="region" aria-label="Perpetual markets" tabIndex={0}>
              <table>
                <caption className="sr-only">
                  Gate USDT perpetuals over {periodName(period)}. Amounts in USDT.
                </caption>
                <thead>
                  <tr>
                    {[
                      "Market",
                      "Mark Δ",
                      "Long accounts",
                      "Top long",
                      "Taker buy",
                      "Long liq.",
                      "Short liq.",
                      "Open interest",
                      "OI Δ",
                    ].map((name) => (
                      <th key={name} scope="col">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.markets.map((m) => (
                    <tr key={m.symbol}>
                      <th scope="row">
                        <button
                          type="button"
                          className="link"
                          aria-label={"View " + m.symbol + " perpetual"}
                          onClick={() => onChoose(m.symbol)}
                        >
                          {m.symbol}
                        </button>
                      </th>
                      <td className={tone(m.move)}>{signed(m.move)}</td>
                      <td>{percent(m.longShare)}</td>
                      <td>{percent(m.topShare)}</td>
                      <td>{percent(m.buyShare)}</td>
                      <td title={value(m.longs)}>{short(m.longs)}</td>
                      <td title={value(m.shorts)}>{short(m.shorts)}</td>
                      <td title={value(m.oi)}>{short(m.oi)}</td>
                      <td>{signed(100 * (m.oi / m.initialOi - 1))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </details>
    </>
  );
});

export default memo(function DerivativeOverviewPanel({
  now,
  onChoose,
  period,
  setPeriod,
}: {
  now: number;
  onChoose: (symbol: string) => void;
  period: Period;
  setPeriod: (minutes: Period) => void;
}) {
  const { sample, busy, failed, refresh } = useOverview();
  const current = sample?.windows.find((w) => w.minutes === period);
  const through = current?.through ?? 0;
  const fresh = now > 0 && through > 0 && through <= now + 5000 && now - through <= maxBiasAge;
  const data = fresh ? current?.stats : null;
  const total = sample?.symbols.length ?? TRACKED.length;
  return (
    <section className={"panel " + s.panel} aria-label="Overall derivatives">
      <div className={s.head + (busy && (sample || failed) ? " fetch-progress" : "")}>
        <div className={s.title}>
          <h2>Overall derivatives</h2>
          <span>
            Gate · {data && data.count + " of " + total + " "}USDT perpetuals
            {data && " · " + clock(through).slice(0, 5) + " UTC"}
          </span>
        </div>
        <div className={s.controls}>
          <div className="tabs" role="group" aria-label="Overall derivatives window">
            {periods.map((n) => (
              <button type="button" key={n} aria-pressed={period === n} onClick={() => setPeriod(n)}>
                {periodName(n)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-busy={busy}
            title="Refresh overall derivatives"
            aria-label="Refresh overall derivatives"
            disabled={busy}
            onClick={refresh}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {data && sample ? (
        <Readings
          data={data}
          symbols={sample.symbols}
          period={period}
          onChoose={onChoose}
          failed={failed}
        />
      ) : busy && !sample && !failed ? (
        <div className={s.loading}>
          <LoadingPulse label="Checking market coverage" />
        </div>
      ) : (
        <div className={s.empty} role="status">
          {through && !fresh
            ? "The last reading is out of date."
            : failed
              ? "The derivatives overview is unavailable."
              : "No usable reading for " + periodName(period) + "."}{" "}
          Retrying automatically.
        </div>
      )}
      <details className={s.details}>
        <summary>
          How bias works <ChevronDown size={14} aria-hidden />
        </summary>
        <p>
          At least {sample?.minimum ?? Math.ceil(total * 0.75)} of {total} core perpetuals must have
          complete data ending at the same minute, no more than five minutes old. The bias describes this
          sample. It does not predict the next price move.
        </p>
        <p>
          At least 60% of mark prices must move together. Two or more of the four indicators must agree,
          including taker volume or liquidations. More indicators must agree than disagree. Otherwise the
          reading stays Mixed.
        </p>
        <p>
          Each market has equal weight in the account and taker percentages. Accounts are measured at the
          latest shared close. A side needs 55% of accounts or 52% of taker volume for its indicator to
          point that way. Taker volume measures trades initiated by buyers or sellers. The same account
          may hold several coins.
        </p>
        <p>
          Liquidations and open interest are summed in USDT. The time selector also updates the
          liquidation chart below. At least 10,000 USDT in liquidations and a 60% share are required.
          Liquidated shorts count as buying pressure and liquidated longs as selling pressure. Open
          interest can change with prices, so it provides context only.
        </p>
      </details>
    </section>
  );
});
