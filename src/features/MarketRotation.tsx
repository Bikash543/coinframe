"use client";

import { memo, useMemo, useState } from "react";
import Link from "./IntentLink";
import { ArrowUpRight, ChevronDown, RefreshCw } from "lucide-react";
import { price, short } from "@/lib/format";
import { SYMBOLS, type Ticker } from "@/lib/market";
import { freshQuotes } from "./marketTiles";
import { rotationSummary, spreadText, type RotationGroup } from "./rotation";
import { Coin, Delta } from "./Prices";
import RotationBands from "./RotationBands";
import RotationTable from "./RotationTable";
import s from "./rotation.module.css";

type Props = {
  tickers: Ticker[];
  now: number;
  status: string;
  select: (s: string) => void;
  toggle: (s: string) => void;
  stars: string[];
  retry: () => void;
};

export default memo(function MarketRotation({tickers, now, status, stars, select, toggle, retry}: Props) {
  const [active, choose] = useState<RotationGroup["id"]>("all");
  const snapshot = useMemo(
    () => status === "offline" ? null : rotationSummary(freshQuotes(tickers,now), stars),
    [tickers, now, status, stars],
  );
  const all=snapshot?.groups[0];
  if (!snapshot || !all?.rows.length) {
    const pending = !now || status==="connecting";
    return <section className={"panel "+s.blank + (pending?" fetch-progress":"")} role="status">
      <h2>{pending ? "Checking 24-hour moves…" : snapshot ? "Waiting for other markets" : "Bitcoin benchmark unavailable"}</h2>
      <p>Comparisons need fresh BTC and peer quotes with positive 24-hour volume.</p>
      {!pending && status!=="offline" && <button className="control" onClick={retry}><RefreshCw size={14} /> Refresh prices</button>}
    </section>;
  }
  const {btc, groups}=snapshot;
  const group=groups.find(g=>g.id===active) ?? all;
  const population=group.rows.length;
  const saved=stars.filter(s=>s!=="BTC").length;
  return <>
    <section className={"panel "+s.glance} aria-label="24-hour market comparison">
      <div>
        <button className={s.coin} onClick={()=>select("BTC")} aria-label="Open BTC chart">
          <Coin symbol="BTC" size={21}/> BTC/USDT <ArrowUpRight size={14}/>
        </button>
        <strong>{price(btc.price)}</strong>
        <Delta value={btc.change}/> <span>over 24h</span>
      </div>
      <div>
        <span>Ahead of Bitcoin</span>
        <strong>{population ? (100*group.ahead/population).toFixed(1)+"%" : "—"}</strong>
        <span>{group.ahead} of {population} {population === 1 ? "peer" : "peers"}</span>
      </div>
      <div>
        <span>Median vs BTC</span>
        <strong className={group.spread === null || group.spread === 0 ? undefined : group.spread > 0 ? "positive":"negative"}>{spreadText(group.spread)}</strong>
        {group.median !== null && <><Delta value={group.median}/> <span>median move</span></>}
      </div>
      <div>
        <span>Peer volume · USDT</span>
        <strong>{population ? short(group.turnover) : "—"}</strong>
        <span>{group.label} · 24h</span>
      </div>
    </section>
    <RotationBands {...{groups, active, choose}} />
    {population ? <RotationTable key={active} {...{group, stars, select, toggle}} /> :
      <section className={"panel "+s.blank} role="status">
        <h2>{active==="watch" && !saved ? "Add a market to compare with BTC" : "No eligible markets in this group"}</h2>
        <p>Bitcoin is the benchmark. The table includes other markets with recent volume and price data.</p>
        {active==="watch" && !saved ? <Link href="/watchlist" className="link">Open watchlist</Link> :
          <button className="link" onClick={()=>choose("all")}>See all peers</button>}
      </section>}
    <details className={s.method}>
      <summary>{all.rows.length} of {SYMBOLS.length-1} peer markets have data · How it works <ChevronDown size={15}/></summary>
      <p>We rank markets by 24-hour trading volume in USDT, excluding Bitcoin and any pairs with stale quotes or no volume. Your watchlist keeps these same ranks.</p>
      <p>We subtract Bitcoin’s 24-hour percentage change from each market’s change. If an asset rose 3% and Bitcoin rose 2%, it is ahead by 1 percentage point (pp). A market can also be ahead by falling less. This snapshot measures relative performance and cannot tell where funds moved.</p>
    </details>
  </>;
});
