"use client";

import { useState } from "react";
import { Bookmark, Download, RotateCcw, Trash2, X } from "lucide-react";
import { INTERVALS } from "@/lib/market";
import { archives } from "./historyCatalog";
import { validateRequest, type TestRequest } from "./testWindow";
import { testSnapshot, type Report } from "./backtestReport";
import s from "./tester.module.css";
import t from "./trading.module.css";

export type CompletedRun = { request: TestRequest; report: Report; id: number };
type EditorActions = { restore: (input: TestRequest) => void; busy: boolean };
type Saved = { name: string; request: TestRequest };
const money = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
const tone = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "");
const pct = (n: number, base: number) => 100 * (n / base - 1);
const title = (r: TestRequest) =>
  r.symbol + "/USDT · " + INTERVALS.get(r.minutes) + " · " + r.start + " – " + r.end;
export function downloadFile(r: TestRequest, type: "csv" | "json", content: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], { type: type === "json" ? "application/json" : "text/csv;charset=utf-8" }),
  );
  a.download = ["coinframe", r.symbol, INTERVALS.get(r.minutes), r.start, r.end].join("-") + "." + type;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function readSaved(key: string): Saved[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => {
        try {
          if (
            typeof item?.name !== "string" ||
            !item.name ||
            item.name.length > 48 ||
            !Object.hasOwn(archives, item.request.symbol)
          )
            return false;
          // Restoration only populates the editor. Every run still checks the current plan.
          validateRequest(item.request, archives[item.request.symbol as keyof typeof archives], true);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, 24);
  } catch {
    return [];
  }
}
export function TestLibrary({
  owner,
  request,
  busy,
  restore,
  canSave,
}: EditorActions & {
  owner: string;
  request: TestRequest;
  canSave: boolean;
}) {
  const key = "coinframe.strategies.v1." + owner;
  const [list, setList] = useState(() => readSaved(key));
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [pick, setPick] = useState("");
  const [deleting, confirm] = useState(false);
  const current = list.find((item) => item.name === pick);
  function update(next: Saved[], message: string) {
    try {
      const latest = readSaved(key);
      if (JSON.stringify(list) !== JSON.stringify(latest)) {
        setList(latest);
        setPick("");
        confirm(false);
        setMessage("Saved strategies changed in another tab. Check the updated list and retry.");
        return false;
      }
      localStorage.setItem(key, JSON.stringify(next));
      setList(next);
      setMessage(message);
      setSaving(false);
      confirm(false);
      return true;
    } catch {
      setMessage("Browser storage unavailable. Allow site data to save strategies.");
      return false;
    }
  }
  return (
    <section className={s.library} aria-label="Strategy library">
      <div className={s.toolbar}>
        <Bookmark size={16} />
        <b>My strategies</b>
        {list.length > 0 ? (
          <select
            value={pick}
            aria-label="Saved strategies"
            disabled={busy || saving}
            onChange={(e) => {
              setPick(e.target.value);
              confirm(false);
              setMessage("");
            }}
          >
            <option value="">Choose a saved setup</option>
            {list.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        ) : (
          <span>Save rules and settings in this browser.</span>
        )}
        {current && !saving && (
          <>
            <button
              type="button"
              className={s.copy}
              disabled={busy || deleting}
              onClick={() => {
                restore(current.request);
                setMessage("Loaded " + current.name + ".");
              }}
            >
              Load
            </button>
            {deleting ? (
              <>
                <button
                  type="button"
                  className={s.remove}
                  onClick={() => {
                    if (
                      update(
                        list.filter((item) => item !== current),
                        "Saved strategy removed.",
                      )
                    )
                      setPick("");
                  }}
                >
                  Confirm removal
                </button>
                <button className={s.copy} type="button" onClick={() => confirm(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label="Remove strategy"
                title="Remove strategy"
                className={s.remove}
                onClick={() => {
                  setMessage("");
                  confirm(true);
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
          </>
        )}
        {!saving && (
          <button
            type="button"
            disabled={busy || !canSave || deleting}
            className={s.save}
            onClick={() => {
              setMessage("");
              setName("");
              setSaving(true);
            }}
          >
            Save strategy
          </button>
        )}
      </div>
      {saving && (
        <form
          className={s.toolbar}
          onSubmit={(e) => {
            e.preventDefault();
            const value = name.trim();
            if (!value || !canSave || busy) return;
            if (list.some((item) => item.name.toLowerCase() === value.toLowerCase())) {
              setMessage("Choose a different name to keep both versions.");
              return;
            }
            if (list.length >= 24) {
              setMessage("Remove an older strategy to save a new one. This browser holds 24.");
              return;
            }
            if (update([{ name: value, request }, ...list], "Saved in this browser.")) setPick(value);
          }}
        >
          <input
            placeholder="Name this setup"
            aria-label="Strategy name"
            value={name}
            maxLength={48}
            required
            onChange={(e) => setName(e.target.value)}
          />
          <button className={s.save} disabled={!name.trim() || busy || !canSave} type="submit">
            Save to browser
          </button>
          <button
            type="button"
            className={s.copy}
            aria-label="Cancel save"
            onClick={() => {
              setSaving(false);
              setMessage("");
            }}
          >
            <X size={16} />
          </button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function Equity({ run }: { run: CompletedRun }) {
  const { report, request: r } = run;
  const [draw, setDraw] = useState(false);
  const [cursor, setCursor] = useState<number>();
  const index = cursor ?? report.indices.length - 1;
  const series = draw ? report.underwater : report.curve;
  const other = draw ? [] : report.hold;
  const hi = draw ? 0 : Math.max(report.high, ...other);
  const lo = draw ? Math.min(...series) : Math.min(report.low, ...other);
  const X = (i: number) => (report.indices[i] / report.count) * 1000;
  const Y = (n: number) => (hi === lo ? 82 : 6 + (152 * (hi - n)) / (hi - lo));
  const path = (rows: number[]) => rows.map((n, i) => X(i) + "," + Y(n)).join(" ");
  const label = (n: number) => money(n) + (draw ? "%" : "");
  const when = new Date(Date.parse(r.start) + report.indices[index] * r.minutes * 60000)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  return (
    <div className={s.chart}>
      <div className={s.heading}>
        <div role="group" aria-label="Performance chart" className={s.examples}>
          <button type="button" aria-pressed={!draw} onClick={() => setDraw(false)}>
            Equity
          </button>
          <button type="button" aria-pressed={draw} onClick={() => setDraw(true)}>
            Drawdown
          </button>
        </div>
        <span>{index === series.length - 1 ? r.end + " close" : when} UTC</span>
      </div>
      <div className={s.legend}>
        <span>
          <i />
          {draw ? "Drawdown" : "Strategy"} <b>{label(series[index])}</b>
        </span>
        {!!other.length && (
          <span>
            <i />
            {r.symbol} hold <b>{label(other[index])}</b>
          </span>
        )}
      </div>
      <div className={s.plot}>
        <div className={s.axis}>
          <span>{label(hi)}</span>
          {hi !== lo && (
            <>
              <span>{label((hi + lo) / 2)}</span>
              <span>{label(lo)}</span>
            </>
          )}
        </div>
        <div
          className={s.plotArea}
          role="slider"
          tabIndex={0}
          aria-label="Inspect chart by time"
          aria-valuemin={0}
          aria-valuemax={series.length - 1}
          aria-valuenow={index}
          aria-valuetext={
            when +
            " UTC, " +
            label(series[index]) +
            (other.length ? ", hold " + label(other[index]) : "")
          }
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const target = ((e.clientX - rect.left) / rect.width) * 1000;
            let best = 0;
            for (let i = 1; i < series.length; i++)
              if (Math.abs(X(i) - target) < Math.abs(X(best) - target)) best = i;
            setCursor(best);
          }}
          onPointerLeave={() => setCursor(undefined)}
          onKeyDown={(e) => {
            const n =
              e.key === "ArrowRight" || e.key === "ArrowUp"
                ? index + 1
                : e.key === "ArrowLeft" || e.key === "ArrowDown"
                  ? index - 1
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? series.length - 1
                      : null;
            if (n !== null) {
              e.preventDefault();
              setCursor(Math.max(0, Math.min(n, series.length - 1)));
            }
          }}
        >
          <svg viewBox="0 0 1000 164" preserveAspectRatio="none" aria-hidden="true">
            {[6, 82, 158].map((y) => (
              <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="var(--line)" strokeDasharray="4 4" />
            ))}
            <polygon
              fill={draw ? "var(--red)" : "var(--blue)"}
              fillOpacity=".08"
              points={"0," + (draw ? 6 : 158) + " " + path(series) + " 1000," + (draw ? 6 : 158)}
            />
            {!!other.length && (
              <polyline
                points={path(other)}
                stroke="var(--muted)"
                strokeWidth="1.4"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <polyline
              points={path(series)}
              stroke={draw ? "var(--red)" : "var(--blue)"}
              strokeWidth="2"
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
            <line
              x1={X(index)}
              x2={X(index)}
              y1="0"
              y2="164"
              stroke="var(--muted)"
              strokeDasharray="3 3"
            />
          </svg>
          <i
            style={{
              left: X(index) / 10 + "%",
              top: (Y(series[index]) / 164) * 100 + "%",
              background: draw ? "var(--red)" : "var(--blue)",
            }}
          />
        </div>
      </div>
      <div className={s.time}>
        <span>{r.start}</span>
        <span>{r.end}</span>
      </div>
      <p className={t.note}>
        {draw
          ? "Decline from the highest closing equity reached so far."
          : "Hold invests the starting balance at the first open and exits at the last close, with 1× exposure and the same fees and slippage."}
      </p>
    </div>
  );
}

function Breakdown({ report, exits }: { report: Report; exits: boolean }) {
  const rows = exits ? report.exits : report.months;
  const max = Math.max(0, ...rows.map((r) => Math.abs(r.net)));
  return (
    <div className={s.breakdown}>
      <div
        className={t.scroll}
        tabIndex={0}
        role="region"
        aria-label={exits ? "Exit reasons" : "Monthly results"}
      >
        <table>
          <thead>
            <tr>
              <th>{exits ? "Exit reason" : "UTC month"}</th>
              <th>Trades</th>
              <th>Win rate</th>
              <th>Fees</th>
              <th>Net USDT</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const name = "month" in row ? row.month : row.reason;
              return (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{row.trades}</td>
                  <td>{row.trades ? money((100 * row.wins) / row.trades) + "%" : "—"}</td>
                  <td>{money(row.fees)}</td>
                  <td className={tone(row.net)}>
                    <div className={s.bar}>
                      <i style={{ width: (max ? Math.abs(row.net) / max : 0) * 100 + "%" }} />
                      {signed(row.net)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className={t.note}>No exits in this period.</p>}
      <p className={t.note}>
        {exits
          ? "Includes every closed trade, grouped by what triggered its exit."
          : "Each trade’s full net result and fees count in the UTC month of the exit candle. Open gains and losses are excluded."}
      </p>
    </div>
  );
}

function Comparison({
  run,
  previous,
  restore,
  busy,
}: { run: CompletedRun; previous: CompletedRun } & EditorActions) {
  const a = run.request,
    b = previous.request;
  const same =
    a.symbol === b.symbol && a.minutes === b.minutes && a.start === b.start && a.end === b.end;
  return (
    <div className={s.breakdown}>
      <div className={t.scroll} tabIndex={0} role="region" aria-label="Run comparison">
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>Market</th>
              <th>Return</th>
              <th>Drawdown</th>
              <th>Trades</th>
              <th>Win rate</th>
              <th>Net USDT</th>
            </tr>
          </thead>
          <tbody>
            {[run, previous].map(({ request: r, report: p }, i) => (
              <tr key={i}>
                <td>{i ? "Previous" : "Current"}</td>
                <td>
                  {r.symbol} · {INTERVALS.get(r.minutes)}
                </td>
                <td className={tone(p.cash - r.balance)}>{signed(pct(p.cash, r.balance))}%</td>
                <td>{money(100 * p.drawdown)}%</td>
                <td>{p.total}</td>
                <td>{p.total ? money((100 * p.wins) / p.total) + "%" : "—"}</td>
                <td>{signed(p.cash - r.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!same && (
        <p className={t.note}>
          The market, timeframe or dates differ. Changes in returns may reflect market conditions.
        </p>
      )}
      {[run, previous].map(({ request: r }, i) => (
        <div key={i} className={s.setup}>
          <b>
            {i ? "Previous" : "Current"} · {title(r)}
          </b>
          <p>{r.text}</p>
          <span>
            {money(r.balance)} USDT · {r.leverage}× · {r.risk}% risk · {r.stop}% stop · 1:{r.reward} ·{" "}
            {r.fee}% fee · {r.slippageBps ?? 0} bps slippage · {r.maxHoldBars ? r.maxHoldBars + " bars max" : "No time limit"}
          </span>
        </div>
      ))}
      <button type="button" className={s.copy} disabled={busy} onClick={() => restore(b)}>
        <RotateCcw size={14} />
        Load previous settings
      </button>
    </div>
  );
}

function Validation({run}:{run:CompletedRun}) {
  const {request:r,report:p}=run;
  const checks=p.checks;
  if(!checks) return <p className={t.note}>Rerun this test to include validation.</p>;
  const {earlier,later,stress,split}=checks;
  const date=split?new Date(split*1000).toISOString().slice(0,16).replace("T"," "):null;
  const scenarios=[
    {label:"Full period",value:{trades:p.total,wins:p.wins,net:p.cash-r.balance,returnPct:pct(p.cash,r.balance),drawdownPct:100*p.drawdown,costs:p.fees+p.slippageCost}},
    {label:earlier?.bars ? `Earlier · ${earlier.bars} bars` : "Earlier",value:earlier},
    {label:later?.bars ? `Later · ${later.bars} bars` : "Later",value:later},
    {label:"Higher costs",value:stress},
  ];
  return <div className={s.validation}>
    <div className={s.insights}>
      <section><h3>Later period</h3>
        <strong className={later?.trades?tone(later.returnPct):""}>{later?.trades?signed(later.returnPct)+"%":"No comparison"}</strong>
        <p>{!split?"Choose at least four candles for a split test.":!later?.trades?"No trades closed in the later period.":later.trades<30?"Only "+later.trades+" later trades. Treat the result as a small sample.":earlier&&earlier.net>0&&later.net<=0?"The earlier profit disappeared in the most recent period.":"Each period starts with the original balance and no open positions."}</p>
      </section>
      <section><h3>Higher trading costs</h3>
        <strong className={stress?.trades?tone(stress.returnPct):""}>{stress?.trades?signed(stress.returnPct)+"%":"No comparison"}</strong>
        <p>{checks.skipped??(!stress?.trades?"No fills under higher costs.":stress.net<=0&&p.cash>r.balance?"Higher costs erased the original profit.":signed(stress.returnPct-pct(p.cash,r.balance))+" percentage points compared with the full period.")}</p>
      </section>
    </div>
    <div className={t.scroll} role="region" tabIndex={0} aria-label="Validation results">
      <table><thead><tr><th>Run</th><th>Trades</th><th>Win rate</th><th>Net USDT</th><th>Return</th><th>Max drawdown</th><th>Costs · USDT</th></tr></thead>
      <tbody>{scenarios.map(({label,value:v})=>v&&<tr key={label}><td>{label}</td><td>{v.trades}</td><td>{v.trades?money(100*v.wins/v.trades)+"%":"—"}</td>
        <td className={tone(v.net)}>{signed(v.net)}</td><td className={tone(v.net)}>{signed(v.returnPct)}%</td>
        <td>{money(v.drawdownPct)}%</td><td>{money(v.costs)}</td></tr>)}</tbody></table>
    </div>
    {date&&<p className={t.note}>The split is {date} UTC. Earlier trades close at the boundary. Later signals can use prior candles for indicators. The two independent returns do not add up to the full run.</p>}
    <p className={t.note}>{stress && <>The higher-cost test applied {checks.stressFee}% fees per side and {checks.stressSlippage} bps of slippage on market fills. </>} Costs include slippage already reflected in the fill price. These are historical simulations.</p>
  </div>;
}

export function Performance({
  run,
  previous,
  restore,
  busy,
  edited,
}: { run: CompletedRun; previous?: CompletedRun; edited: boolean } & EditorActions) {
  const { report: p, request: r } = run;
  const [tab, setTab] = useState("Performance");
  const delta = p.cash - r.balance;
  const ret = pct(p.cash, r.balance);
  const benchmark = p.hold.at(-1);
  const hold = benchmark === undefined ? null : pct(benchmark, r.balance);
  const metric = (value: number | null) => (value === null ? "—" : signed(value));
  return (
    <section className={t.box} aria-label="Backtest results">
      <div className={s.heading}>
        <h2>Backtest results</h2>
        <button
          type="button"
          className={s.copy}
          onClick={() => downloadFile(r, "json", JSON.stringify(testSnapshot(r, p), null, 2))}
        >
          <Download size={14} /> Save test JSON
        </button>
      </div>
      <div className={s.heading}>
        <span>
          {title(r)} · {p.side}{r.maxHoldBars?" · "+r.maxHoldBars+" bars max":""}
        </span>
        {edited && (
          <button type="button" className={s.copy} disabled={busy} onClick={() => restore(r)}>
            <RotateCcw size={14} />
            Restore tested settings
          </button>
        )}
      </div>
      {edited && (
        <p className={s.hint}>Settings have changed. This report is from the last completed run.</p>
      )}
      <div className={s.headline}>
        <div>
          Final balance · USDT<strong>{money(p.cash)}</strong>
        </div>
        <div>
          Net return<strong className={tone(delta)}>{signed(ret)}%</strong>
        </div>
        <div>
          Buy &amp; hold<strong>{hold === null ? "—" : signed(hold) + "%"}</strong>
        </div>
        <div>
          Vs. hold
          <strong className={hold === null ? "" : tone(ret - hold)}>
            {hold === null ? "—" : signed(ret - hold) + " pp"}
          </strong>
        </div>
      </div>
      {!p.total && (
        <p className={t.note}>No trades filled. Try different entry conditions or another date range.</p>
      )}
      <div className={s.tabs} role="group" aria-label="Report views">
        {["Performance", "Validation", "Monthly", "Exit reasons", "Compare runs"].map((v) => (
          <button
            key={v}
            disabled={v === "Compare runs" && !previous}
            title={
              v === "Compare runs" && !previous ? "Run another test to compare both results" : undefined
            }
            aria-pressed={tab === v}
            onClick={() => setTab(v)}
          >
            {v}
          </button>
        ))}
      </div>
      {tab === "Performance" ? (
        <div className={s.analysis}>
          <Equity run={run} />
          <div className={s.figures}>
            <div>
              Net P&amp;L · USDT<b className={tone(delta)}>{signed(delta)}</b>
            </div>
            <div>
              Max drawdown<b>{money(p.drawdown * 100)}%</b>
            </div>
            <div>
              Trades<b>{p.total.toLocaleString("en-US")}</b>
            </div>
            <div>
              Win rate<b>{p.total ? money((p.wins * 100) / p.total) + "%" : "—"}</b>
            </div>
            <div>
              Profit factor<b>{p.profitFactor === null ? "—" : money(p.profitFactor)}</b>
            </div>
            <div>
              Net per trade<b>{metric(p.avgNet)}</b>
            </div>
            <div>
              Avg. win<b>{metric(p.avgWin)}</b>
            </div>
            <div>
              Avg. loss<b>{metric(p.avgLoss)}</b>
            </div>
            <div>
              Best trade<b>{metric(p.best)}</b>
            </div>
            <div>
              Worst trade<b>{metric(p.worst)}</b>
            </div>
            <div>
              Fees · USDT<b>{money(p.fees)}</b>
            </div>
            <div>
              Slippage · USDT<b>{money(p.slippageCost)}</b>
            </div>
            <div>
              Longest losing streak<b>{p.maxLossStreak}</b>
            </div>
            <div>
              Starting USDT<b>{money(r.balance)}</b>
            </div>
          </div>
        </div>
      ) : tab === "Validation" ? (
        <Validation run={run}/>
      ) : tab === "Compare runs" && previous ? (
        <Comparison {...{ run, previous, restore, busy }} />
      ) : (
        <Breakdown report={p} exits={tab === "Exit reasons"} />
      )}
      <span className={t.note}>
        Net results include fees and modeled slippage. The gap to buy and hold is in percentage points
        (pp). {previous ? "" : "Run a second test to compare both setups."}
      </span>
    </section>
  );
}
