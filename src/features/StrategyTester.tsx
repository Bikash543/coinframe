"use client";

import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Check,
  CircleAlert,
  ClipboardCopy,
  Download,
  LoaderCircle,
  LockKeyhole,
  Play,
} from "lucide-react";
import { defaultLeverage, maxLeverage } from "./simulationLimits.mjs";
import { archives, localMarkets, remoteMarkets, isLocalMarket } from "./historyCatalog";
import { INTERVALS } from "@/lib/market";
import { price } from "@/lib/format";
import { accountToken } from "./WatchAccount";
import { extractSettings } from "./promptSettings";
import { describeStrategy, parseStrategy } from "./strategyText";
import { strategyWarmup } from "./strategyWarmup";
import {
  adjacentWindow,
  dayTime,
  lastFreeDay,
  rangeFor,
  validateRequest,
  type TestRequest,
} from "./testWindow";
import { runHistoricalTest } from "./runHistoricalTest";
import { firstPosition } from "./backtestEngine";
import { tradesCsv, type Report } from "./backtestReport";
import { Performance, type CompletedRun, downloadFile, TestLibrary } from "./TestResults";
import dynamic from "next/dynamic";
import { LoadingPanel } from "./Loading";
import s from "./tester.module.css";
import t from "./trading.module.css";

const MarketChart = dynamic(() => import("./MarketChart"), { loading: LoadingPanel });

const templates = {
  "EMA + RSI":
    "Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55. Exit when EMA(9) crosses below EMA(21).",
  "Trend reclaim":
    "Go long when close crosses above EMA(9) and EMA(9) > EMA(21) and volume > volumeSMA(20). Exit when close < EMA(9).",
  "Range short":
    "Go short when close < lowest(12) and EMA(9) < EMA(21) and volume > volumeSMA(20). Exit when close > EMA(9).",
  "Volume breakout":
    "Go long when close > highest(20) and volume > volumeSMA(20). Exit when close < EMA(10).",
  "ATR breakdown":
    "Go short when low < lowest(12) and close < open and ATR(14) > ATR(50). Exit when high > EMA(20).",
  "Plain English":
    "If RSI drops below 30, go long. Sell when RSI is overbought or the price falls below EMA(50).",
  "With settings":
    "Market: ETH/USDT, Timeframe: 1h\nBuy when EMA 9 crosses above EMA 21 and RSI >= 50.\nSell when RSI is overbought or EMA 9 crosses below EMA 21.\nStop loss: 1.5%, Take profit: 3%, Risk: 1%, Leverage: 3x",
  "SMA crossover": "Buy when SMA(9) crosses above SMA(21). Exit when SMA(9) crosses below SMA(21).",
  Breakout: "Buy when close > highest(20). Exit when close < lowest(10).",
  Short: "Sell when close crosses below SMA(50) and RSI(14) < 45. Exit when close > SMA(50).",
};
const instructions = `Convert my idea into Coinframe strategy text. Return plain text, with no code or explanation.
Line 1: Go long when <condition>. OR Go short when <condition>.
Line 2 (optional): Exit when <condition>.
Use one direction. Join up to eight comparisons per rule with AND or OR. Use parentheses to group alternatives. Use open, high, low, close, volume, volumeSMA(n), ATR(n), numbers, EMA(n), SMA(n), RSI(n), highest(n) or lowest(n). Compare volume only to volume, volumeSMA or numbers. n is an integer from 2 to 500. Highest and lowest refer to prior candles. Compare using >, <, >=, <=, crosses above, crosses below. Only include settings I specify, on separate lines. Supported formats include Market: BTC/USDT, Timeframe: 1h, Balance: 10000 USDT, Leverage: 2x, Risk: 1%, Stop loss: 2%, Take profit: 4% or R:R 1:2, Fee per side: 0.1%, Slippage: 5 bps. I choose dates separately. Ask me to clarify if rules are ambiguous or unsupported. Never silently replace a rule.
Example: ${templates["EMA + RSI"]}
My idea: `;
const sources = [...localMarkets, ...remoteMarkets];
// Keep the large options list stable when the user edits their strategy.
const marketOptions = (
  <>
    <optgroup label={"Bundled · " + localMarkets.length}>
      {localMarkets.map((coin) => (
        <option key={coin} value={coin}>
          {coin}/USDT
        </option>
      ))}
    </optgroup>
    <optgroup label={"On demand · " + remoteMarkets.length}>
      {remoteMarkets.map((coin) => (
        <option key={coin} value={coin}>
          {coin}/USDT
        </option>
      ))}
    </optgroup>
  </>
);
const money = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
const date = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ");
const label = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const tone = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "");
const defaults = {
  balance: "10000",
  leverage: String(defaultLeverage),
  risk: "1",
  stop: "1",
  reward: "2",
  fee: "0.10",
  slippageBps: "0",
};

// Pasted settings are suggestions until the user explicitly applies them.
function prepare(input: TestRequest) {
  if (input.text.length > 2000) throw Error("Use at most 2,000 characters for your strategy.");
  const { rules, settings } = extractSettings(input.text);
  if (!Object.keys(settings).length) return { request: input };

  const { symbol: market, minutes: interval, target, ...fields } = settings;
  const symbol = sources.find((coin) => coin === (market ?? input.symbol));
  if (!symbol) throw Error("No history for this market. Choose one of the listed USDT pairs.");
  const minutes = interval === undefined ? input.minutes : +interval;
  if (!INTERVALS.has(minutes)) throw Error("Use a timeframe of 5m, 15m, 1h, 4h or 1d.");
  const stop = fields.stop === undefined ? input.stop : +fields.stop;
  if (target !== undefined) {
    if (!(stop > 0 && +target > 0)) throw Error("Use a positive stop and target percentage.");
    fields.reward = String(Number((+target / stop).toPrecision(15)));
  }
  const archive = archives[symbol];
  const resetDates = symbol !== input.symbol && (input.start < archive.start || input.end > archive.end);
  const request = {
    ...input,
    ...(resetDates ? rangeFor(archive, 3) : {}),
    symbol,
    minutes,
    text: rules,
  };
  for (const key of Object.keys(fields) as Array<keyof typeof defaults>) request[key] = +fields[key]!;
  const notes = [
    market && symbol + "/USDT",
    resetDates && request.start + " – " + request.end,
    interval && INTERVALS.get(minutes),
    fields.balance && fields.balance + " USDT balance",
    fields.leverage && fields.leverage + "× leverage",
    fields.risk && fields.risk + "% risk per trade",
    fields.fee && fields.fee + "% fee per side",
    fields.slippageBps && fields.slippageBps + " bps slippage",
    fields.stop && fields.stop + "% stop",
    fields.reward && "1:" + Number(request.reward.toPrecision(8)) + " risk/reward",
    (fields.reward || fields.stop) &&
      Number((request.stop * request.reward).toPrecision(8)) + "% target",
  ].filter(Boolean);
  return { request, changes: { symbol, minutes, fields, text: rules, summary: notes.join(" · ") } };
}

function preview(raw: TestRequest, premium: boolean) {
  try {
    const { request: input, changes } = prepare(raw);
    const strategy = parseStrategy(input.text);
    const rules = describeStrategy(strategy);
    try {
      const settings = validateRequest(input, archives[input.symbol as keyof typeof archives], premium);
      if (strategy.side === "Short" && settings.stop * settings.reward >= 100)
        throw Error("Reduce the reward or stop distance so the short target stays above zero.");
      const { warning } = strategyWarmup(
        strategy,
        input.minutes,
        settings.start,
        settings.end,
        dayTime(archives[input.symbol as keyof typeof archives].start),
      );
      const plan = firstPosition(settings, strategy.side);
      if (plan.immediateStop)
        throw Error(
          "Entry slippage would trigger the stop immediately. Increase the stop distance or lower slippage.",
        );
      return { rules, changes, problem: "", plan, warning };
    } catch (e) {
      return { rules, problem: e instanceof Error ? e.message : "Check the settings." };
    }
  } catch (e) {
    return { rules: "", problem: e instanceof Error ? e.message : "Check the entry and exit." };
  }
}

const tradeOutcome = (net: number) => (net > 0 ? "Wins" : net < 0 ? "Losses" : "Break-even");

const TradeReview = memo(function TradeReview({
  report,
  owner,
  request,
}: {
  report: Report;
  owner: string;
  request: TestRequest;
}) {
  const [page, setPage] = useState(0);
  const { trades, side, candles, total } = report;
  const [filter, setFilter] = useState("All trades");
  const [exit, setExit] = useState("");
  const table = useRef<HTMLDivElement>(null);
  const outcomes = ["All trades", "Wins", "Losses"];
  if (trades.some((trade) => trade.profit === 0)) outcomes.push("Break-even");
  const filtered = filter !== "All trades" || !!exit;
  const visible = trades.filter(
    (row) =>
      (!exit || row.reason === exit) &&
      (filter === "All trades" || filter === tradeOutcome(row.profit)),
  );
  const net = visible.reduce((sum, trade) => sum + trade.profit, 0);
  const changePage = (next: number) => {
    if (table.current) table.current.scrollTop = 0;
    setPage(next);
  };
  const changeFilters = (outcome: string, reason: string) => {
    changePage(0);
    setFilter(outcome);
    setExit(reason);
  };
  const markers = useMemo(
    () => ({
      levels: [],
      fills: trades
        .flatMap((trade) => [
          { time: trade.from, buy: side === "Long", count: 1 },
          { time: trade.exitBar, buy: side === "Short", count: 1 },
        ])
        .sort((a, b) => a.time - b.time),
    }),
    [side, trades],
  );
  const offset = page * 25;
  return (
    <>
      <div className={s.review}>
        <div className={t.row}>
          <h3>Trade review</h3>
          <span>
            Last {candles.length.toLocaleString("en-US")} of {report.count.toLocaleString("en-US")}{" "}
            candles · UTC
          </span>
        </div>
        <MarketChart
          owner={"backtest:" + owner}
          symbol={request.symbol}
          interval={request.minutes}
          candles={candles}
          loading={false}
          retry={() => {}}
          archive={markers}
        />
      </div>
      <section className={t.box}>
        <div className={t.row}>
          <h3>Backtest trades</h3>
          <span>
            {side} ·{" "}
            {total > trades.length ? "Latest " + trades.length + " of " + total : "Most recent first"}
          </span>
        </div>
        {!trades.length ? (
          <p className={t.note}>No orders were filled in this window.</p>
        ) : (
          <>
            <div className={s.toolbar}>
              <div role="group" aria-label="Trade outcome" className={s.examples}>
                {outcomes.map((v) => (
                  <button
                    type="button"
                    key={v}
                    aria-pressed={filter === v}
                    onClick={() => changeFilters(v, exit)}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <select
                aria-label="Filter by exit"
                value={exit}
                onChange={(e) => changeFilters(filter, e.target.value)}
              >
                <option value="">All exits</option>
                {[...new Set(trades.map((row) => row.reason))].map((reason) => (
                  <option key={reason}>{reason}</option>
                ))}
              </select>
              <button
                type="button"
                className={s.copy}
                disabled={!visible.length}
                onClick={() => downloadFile(request, "csv", tradesCsv(visible, side))}
              >
                <Download size={14} /> Export {visible.length}{" "}
                {visible.length === 1 ? "trade" : "trades"}
              </button>
            </div>
            {filtered && (
              <div className={s.filterSummary}>
                <span role="status">
                  {visible.length ? (
                    <>
                      {visible.length} of {trades.length} {trades.length === 1 ? "trade" : "trades"} · Net P&amp;L{" "}
                      <b className={tone(net)}>{signed(net)} USDT</b>
                    </>
                  ) : (
                    "No trades match these filters."
                  )}
                </span>
                <button
                  type="button"
                  className={s.copy}
                  onClick={() => changeFilters("All trades", "")}
                >
                  Clear filters
                </button>
              </div>
            )}
            {visible.length > 0 && (
              <div
                ref={table}
                className={t.scroll}
                role="region"
                aria-label="Backtest trades"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      {[
                        "Entry (UTC)",
                        "Exit (UTC)",
                        "Entry price",
                        "Exit price",
                        "Reason",
                        "Fees",
                        "Net P&L (USDT)",
                      ].map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.slice(offset, offset + 25).map((trade) => (
                      <tr key={trade.from}>
                        <td>{date(trade.from)}</td>
                        <td>{date(trade.to)}</td>
                        <td>{price(trade.entry)}</td>
                        <td>{price(trade.exit)}</td>
                        <td>{trade.reason}</td>
                        <td>{money(trade.fees)}</td>
                        <td className={tone(trade.profit)}>{signed(trade.profit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {visible.length > 25 && (
              <div className={t.row}>
                <button className={t.outline} disabled={!page} onClick={() => changePage(page - 1)}>
                  Newer
                </button>
                <span role="status">
                  {offset + 1}–{Math.min(offset + 25, visible.length)} of {visible.length}
                </span>
                <button
                  className={t.outline}
                  disabled={offset + 25 >= visible.length}
                  onClick={() => changePage(page + 1)}
                >
                  Older
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
});

type Props = { owner: string; premium: boolean; initialSymbol: string; initialMinutes: number };
export default function StrategyTester({ owner, premium, initialSymbol, initialMinutes }: Props) {
  const [symbol, setSymbol] = useState(
    () => sources.find((coin) => coin === initialSymbol) ?? sources[0],
  );
  const [missing, setMissing] = useState(() =>
    Object.hasOwn(archives, initialSymbol) ? "" : initialSymbol,
  );
  const [minutes, setMinutes] = useState(INTERVALS.has(initialMinutes) ? initialMinutes : 60);
  const [dates, setDates] = useState(() => rangeFor(archives[symbol], 3));
  const [values, setValues] = useState(defaults);
  const [text, setText] = useState(templates["EMA + RSI"]);
  const [maxHoldBars, setMaxHoldBars] = useState("0");
  const [result, setResult] = useState<CompletedRun>();
  const [previous, setPrevious] = useState<CompletedRun>();
  const output = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<"idle" | "session" | "testing">("idle");
  const activeRun=useRef<AbortController|null>(null);
  useEffect(()=>()=>{ const current=activeRun.current;activeRun.current=null;current?.abort(); },[]);
  const busy = stage !== "idle";
  const progress = stage === "session" ? "Checking session…" : busy ? "Running backtest…" : "";
  const [copy, setCopy] = useState<"Copy prompt" | "Copied" | "Select text below">("Copy prompt");
  const archive = archives[symbol];
  const local = isLocalMarket(symbol);
  const [startYear, startMonth] = archive.start.split("-").map(Number);
  const [endYear, endMonth] = archive.end.split("-").map(Number);
  const availableMonths = (endYear - startYear) * 12 + endMonth - startMonth + 1;
  const request = useMemo<TestRequest>(
    () => ({
      symbol,
      minutes,
      ...dates,
      text,
      maxHoldBars: maxHoldBars.trim() ? Number(maxHoldBars) : NaN,
      balance: +values.balance,
      leverage: +values.leverage,
      risk: +values.risk,
      stop: +values.stop,
      reward: +values.reward,
      fee: values.fee.trim() ? +values.fee : NaN,
      slippageBps: values.slippageBps.trim() ? +values.slippageBps : NaN,
    }),
    [dates, minutes, symbol, text, values, maxHoldBars],
  );
  const { rules, problem, plan, changes, warning } = useMemo(
    () => preview(request, premium),
    [request, premium],
  );
  const currentTarget = request.stop * request.reward;
  const priorWindow = adjacentWindow(dates, archive, premium, -1);
  const nextWindow = adjacentWindow(dates, archive, premium, 1);
  const maxEnd =
    dates.start && !premium && /^20\d\d-\d\d-\d\d$/.test(dates.start)
      ? [lastFreeDay(dates.start), archive.end].sort()[0]
      : archive.end;
  const overLimit = dates.start >= archive.start && dates.start <= archive.end && dates.end > maxEnd;
  function clear() {
    setError("");
  }
  function restore(saved: TestRequest) {
    const coin = sources.find((c) => c === saved.symbol);
    if (!coin || busy) return;
    setMissing("");
    setSymbol(coin);
    setMinutes(saved.minutes);
    setMaxHoldBars(String(saved.maxHoldBars ?? 0));
    setText(saved.text);
    setDates({ start: saved.start, end: saved.end });
    setValues({
      balance: String(saved.balance),
      leverage: String(saved.leverage),
      risk: String(saved.risk),
      stop: String(saved.stop),
      reward: String(saved.reward),
      fee: String(saved.fee),
      slippageBps: String(saved.slippageBps ?? 0),
    });
    clear();
    editor.current?.scrollIntoView({ block: "start" });
  }
  function market(next: typeof symbol) {
    clear();
    setMissing("");
    setSymbol(next);
    if (dates.start < archives[next].start || dates.end > archives[next].end)
      setDates(rangeFor(archives[next], 3));
  }
  function field(key: keyof typeof defaults, caption: string, unit: string, min: number, max: number) {
    return (
      <label className={s.field}>
        <span>{caption}</span>
        <span className={s.input}>
          {key === "reward" && <i>1 :</i>}
          <input
            type="number"
            inputMode="decimal"
            step={key === "slippageBps" ? "1" : "any"}
            min={min}
            max={max}
            required
            aria-label={caption}
            value={values[key]}
            onChange={(e) => {
              clear();
              setValues({ ...values, [key]: e.target.value });
            }}
          />
          {unit && <i>{unit}</i>}
        </span>
      </label>
    );
  }
  async function run(event: FormEvent) {
    event.preventDefault();
    if (problem || busy || changes || activeRun.current) return;
    clear();
    const job = new AbortController();
    activeRun.current=job;
    const timeout=setTimeout(()=>job.abort("timeout"),45000);
    function waitFor<T>(task:Promise<T>) {
      return Promise.race([task,new Promise<never>((_,reject)=>{
        job.signal.addEventListener("abort",()=>reject(job.signal.reason),{once:true});
      })]);
    }
    setStage("session");
    try {
      const token = await waitFor(accountToken(owner));
      if(job.signal.aborted)return;
      setStage("testing");
      const response = await waitFor(runHistoricalTest(token, request));
      if(job.signal.aborted)return;
      if (response.report) {
        setPrevious(result);
        setResult({ request, report: response.report, id: Date.now() });
        requestAnimationFrame(() => {
          output.current?.focus({ preventScroll: true });
          output.current?.scrollIntoView({ block: "start" });
        });
      } else setError(response.error);
    } catch {
      if(activeRun.current===job)setError(job.signal.reason==="timeout" ? "This test took too long. Retry or choose a shorter period." : job.signal.aborted ? "Stopped waiting. Any result from that run will be discarded." : "Could not complete the test. Check your connection and sign-in, then retry.");
    } finally {
      clearTimeout(timeout);
      if(activeRun.current===job){activeRun.current=null;setStage("idle");}
    }
  }
  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(instructions);
      setCopy("Copied");
    } catch {
      setCopy("Select text below");
    }
  }
  return (
    <div className={t.wrap}>
      <TestLibrary {...{ owner, request, restore, busy }} canSave={!problem && !changes} />
      <form ref={editor} onSubmit={run} className={s.form} aria-label="Strategy backtest">
        <fieldset className={s.settings} disabled={busy} aria-labelledby="test-settings">
          <div className={s.heading}>
            <h2 id="test-settings">Test settings</h2>
            <span>{premium ? "Premium" : "Free · 3 months per test"}</span>
          </div>
          <div className={s.fields}>
            <label className={s.field}>
              Market
              <select value={symbol} onChange={(e) => market(e.target.value as typeof symbol)}>
                {marketOptions}
              </select>
            </label>
            <label className={s.field}>
              Timeframe
              <select
                value={minutes}
                onChange={(e) => {
                  clear();
                  setMinutes(+e.target.value);
                }}
              >
                {Array.from(INTERVALS).map(([n, name]) => (
                  <option key={n} value={n}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {missing && (
            <p className={s.hint} role="status">
              {missing}/USDT has no supported archive. The test market defaults to {symbol}/USDT.
            </p>
          )}
          <div className={s.source}>
            {local ? "Bundled" : "On demand"} · {label(archive.start)} – {label(archive.end)} UTC
          </div>
          <div className={s.fields}>
            <label className={s.field}>
              Start date
              <input
                type="date"
                min={archive.start}
                max={archive.end}
                required
                value={dates.start}
                onChange={(e) => {
                  clear();
                  setDates({ ...dates, start: e.target.value });
                }}
              />
            </label>
            <label className={s.field}>
              End date
              <input
                type="date"
                min={dates.start || archive.start}
                max={maxEnd}
                aria-invalid={overLimit || undefined}
                aria-describedby={overLimit ? "test-end-limit" : undefined}
                required
                value={dates.end}
                onChange={(e) => {
                  clear();
                  setDates({ ...dates, end: e.target.value });
                }}
              />
            </label>
          </div>
          {overLimit && (
            <div className={s.limit}>
              <span id="test-end-limit">
                {maxEnd < archive.end ? "Free tests cover up to 3 months." : "End date outside archive."}
              </span>
              <button
                type="button"
                className={s.copy}
                onClick={() => {
                  clear();
                  setDates({ ...dates, end: maxEnd });
                }}
              >
                Set end to {label(maxEnd)}
              </button>
            </div>
          )}
          <div className={s.presets} role="group" aria-label="Recent archive periods">
            {[1, 3, 6, 12].map((n) => {
              if (n > availableMonths) return null;
              const locked = !premium && n > 3;
              const range = rangeFor(archive, n);
              return (
                <button
                  key={n}
                  type="button"
                  aria-label={
                    n + " month" + (n === 1 ? "" : "s") + (locked ? " · Premium coming soon" : "")
                  }
                  aria-pressed={!locked && dates.start === range.start && dates.end === range.end}
                  disabled={locked}
                  title={locked ? "Premium is coming soon" : "Last " + n + " months in the archive"}
                  onClick={() => {
                    clear();
                    setDates(range);
                  }}
                >
                  {locked && <LockKeyhole size={11} />}
                  {n}M
                </button>
              );
            })}
          </div>
          <div className={s.periods} role="group" aria-label="Move test dates">
            <button
              type="button"
              className={s.copy}
              disabled={!priorWindow}
              title={
                priorWindow ? priorWindow.start + " to " + priorWindow.end : "No earlier matching period"
              }
              onClick={() => {
                if (priorWindow) {
                  clear();
                  setDates(priorWindow);
                }
              }}
            >
              <ChevronLeft size={14} /> Previous period
            </button>
            <button
              type="button"
              className={s.copy}
              disabled={!nextWindow}
              title={
                nextWindow ? nextWindow.start + " to " + nextWindow.end : "No later matching period"
              }
              onClick={() => {
                if (nextWindow) {
                  clear();
                  setDates(nextWindow);
                }
              }}
            >
              Next period <ChevronRight size={14} />
            </button>
          </div>
          <h3 className={s.separator}>Position sizing</h3>
          <div className={s.fields}>
            {field("balance", "Starting balance", "USDT", 0.01, 1e12)}
            {field("risk", "Risk per trade", "%", 0, 100)}
          </div>
          <label className={s.leverage}>
            <span>
              Leverage <b>{values.leverage}×</b>
            </span>
            <input
              type="range"
              min="1"
              max={maxLeverage}
              step="1"
              aria-label="Leverage"
              aria-valuetext={values.leverage + "×"}
              value={values.leverage}
              onChange={(e) => {
                clear();
                setValues({ ...values, leverage: e.target.value });
              }}
            />
            <span>
              <small>1×</small>
              <small>{maxLeverage}×</small>
            </span>
          </label>
          <div className={s.fields}>
            {field("stop", "Stop distance", "%", 0, 100)}
            {field("reward", "Risk / reward", "", 0, 100)}
          </div>
          <div className={s.fields}>
            <div className={s.field}>
              Profit target
              <span className={s.target}>
                {currentTarget > 0 && Number.isFinite(currentTarget)
                  ? Number(currentTarget.toPrecision(8)) + "%"
                  : "—"}
              </span>
            </div>
            <div className={s.field}>
              Test length
              <span className={s.duration}>
                {dates.start && dates.end && dates.end >= dates.start
                  ? (
                      (Date.parse(dates.end) - Date.parse(dates.start) + 86400000) /
                      (60000 * minutes)
                    ).toLocaleString("en-US") + " candles"
                  : "—"}
              </span>
            </div>
          </div>
          <div className={s.fields}>
            <label className={s.field}>
              <span>Timed exit</span>
              <span className={s.input}>
                <input type="number" min={0} max={288} step={1} required aria-label="Maximum candles per trade" value={maxHoldBars}
                  onChange={event=>{clear();setMaxHoldBars(event.target.value)}}/>
                <i>bars</i>
              </span>
            </label>
            <div className={s.field}>Max hold
              <span className={s.duration}>{+maxHoldBars===0?"Off":Number.isInteger(+maxHoldBars)&&+maxHoldBars>0&&+maxHoldBars<=288?
                +maxHoldBars*minutes>=1440?(+maxHoldBars*minutes/1440).toLocaleString("en-US",{maximumFractionDigits:2})+" days":+maxHoldBars*minutes+" min":"—"}</span>
            </div>
          </div>
          <p className={t.note}>0 keeps trades open until a rule, stop or target closes them. On 5m, six bars limit a trade to 30 minutes.</p>
          <h3 className={s.separator}>Trading costs</h3>
          <div className={s.fields}>
            {field("fee", "Fee per side", "%", 0, 5)}
            {field("slippageBps", "Slippage per fill", "bps", 0, 100)}
          </div>
          <p className={t.note}>
            1 bp is 0.01%. Slippage applies to market fills. Risk sets position size before costs.
          </p>
        </fieldset>
        <div className={s.right}>
          <fieldset className={s.editor} disabled={busy} aria-labelledby="strategy-rules">
            <div className={s.heading}>
              <h2 id="strategy-rules">Strategy rules</h2>
              <button className={s.copy} type="button" onClick={copyPrompt}>
                {copy === "Copied" ? <Check size={14} /> : <ClipboardCopy size={14} />}
                {copy}
              </button>
            </div>
            <p className={t.note}>Write one entry and an optional exit, or start with an example. Each run compares the earlier and later periods and tests higher execution costs.</p>
            {copy === "Select text below" && (
              <textarea
                aria-label="AI prompt template"
                readOnly
                value={instructions}
                onFocus={(event) => event.target.select()}
              />
            )}
            <textarea
              aria-label="Strategy rules"
              placeholder="Buy when RSI is below 30. Sell when RSI is above 70."
              rows={Math.min(10, Math.max(4, text.split("\n").length + 1))}
              required
              value={text}
              onChange={(e) => {
                clear();
                setText(e.target.value);
              }}
              spellCheck={false}
            />
            <div className={s.examples} role="group" aria-label="Example strategies">
              {Object.entries(templates).map(([name, example]) => (
                <button
                  type="button"
                  key={name}
                  aria-pressed={text === example}
                  onClick={() => {
                    clear();
                    setText(example);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
            <details className={s.help}>
              <summary>Supported rules</summary>
              <p>
                Start with Buy or Sell, Go long or Go short, or write “If RSI drops below 30, go long.”
                Add an optional Exit rule. An opposite order closes the trade. Use one direction per
                test.
              </p>
              <p>
                Compare open, high, low, close, numbers, EMA, SMA, RSI, ATR, highest or lowest using
                &gt;, &lt;, ≥, ≤, crosses above or crosses below. Periods run from 2 to 500. Highest and
                lowest use prior candles. RSI defaults to 14, oversold means below 30 and overbought
                means above 70.
              </p>
              <p>
                Volume counts base units. Compare volume with a number or volumeSMA(20), which includes
                the current closed candle. ATR(14) measures the average true range in price units using
                Wilder smoothing.
              </p>
              <p>
                Join up to eight comparisons per rule. Separate bullets and AND require all conditions.
                OR allows alternatives. AND is evaluated first. Use parentheses to change the order.
              </p>
              <p>
                Add settings on separate lines or separate them with commas. Try “BTC/USDT, 15m, Balance
                5000 USDT, Leverage 2x, Risk 1%, SL 2%, TP 4%, Fee 0.1%, Slippage 5 bps”. You can replace
                TP with “R:R 1:2”. Choose dates in Test settings.
              </p>
            </details>
            {changes && (
              <div className={s.suggestions}>
                <b>Settings found in your text</b>
                <p>{changes.summary}</p>
                <button
                  type="button"
                  className="control"
                  onClick={() => {
                    market(changes.symbol);
                    setMinutes(changes.minutes);
                    setValues({ ...values, ...changes.fields });
                    setText(changes.text);
                  }}
                >
                  Apply settings
                </button>
                <small>Moves these values into Test settings and keeps the rules in the editor.</small>
              </div>
            )}
            {rules && (
              <div className={s.preview}>
                <span>
                  <Check size={14} /> Rule preview
                </span>
                <p>{rules}</p>
              </div>
            )}
            {warning && (
              <p className={s.hint} role="status">
                {warning}
              </p>
            )}
            {(problem || error) && (
              <div className={s.problem} role="alert">
                <CircleAlert size={16} />
                {problem || error}
              </div>
            )}
            {plan && !changes && (
              <div className={s.sizing} role="group" aria-label="Estimated first position">
                <div>
                  First position<b>{money(plan.amount)} USDT</b>
                </div>
                <div>
                  Net at stop<b className="negative">−{money(plan.loss)} USDT</b>
                </div>
                <div>
                  Net at target<b className={tone(plan.gain)}>{signed(plan.gain)} USDT</b>
                </div>
                <small>
                  {plan.netReward === null ? (
                    <span className="negative">This target does not cover trading fees.</span>
                  ) : (
                    "Net risk / reward 1 : " + money(plan.netReward) + " · Assumes no gaps."
                  )}
                  {plan.capped ? " Size capped by leverage and reserved fees." : ""}
                </small>
              </div>
            )}
            <div className={s.launch}>
              {plan && !changes && (
                <div className={s.runContext} id="test-context">
                  <b>
                    {symbol}/USDT · {INTERVALS.get(minutes)} · {values.leverage}×
                  </b>
                  <span>
                    {label(dates.start)} – {label(dates.end)} UTC
                  </span>
                </div>
              )}
              <button
                className={s.run}
                type="submit"
                disabled={busy || !!problem || !!changes}
                aria-describedby={plan && !changes ? "test-context" : undefined}
                aria-busy={busy}
              >
                {busy ? (
                  <LoaderCircle size={17} className={s.spinner} aria-hidden="true" />
                ) : (
                  <Play size={15} fill="currentColor" aria-hidden="true" />
                )}
                {progress || "Run backtest"}
              </button>
            </div>
          </fieldset>
          {busy && <button type="button" className="link" onClick={()=>activeRun.current?.abort()}>Stop waiting</button>}
          <span role="status" className="sr-only">
            {progress}
          </span>
        </div>
      </form>
      {result && (
        <div
          key={result.id}
          ref={output}
          className={s.results}
          tabIndex={-1}
          role="region"
          aria-label={`Completed strategy test for ${result.request.symbol}/USDT`}
        >
          <Performance
            run={result}
            previous={previous}
            restore={restore}
            busy={busy}
            edited={Object.keys(request).some(
              (key) => request[key as keyof TestRequest] !== result.request[key as keyof TestRequest],
            )}
          />
          <TradeReview
            report={result.report}
            request={result.request}
            owner={owner}
          />
        </div>
      )}
      <details className={s.help}>
        <summary>How this simulation works</summary>
        <p>
          Dates include both days in UTC. Bundled markets use saved Binance spot candles. On-demand
          markets download and check monthly files before testing. Earlier candles can initialize
          indicators. Signals use closed candles and fill at the next open, one position at a time. The
          last position closes at the end of the test.
        </p>
        <p>
          If both targets are touched in a single candle, the stop takes priority. A gap can increase a
          loss up to simulated liquidation. Intrabar exits use the candle’s end time. Drawdown uses
          closing equity. Profit factor divides the sum of net wins by absolute net losses. It needs at
          least one loss. Save test JSON downloads the rules, settings and full-run summary. CSV exports
          the filtered trades available in the table. Market fills include your chosen slippage, so they
          can be outside the recorded candle. Profit targets fill at the limit. Funding and maintenance
          margin are excluded. No real orders are placed.
        </p>
      </details>
    </div>
  );
}
