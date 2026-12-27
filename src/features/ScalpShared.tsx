import { ChevronDown, ShieldCheck } from "lucide-react";
import type { ScalpPlan, Study, RadarMode } from "@/lib/scalp";
import { MIN_TRIALS, RATIOS, type RadarRatio } from "@/lib/scalp";
import s from "./scalp.module.css";

const month = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export function duration(minutes: number | null) {
  if (minutes === null) return "—";
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return h ? h + "h" + (m ? " " + m + "m" : "") : m + "m";
}
export const stamp = (secs: number) => month.format(secs * 1000);
export const hour = (secs: number) => new Date(secs * 1000).toISOString().slice(11, 16);
export const pct = (rate: number | null) => (rate === null ? "—" : rate.toFixed(1) + "%");
export const meanPct = (n: number | null) =>
  n === null ? "—" : (n > 0 ? "+" : "") + n.toFixed(3) + "%";
export const timeSpan = (start: number, end: number) =>
  stamp(start) + " – " + stamp(end - 1) + " " + new Date((end - 1) * 1000).getUTCFullYear();
export const modeNames = { selective: "Selective", focused: "Focused", all: "All setups" } as const;
export function ModePicker({ value, change }: { value: RadarMode; change: (m: RadarMode) => void }) {
  return (
    <div role="group" aria-label="Setup sample" className={s.tabs}>
      {(["selective", "focused", "all"] as const).map((mode) => (
        <button key={mode} type="button" aria-pressed={value === mode} onClick={() => change(mode)}>
          {modeNames[mode]}
        </button>
      ))}
    </div>
  );
}

export const planLink = (
  symbol: string,
  ratio: RadarRatio,
  mode: RadarMode,
  plan?: ScalpPlan | null,
) => {
  const params = new URLSearchParams({ coin: symbol, rr: String(ratio), mode });
  if (plan) {
    params.set("side", plan.side);
    params.set("pattern", plan.pattern);
    params.set("regime", plan.regime);
  }
  return "/scalp-replay?" + params.toString();
};

export function RatioPicker({ value, change }: { value: RadarRatio; change: (r: RadarRatio) => void }) {
  return (
    <div className={s.ratioPicker}>
      <span>Risk / reward</span>
      <div role="group" className={s.tabs} aria-label="Risk to reward">
        {RATIOS.map((r) => (
          <button key={r} type="button" aria-pressed={value === r} onClick={() => change(r)}>
            1:{r}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Estimate({ study }: { study: Study | null }) {
  if (!study)
    return (
      <div className={s.caution}>
        No recent matching archive on this exchange. No probability estimate.
      </div>
    );
  const { count, hits, estimate, interval, positive, mean } = study;
  return (
    <div className={s.proof}>
      <div className={s.label}>Historical TP before SL</div>
      {interval && estimate !== null ? (
        <>
          <div className={s.rate}>
            <strong>{pct(estimate)}</strong>
            <span>
              {hits} of {count} hit target
              <br />
              95% interval {pct(interval[0])}–{pct(interval[1])}
            </span>
          </div>
          <div className={s.band} aria-hidden>
            <span style={{ left: interval[0] + "%", width: interval[1] - interval[0] + "%" }} />
            <i style={{ left: estimate + "%" }} />
          </div>
        </>
      ) : (
        <p>
          Only {count} matches. At least {MIN_TRIALS} are needed for an estimate.
        </p>
      )}
      {study.unresolved > 0 && (
        <p>{study.unresolved} unresolved at a gap or archive end, excluded from rates.</p>
      )}
      <div className={s.split}>
        <span>Profitable after costs</span>
        <b>{estimate !== null ? pct((100 * positive) / count) : positive + " trades"}</b>
      </div>
      <div className={s.split}>
        <span>Average net return · 1×</span>
        <b className={mean && mean < 0 ? s.down : mean && mean > 0 ? s.up : ""}>{meanPct(mean)}</b>
      </div>
      {mean !== null && mean <= 0 && (
        <div className={s.caution}>No positive average return after costs in this sample.</div>
      )}
    </div>
  );
}

export function ModelNotes() {
  return (
    <details className={s.notes}>
      <summary>
        <ShieldCheck size={16} /> How the simulation works <ChevronDown size={15} />
      </summary>
      <div>
        <p>
          <b>Universe.</b> Current top 50 by USD market cap on CoinLore, with CoinPaprika as fallback.
          Stablecoins and unverified spot pairs stay in the ranking without signals. Membership can
          differ by provider. Today’s ranking is used for historical lookup, so this is subject to
          selection bias.
        </p>
        <p>
          <b>Trigger.</b> On completed 5-minute candles we compare the 9 and 21 EMAs and the slope of the
          21 EMA. A 12-bar range break needs 1.15× the prior 20-bar average volume. A pullback must cross
          back over the fast EMA in the trend direction with at least 0.9× volume. A repeat in the same
          direction and pattern within 30 minutes is suppressed.
        </p>
        <p>
          <b>Selective setups.</b> The 48-bar move must agree with the trade. Longs require ATR below
          0.08%, average turnover of at least 50,000 USDT per bar and the last three bars at or above the
          48-bar averages for range and volume. Shorts require ATR of 0.50–1.00%, at least 250,000 USDT
          average turnover, a 24-bar drop of at most 2 ATR and a lower wick no longer than 0.3 ATR.
          Turnover uses the 48-bar average volume times the entry price. These rules were developed on
          5-minute candles. Trades may take hours to resolve.
        </p>
        <p>
          <b>Focused setups.</b> After the standard trigger, the last three closed candles must average
          at least twice the range and 1.5 times the volume of the last 48. ATR must be at least 0.20% of
          the last close. Every filter uses the same entry prices, stops and targets. Live estimates use
          only historical setups in the chosen sample.
        </p>
        <p>
          <b>Paper trading.</b> A signal expires at the next 5-minute close. Once filled, the position
          stays open until you close it, the stop or target is hit, or the margin is exhausted. Keep
          Coinframe open to process live prices.
        </p>
        <p>
          <b>Historical replay.</b> The test enters at the next candle’s open. Stop distance is the
          greater of 1.2 × ATR(14) and 0.35% of entry. The target is set to earn 2× or 3× the modeled
          loss after costs. ATR uses the mean true range. Gaps over 0.3%, ATR above 1.6% and signal
          candles over 3 × ATR are skipped.
        </p>
        <p>
          <b>Results.</b> The default replay follows each setup until the target or stop. At a data gap
          or the end of the archive it marks open setups unresolved and excludes them from rates. The
          six-bar comparison uses the same entries and counts timeouts as misses. The stop wins ties and
          adverse gaps fill at the open. Simulated taker fees of 0.05% and slippage of 0.01% apply on
          each side. No funding, liquidation, order book or borrowing costs are modeled. Shorts are
          hypothetical.
        </p>
        <p>
          <b>Matching.</b> Same ratio, asset, exchange, pattern, direction and volatility group. Calm
          means ATR below 0.12% of close, normal is 0.12% to under 0.25%, fast is 0.25% or more.
          Intervals use the{" "}
          <a
            href="https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm"
            target="_blank"
            rel="noreferrer"
          >
            Wilson method
          </a>
          . Related observations can make them too narrow. At least 30 examples are required. Different
          patterns can overlap, so returns are per setup, never a portfolio.
        </p>
        <p>
          <b>Leverage.</b> The illustrative multiple, capped at 5×, is the integer part of 3% divided by
          the modeled stop loss including costs. A gap can increase losses. Past results cannot predict
          future trades. Only an explicit acceptance opens a simulated order. No real funds are used.
        </p>
        <p>
          <b>History.</b> Downloaded files from{" "}
          <a href="https://github.com/binance/binance-public-data" target="_blank" rel="noreferrer">
            Binance
          </a>{" "}
          and{" "}
          <a href="https://www.gate.com/developer/historical_quotes" target="_blank" rel="noreferrer">
            Gate
          </a>
          . Incomplete windows are skipped. Radar hides estimates when the archive is more than 65 days
          old.
        </p>
      </div>
    </details>
  );
}
