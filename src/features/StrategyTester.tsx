"use client";

import { useMemo, useState, type FormEvent } from "react";
import {
  CalendarRange,
  Check,
  CircleAlert,
  ClipboardCopy,
  Database,
  FlaskConical,
  LockKeyhole,
  Play,
  SlidersHorizontal,
  TextCursorInput,
} from "lucide-react";
import { archives, localMarkets, remoteMarkets, isLocalMarket } from "./historyCatalog";
import { INTERVALS } from "@/lib/market";
import { price } from "@/lib/format";
import { accountToken } from "./WatchAccount";
import { extractSettings } from "./promptSettings";
import { describeStrategy, parseStrategy } from "./strategyText";
import { lastFreeDay, rangeFor, validateRequest, type TestRequest } from "./testWindow";
import { runHistoricalTest } from "./runHistoricalTest";
import type { Report } from "./backtestReport";
import MarketChart from "./MarketChart";
import s from "./tester.module.css";
import t from "./trading.module.css";

const templates = {
  "EMA + RSI":
    "Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55. Exit when EMA(9) crosses below EMA(21).",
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
Use one direction. Join up to eight comparisons per rule with AND or OR. Use parentheses to group alternatives. Use close, numbers, EMA(n), SMA(n), RSI(n), highest(n) or lowest(n). n is an integer from 2 to 500. Highest and lowest refer to prior candles. Compare using >, <, >=, <=, crosses above, crosses below. Only include settings I specify, on separate lines. Supported formats include Market: BTC/USDT, Timeframe: 1h, Balance: 10000 USDT, Leverage: 2x, Risk: 1%, Stop loss: 2%, Take profit: 4% or R:R 1:2, Fee per side: 0.1%. I choose dates separately. Ask me to clarify if rules are ambiguous or unsupported. Never silently replace a rule.
Example: ${templates["EMA + RSI"]}
My idea: `;
const sources = [...localMarkets, ...remoteMarkets];
// Keep the large options list stable when the user edits their strategy.
const marketOptions = (
  <>
    <optgroup label={"Bundled · " + localMarkets.length}>
      {localMarkets.map((coin) => (
        <option key={coin} value={coin}>{coin}/USDT</option>
      ))}
    </optgroup>
    <optgroup label={"On demand · " + remoteMarkets.length}>
      {remoteMarkets.map((coin) => (
        <option key={coin} value={coin}>{coin}/USDT</option>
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
const defaults = { balance: "10000", leverage: "2", risk: "1", stop: "2", reward: "2", fee: "0.10" };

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
    fields.stop && fields.stop + "% stop",
    fields.reward && "1:" + Number(request.reward.toPrecision(8)) + " risk/reward",
    (fields.reward || fields.stop) && Number((request.stop * request.reward).toPrecision(8)) + "% target",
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
      const { balance, leverage, stop, reward, fee, risk } = settings;
      const short = strategy.side === "Short";
      if (short && stop * reward >= 100)
        throw Error("Reduce the reward or stop distance so the short target stays above zero.");
      const cap = balance / (1 / leverage + (fee / 100) * (2 + (short ? 1 : -1) / leverage));
      const desired = (balance * risk) / stop;
      const amount = Math.min(desired, cap);
      return {
        rules,
        changes,
        problem: "",
        plan: {
          loss: (amount * stop) / 100,
          gain: (amount * stop * reward) / 100,
          amount,
          capped: cap < desired,
        },
      };
    } catch (e) {
      return { rules, problem: e instanceof Error ? e.message : "Check the settings." };
    }
  } catch (e) {
    return { rules: "", problem: e instanceof Error ? e.message : "Check the entry and exit." };
  }
}

function Overview({ report, start }: { report: Report; start: number }) {
  const { curve, low, high, total, cash, fees, wins, drawdown } = report;
  const delta = cash - start;
  const points = curve
    .map((n, i) =>
      [(i / (curve.length - 1)) * 720, high === low ? 60 : 112 - ((n - low) / (high - low)) * 104].join(
        ",",
      ),
    )
    .join(" ");
  return (
    <div className={s.overview}>
      <div className={s.heading}>
        <div>
          <span>Final balance · USDT</span>
          <h2>{money(cash)}</h2>
        </div>
        <div className={s.return}>
          <b className={tone(delta)}>{signed((100 * delta) / start)}%</b>
          <span>{signed(delta)} USDT net</span>
        </div>
      </div>
      <svg
        viewBox="0 0 720 120"
        className={s.equity}
        role="img"
        aria-label={"Equity from " + money(low) + " to " + money(high) + " USDT"}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity=".19" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[8, 60, 112].map((y) => (
          <line key={y} x1="0" y1={y} x2="720" y2={y} stroke="var(--line)" strokeDasharray="4 4" />
        ))}
        <polygon points={"0,120 " + points + " 720,120"} fill="url(#equityFill)" />
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className={s.figures}>
        <div>
          Trades<b>{total.toLocaleString("en-US")}</b>
        </div>
        <div>
          Win rate<b>{total ? money((100 * wins) / total) + "%" : "—"}</b>
        </div>
        <div>
          Drawdown<b>{money(drawdown * 100)}%</b>
        </div>
        <div>
          Fees · USDT<b>{money(fees)}</b>
        </div>
      </div>
      {!total && (
        <p className={t.note}>
          No trades. Check the entry conditions and whether the archive has enough candles for the
          indicator periods.
        </p>
      )}
    </div>
  );
}

function TradeReview({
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
          owner={owner}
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
            <div className={t.scroll}>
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
                  {trades.slice(offset, offset + 25).map((trade) => (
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
            {trades.length > 25 && (
              <div className={t.row}>
                <button className={t.outline} disabled={!page} onClick={() => setPage(page - 1)}>
                  Newer
                </button>
                <span>
                  {offset + 1}–{Math.min(offset + 25, trades.length)} of {trades.length}
                </span>
                <button
                  className={t.outline}
                  disabled={offset + 25 >= trades.length}
                  onClick={() => setPage(page + 1)}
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
}

type Props = { owner: string; premium: boolean; initialSymbol: string };
export default function StrategyTester({ owner, premium, initialSymbol }: Props) {
  const [symbol, setSymbol] = useState(
    () => sources.find((coin) => coin === initialSymbol) ?? sources[0],
  );
  const [missing, setMissing] = useState(() => Object.hasOwn(archives, initialSymbol) ? "" : initialSymbol);
  const [minutes, setMinutes] = useState(60);
  const [dates, setDates] = useState(() => rangeFor(archives[symbol], 3));
  const [values, setValues] = useState(defaults);
  const [text, setText] = useState(templates["EMA + RSI"]);
  const [result, setResult] = useState<Report>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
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
      balance: +values.balance,
      leverage: +values.leverage,
      risk: +values.risk,
      stop: +values.stop,
      reward: +values.reward,
      fee: values.fee.trim() ? +values.fee : NaN,
    }),
    [dates, minutes, symbol, text, values],
  );
  const { rules, problem, plan, changes } = useMemo(() => preview(request, premium), [request, premium]);
  const currentTarget = request.stop * request.reward;
  const maxEnd =
    dates.start && !premium && /^20\d\d-\d\d-\d\d$/.test(dates.start)
      ? [lastFreeDay(dates.start), archive.end].sort()[0]
      : archive.end;
  function clear() {
    setResult(undefined);
    setError("");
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
            step="any"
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
    if (problem || busy || changes) return;
    clear();
    setBusy(true);
    try {
      const token = await accountToken(owner);
      const response = await runHistoricalTest(token, request);
      if (response.report) setResult(response.report);
      else setError(response.error);
    } catch {
      setError("Could not complete the test. Check your connection and sign-in, then retry.");
    } finally {
      setBusy(false);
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
      <form onSubmit={run} className={s.form} aria-label="Strategy backtest">
        <fieldset className={s.settings} disabled={busy}>
          <div className={s.heading}>
            <h2>
              <SlidersHorizontal size={16} /> Test settings
            </h2>
            <span className={s.plan}>{premium ? "Premium" : "Free · 3 months"}</span>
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
            <Database size={13} />
            <span>
              {local ? "Bundled" : "On demand"} · {label(archive.start)} – {label(archive.end)}
            </span>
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
                required
                value={dates.end}
                onChange={(e) => {
                  clear();
                  setDates({ ...dates, end: e.target.value });
                }}
              />
            </label>
          </div>
          <div className={s.presets}>
            {[1, 3, 6, 12].map((n) => {
              if (n > availableMonths) return null;
              const locked = !premium && n > 3;
              const range = rangeFor(archive, n);
              return (
                <button
                  key={n}
                  type="button"
                  aria-label={n + " month" + (n === 1 ? "" : "s") + (locked ? " · Premium coming soon" : "")}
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
          <p className={s.hint}>
            <CalendarRange size={14} />
            {premium
              ? "Use any available dates, inclusive in UTC."
              : "Up to 3 months per test. Premium is coming soon."}
          </p>
          <div className={s.separator} />
          <div className={s.fields}>
            {field("balance", "Starting balance", "USDT", 0.01, 1e12)}
            {field("fee", "Fee per side", "%", 0, 5)}
          </div>
          <label className={s.leverage}>
            <span>
              Leverage <b>{values.leverage}×</b>
            </span>
            <input
              type="range"
              min="1"
              max="20"
              step="1"
              aria-label="Leverage"
              value={values.leverage}
              onChange={(e) => {
                clear();
                setValues({ ...values, leverage: e.target.value });
              }}
            />
            <span>
              <small>1×</small>
              <small>20×</small>
            </span>
          </label>
          <div className={s.fields}>
            {field("risk", "Risk per trade", "%", 0, 100)}
            {field("stop", "Stop distance", "%", 0, 100)}
            {field("reward", "Risk / reward", "", 0, 100)}
            <div className={s.field}>
              Profit target
              <span className={s.target}>
                {currentTarget > 0 && Number.isFinite(currentTarget)
                  ? Number(currentTarget.toPrecision(8)) + "%"
                  : "—"}
              </span>
            </div>
          </div>
          <p className={t.note}>
            Risk uses your current balance. Entry and exit fees apply to each trade’s value.
          </p>
        </fieldset>
        <div className={s.right}>
          <fieldset className={s.editor} disabled={busy}>
            <div className={s.heading}>
              <h2>
                <TextCursorInput size={17} />
                Strategy rules
              </h2>
              <button className={s.copy} type="button" onClick={copyPrompt}>
                {copy === "Copied" ? <Check size={14} /> : <ClipboardCopy size={14} />}
                {copy}
              </button>
            </div>
            <p className={t.note}>
              Type in plain English or paste rules from an AI assistant. You can include trade settings.
            </p>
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
            <div className={s.examples}>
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
                Add an optional Exit rule. An opposite order closes the trade. Use one direction per test.
              </p>
              <p>
                Compare price, numbers, EMA, SMA, RSI, highest or lowest using &gt;, &lt;, ≥, ≤, crosses
                above or crosses below. Periods run from 2 to 500. Highest and lowest use prior candles.
                RSI defaults to 14, oversold means below 30 and overbought means above 70.
              </p>
              <p>
                Join up to eight comparisons per rule. Separate bullets and AND require all conditions. OR
                allows alternatives. AND is evaluated first. Use parentheses to change the order.
              </p>
              <p>
                Add settings on separate lines or separate them with commas. Try “BTC/USDT, 15m, Balance
                5000 USDT, Leverage 2x, Risk 1%, SL 2%, TP 4%, Fee 0.1%”. You can replace TP with “R:R
                1:2”. Choose dates in Test settings.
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
                  <Check size={14} /> Rules to test
                </span>
                <p>{rules}</p>
              </div>
            )}
            {(problem || error) && (
              <div className={s.problem} role="alert">
                <CircleAlert size={16} />
                {problem || error}
              </div>
            )}
            {plan && !changes && (
              <div className={s.sizing}>
                <div>
                  First position<b>{money(plan.amount)} USDT</b>
                </div>
                <div>
                  At stop<b className="negative">−{money(plan.loss)} USDT</b>
                </div>
                <div>
                  At target<b className="positive">+{money(plan.gain)} USDT</b>
                </div>
                <small>
                  Before fees and gaps.{plan.capped ? " Size capped by leverage and reserved fees." : ""}
                </small>
              </div>
            )}
            <button className={s.run} type="submit" disabled={busy || !!problem || !!changes}>
              <Play size={15} fill="currentColor" />
              {busy ? "Running backtest…" : "Run backtest"}
            </button>
          </fieldset>
          <section className={s.performance} aria-live="polite">
            {!result ? (
              <div className={s.placeholder}>
                <FlaskConical size={22} />
                <div>
                  <b>
                    {busy
                      ? local ? "Testing historical candles…" : "Verifying downloaded candles…"
                      : "Performance"}
                  </b>
                  <p>See net return, drawdown, win rate and fees here.</p>
                </div>
              </div>
            ) : (
              <Overview report={result} start={request.balance} />
            )}
          </section>
        </div>
      </form>
      {result && <TradeReview report={result} request={request} owner={owner} />}
      <details className={s.help}>
        <summary>How this simulation works</summary>
        <p>
          Dates include both days in UTC. Bundled markets use saved Binance spot candles. On-demand
          markets download and check monthly files before testing. Earlier
          candles can initialize indicators. Signals use closed candles and fill at the next open, one
          position at a time. The last position closes at the end of the test.
        </p>
        <p>
          If both targets are touched in a single candle, the stop takes priority. A gap can increase a
          loss up to simulated liquidation. Intrabar exits use the candle’s end time. Drawdown uses
          closing equity. Funding, maintenance margin and slippage are excluded. No real orders are
          placed.
        </p>
      </details>
    </div>
  );
}
