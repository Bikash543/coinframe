import type { ReactNode } from "react";
import { TRACKED, type Trade } from "@/lib/market";
import { clock, short } from "@/lib/format";
import { type PressureRow } from "./pressure";
import { averageFlow, summarizeWhales } from "./sentiment";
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
    <section className={styles.summary} aria-label={title}>
      <div className={styles.top}>
        <h2>{title}</h2>
        <Direction value={bias} />
        <span>
          {period} · {markets} of {core.size} markets
        </span>
      </div>
      <div className={styles.balances}>
        <div>
          <div className={styles.shares}>
            <span>
              Avg. buy share<b className="positive">{buy === null ? "—" : buy.toFixed(1) + "%"}</b>
            </span>
            <span>
              Avg. sell share
              <b className="negative">{buy === null ? "—" : (100 - buy).toFixed(1) + "%"}</b>
            </span>
          </div>
          <SplitBar buy={buy ?? 0} sell={buy === null ? 0 : 100 - buy} total={100} />
        </div>
        <div className={styles.metrics}>{children}</div>
      </div>
      <p>
        {!ready && "Needs " + minimum + ". "}
        Each qualifying market counts equally. The split is bullish at {threshold}% buys by value,
        bearish at {threshold}% sells, and neutral in between.
      </p>
    </section>
  );
}

export function WhaleBias({ trades, now, paused }: { trades: Trade[]; now: number; paused: boolean }) {
  const flow = summarizeWhales(trades, now);
  const latest = trades[0]?.time;
  return (
    <OverallFlow
      title="Whale sentiment"
      data={flow}
      period={
        (paused ? "Paused at " + clock(now) + " UTC · " : "") +
        "15 min sample" +
        (latest ? " · Last fill " + clock(latest) + " UTC" : "")
      }
      threshold={60}
      minimum="5 trades across 3 markets, including one in the last 90 seconds"
    >
      <div>
        Large trades<b>{flow.count.toLocaleString("en-US")}</b>
      </div>
      <div>
        Buys · USDT<b className="positive">{flow.count ? short(flow.buys) : "—"}</b>
      </div>
      <div>
        Sells · USDT<b className="negative">{flow.count ? short(flow.sells) : "—"}</b>
      </div>
    </OverallFlow>
  );
}

export function PressureSummary({ rows, pausedAt }: { rows: PressureRow[]; pausedAt?: number }) {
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
      title="Trading pressure"
      data={flow}
      period={(pausedAt ? "Paused at " + clock(pausedAt) + " UTC · " : "") + "Last 20 trades per coin"}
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
          {rows.length ? buying + " " + (buying === 1 ? "coin" : "coins") : "—"}
        </b>
      </div>
      <div>
        Unusual selling
        <b className="negative">
          {rows.length ? selling + " " + (selling === 1 ? "coin" : "coins") : "—"}
        </b>
      </div>
    </OverallFlow>
  );
}
