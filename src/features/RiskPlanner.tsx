"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowRight, ChevronDown, RotateCcw, Search } from "lucide-react";
import { price } from "@/lib/format";
import type { Ticker } from "@/lib/market";
import { Coin, Delta } from "./Prices";
import { startingCash, defaultPaperFees, type Side } from "./engine";
import { defaultLeverage, maxLeverage } from "./simulationLimits.mjs";
import { priceInput } from "./orderDraft";
import { levelsInMode, switchPlanSide, type LevelDraft, type LevelMode } from "./planLevels";
import { planRisk, type PlanInput } from "./riskPlan";
import PlanResults from "./PlanResults";
import s from "./riskPlanner.module.css";

export type PaperPlan = Pick<PlanInput,"side"|"entry"|"stop"|"target"|"leverage"|"feePct"|"exitFeePct"> & {
  symbol: string;
  margin: number;
  budget: number;
};
type Props = {
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  signedIn: boolean;
  login: () => void;
  review: (draft:PaperPlan) => void;
};
type Fields = {
  side:Side;
  mode:LevelMode;
  levels: LevelDraft;
  balance:string;
  risk:string;
  leverage:number;
  fee:string;
  exitFee:string;
};
function initial(entry?:number):Fields {
  return {
    side:"Long", mode:"percent", levels:{entry:entry?String(entry):"", stop:"1",target:"2"},
    balance:String(startingCash),risk:"1",leverage:defaultLeverage,
    fee:String(defaultPaperFees.taker),exitFee:String(defaultPaperFees.taker),
  };
}
function Field({label,value,unit,change,children}:{label:string;value:string;unit:string;change:(v:string)=>void;children?:ReactNode}) {
  const unitId = useId();
  return <label className={s.field}>
    {label}
    <span>
      <input aria-label={label} aria-describedby={unitId} inputMode="decimal" autoComplete="off" maxLength={27} spellCheck={false}
        value={value} onChange={e=>change(e.target.value)} placeholder="Enter value"/>
      <span id={unitId}>{unit}</span>
    </span>
    {children}
  </label>;
}
const number = (draft:string) => priceInput(draft) ?? NaN;

export default function RiskPlanner({symbol,quote,openSearch,signedIn,login,review}:Props) {
  const live=quote?.price;
  const [draft, setDraft] = useState(()=>initial(live));
  const [edited, setEdited] = useState(live !== undefined);
  const [notice,setNotice] = useState("");
  // Pin the first fresh quote once. Never move an edited plan on a price tick.
  useEffect(()=>{
    if (edited || live===undefined) return;
    const timer=setTimeout(()=>{
      setDraft(d=>({...d,levels:{...d.levels,entry:String(live)}}));
      setEdited(true);
    },0);
    return ()=>clearTimeout(timer);
  },[edited, live]);
  const {side,mode,levels,leverage}=draft;
  function edit(patch:Partial<Fields>) {
    setNotice("");
    setDraft(d=>({...d,...patch}));
  }
  function field(key:keyof LevelDraft,value:string) {
    if (key==="entry") setEdited(true);
    edit({levels:{...levels,[key]:value}});
  }
  function changeMode(next:LevelMode) {
    if (mode===next) return;
    const updated=levelsInMode(levels,mode,next,side);
    if(!updated) return setNotice("Enter a valid entry, stop and target before converting.");
    edit({mode:next,levels:updated});
  }
  function direction(next:Side) {
    if(next===side) return;
    const adjusted=switchPlanSide(levels,mode,side);
    edit({side:next,levels:adjusted ?? levels});
    if (!adjusted && mode==="price") setNotice("Your prices were kept. Check that the stop and target match the new side.");
  }
  const absolute=mode==="price"?levels:levelsInMode(levels,mode,"price",side);
  const input:PlanInput={
    side,leverage,balance:number(draft.balance),riskPct:number(draft.risk),
    entry:number(levels.entry),stop:number(absolute?.stop??""),target:number(absolute?.target??""),
    feePct:number(draft.fee),exitFeePct:number(draft.exitFee),
  };
  const result=(!levels.entry || !levels.stop || !levels.target)
    ? {ok:false as const,error:"Enter an entry, stop and target to see your plan."}
    : !absolute?{ok:false as const,error:"Check the entry and distances. Each price must stay above zero."}:planRisk(input);
  const unit=mode==="price"?"USDT":"%";
  function transfer() {
    if (!result.ok) return;
    if (!signedIn) return login();
    const {entry,stop,target,feePct,exitFeePct}=input;
    review({symbol,side,leverage,entry,stop,target,feePct,exitFeePct,margin:result.margin,budget:result.budget});
  }
  return <>
    <section className={"panel "+s.market} aria-label="Planner market">
      <button type="button" onClick={openSearch} aria-label={"Change market, "+symbol+"/USDT"}>
        <Coin symbol={symbol} size={25}/>{symbol}/USDT <Search size={15} />
      </button>
      {quote ? <><b>{price(quote.price)}</b><Delta value={quote.change}/><span>24h</span></> : <span>Enter a price while quotes are unavailable.</span>}
      <button className="link" onClick={()=>{setDraft(initial(live));setEdited(live!==undefined);setNotice("");}}>
        <RotateCcw size={14}/>Reset plan
      </button>
    </section>
    <div className={s.layout}>
      <section className={"panel "+s.plan} aria-label="Plan settings">
        <div className={s.row}>
          <h2>Trade setup</h2>
          <div role="group" aria-label="Trade direction" className={s.group}>
            {(["Long","Short"] as const).map(d=><button key={d} aria-pressed={d===side} onClick={()=>direction(d)}>{d}</button>)}
          </div>
        </div>
        <div className={s.pair}>
          <Field label="Virtual balance" value={draft.balance} unit="USDT" change={balance=>edit({balance})} />
          <Field label="Risk per trade" value={draft.risk} unit="%" change={risk=>edit({risk})} />
        </div>
        <div className={s.slide}>
          <div className={s.row}><label htmlFor="plan-leverage">Leverage</label><output htmlFor="plan-leverage">{leverage}×</output></div>
          <input id="plan-leverage" aria-valuetext={leverage+" times"} type="range" min={1} max={maxLeverage} step={1} value={leverage} onChange={e=>edit({leverage:Number(e.target.value)})}/>
          <div className={s.row}>{[1,10,20,30,40,maxLeverage].map(n=><button key={n} aria-pressed={leverage===n} onClick={()=>edit({leverage:n})}>{n}×</button>)}</div>
        </div>
        <div className={s.entry}>
          <Field label="Entry price" unit="USDT" value={levels.entry} change={v=>field("entry",v)}/>
          <button className="control" disabled={!live} onClick={()=>live && field("entry",String(live))}>Use last price</button>
        </div>
        <div className={s.row}>
          <h3>Exit levels</h3>
          <div className={s.group} role="group" aria-label="Exit input mode">
            <button aria-pressed={mode==="percent"} onClick={()=>changeMode("percent")}>Distance %</button>
            <button aria-pressed={mode==="price"} onClick={()=>changeMode("price")}>Price</button>
          </div>
        </div>
        <div className={s.pair}>
          <Field label="Stop loss" value={levels.stop} unit={unit} change={v=>field("stop",v)}>
            {mode==="percent" && absolute && <small>{absolute.stop} USDT</small>}
          </Field>
          <Field label="Take profit" value={levels.target} unit={unit} change={v=>field("target",v)}>
            {mode==="percent" && absolute && <small>{absolute.target} USDT</small>}
          </Field>
        </div>
        {notice && <p role="status" className={s.notice}>{notice}</p>}
        <details className={s.fees}>
          <summary>Fees · {draft.fee||"—"}% entry / {draft.exitFee||"—"}% exit <ChevronDown size={15}/></summary>
          <div className={s.pair}>
            <Field label="Entry fee" value={draft.fee} unit="%" change={fee=>edit({fee})}/>
            <Field label="Exit fee" value={draft.exitFee} unit="%" change={exitFee=>edit({exitFee})}/>
          </div>
        </details>
      </section>
      <div className={s.result}>
        <PlanResults {...{input,result,symbol}}/>
        <button className="primary" disabled={!result.ok} onClick={transfer}>
          {signedIn?"Review in paper trading":"Log in for paper trading"} <ArrowRight size={16}/>
        </button>
        <p>The planner uses an example balance. A draft copies your levels into a limit ticket. Check the available balance and fill price before submitting.</p>
      </div>
    </div>
    <details className={s.about}>
      <summary>How sizing works <ChevronDown size={15}/></summary>
      <p>The risk budget is your virtual balance multiplied by risk per trade. We size the margin down to whole cents so the estimated loss at your stop, including both fees, fits that budget. Percentage distances use the entry price before leverage.</p>
      <p>The paper simulation assumes isolated margin and fills at the specified levels. Funding, price gaps and slippage can change the outcome. This plan does not change your account or place orders.</p>
    </details>
  </>;
}
