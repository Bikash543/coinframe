import type { ReactNode } from "react";
import { TRACKED, type Trade } from "@/lib/market";
import { short } from "@/lib/format";
import { type PressureRow } from "./pressure";
import { averageFlow, whaleAverage } from "./sentiment";
import { Direction, SplitBar } from "./SentimentPanel";
import styles from "./pressure.module.css";

export const core = new Set(TRACKED);

function OverallFlow({
  title,
  data,
  period,
  threshold,
  minimum = "3 markets",
  children,
}: {
  title: string;
  data: ReturnType<typeof averageFlow>;
  period: string;
  threshold: number;
  minimum?: string;
  children: ReactNode;
}) {
  const { bias, markets, share } = data;
  const ready = share !== null && bias !== "Insufficient data";
  const buy = ready ? Math.round(share * 10) / 10 : null;
  return (
    <section className="whale-bias" aria-label={title}>
      <div className="bias-line">
        <h3>{title}</h3>
        <Direction value={bias} />
        <small>
          {period} · {markets} of {core.size} markets
        </small>
      </div>
      <SplitBar buy={buy ?? 0} sell={buy === null ? 0 : 100 - buy} total={100} />
      <div className="bias-caption">
        <span className="positive">Avg. buy {buy === null ? "—" : buy.toFixed(1) + "%"}</span>
        <span className="negative">Avg. sell {buy === null ? "—" : (100 - buy).toFixed(1) + "%"}</span>
      </div>
      <div className={styles.metrics}>{children}</div>
      <p>
        {!ready && "Waiting for at least " + minimum + ". "}
        We average each coin’s buy share by value. At least {threshold}% buying is bullish and at least{" "}
        {threshold}% selling is bearish. Other splits are neutral.
      </p>
    </section>
  );
}

export function WhaleBias({
  trades,
  minimum,
  now,
  paused,
}: {
  trades: Trade[];
  minimum: number;
  now: number;
  paused: boolean;
}) {
  const flow = whaleAverage(trades, core, minimum, now);
  return (
    <OverallFlow
      title="Overall whale sentiment"
      data={flow}
      period={(paused ? "Paused · " : "") + "Last 15 min"}
      threshold={60}
      minimum="5 trades across 3 markets"
    >
      <div>
        Large trades<b>{flow.count.toLocaleString("en-US")}</b>
      </div>
      <div>
        Total buys<b className="positive">{short(flow.buys)} USDT</b>
      </div>
      <div>
        Total sells<b className="negative">{short(flow.sells)} USDT</b>
      </div>
    </OverallFlow>
  );
}

export function PressureSummary({ rows }: { rows: PressureRow[] }) {
  const flow = averageFlow(
    rows.map((row) => row.buy),
    55,
  );
  const prior = averageFlow(
    rows.map((row) => row.prev),
    55,
  );
  const ready = flow.bias !== "Insufficient data";
  const change = ready && flow.share !== null && prior.share !== null ? flow.share - prior.share : null;
  const buying = rows.filter((row) => row.signal === "Buying").length;
  const selling = rows.filter((row) => row.signal === "Selling").length;
  return (
    <OverallFlow
      title="Overall trading pressure"
      data={flow}
      period="Last 20 trades per coin"
      threshold={55}
    >
      <div>
        Prior buy share<b>{ready && prior.share !== null ? prior.share.toFixed(1) + "%" : "—"}</b>
      </div>
      <div>
        Buy share change
        <b>
          {change === null
            ? "—"
            : (change >= 0.05 ? "+" : "") + (Math.abs(change) < 0.05 ? 0 : change).toFixed(1) + " pts"}
        </b>
      </div>
      <div>
        Unusual buying
        <b className="positive">
          {buying} {buying === 1 ? "coin" : "coins"}
        </b>
      </div>
      <div>
        Unusual selling
        <b className="negative">
          {selling} {selling === 1 ? "coin" : "coins"}
        </b>
      </div>
    </OverallFlow>
  );
}
