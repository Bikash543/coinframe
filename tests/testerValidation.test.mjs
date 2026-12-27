import assert from "node:assert/strict";
import {test} from "node:test";
import {simulate,simulateWithChecks} from "../src/features/backtestEngine.ts";
import {parseStrategy} from "../src/features/strategyText.ts";
import {validateRequest} from "../src/features/testWindow.ts";

const start=1800000000;
const rules=parseStrategy("Buy when close > 1.");
const settings={start,end:start+100*300,balance:1000,leverage:2,risk:1,stop:1,reward:1.5,fee:.05,slippageBps:1,maxHoldBars:6};
const bars=Array.from({length:100},(_,i)=>({time:start+300*i,open:100,close:100.1,high:100.3,low:99.9,volume:10}));
test("time limit counts the entry bar, honors stops and carries exits over empty candles",()=>{
  const a=simulate(bars,5,rules,settings);
  assert.equal(a.trades[0].reason,"Time limit");
  assert.equal(a.trades[0].to-a.trades[0].from,1800);
  assert.equal(a.trades[0].exitBar,start+1800);
  assert.equal(simulate(bars.with(6,{...bars[6],low:94}),5,rules,settings).trades[0].reason,"Stop loss");
  assert.equal(simulate(bars.with(6,{...bars[6],high:112}),5,rules,settings).trades[0].reason,"Take profit");
  const after=simulate(bars.with(6,{...bars[6],volume:0}),5,rules,settings).trades[0];
  assert.equal(after.reason,"Time limit");assert.equal(after.exitBar,start+7*300);
  assert.equal(after.to,after.exitBar);
  assert.equal(simulate(bars,5,rules,{...settings,maxHoldBars:0}).trades.length,1);
});
test("a 90-bar window splits into 63 and 27 bars even with prior warmup",()=>{
  const {checks}=simulateWithChecks(bars,5,rules,{...settings,start:start+10*300});
  assert.equal(checks.split,start+73*300);
  assert.equal(checks.earlier.bars,63);
  assert.equal(checks.later.bars,27);
  const small=simulateWithChecks(bars,5,rules,{...settings,start:start+96*300}).checks;
  assert.deepEqual([small.earlier.bars,small.later.bars],[2,2]);
});
test("holdout runs reset exposure, preserve warmup and charge the increased fees on new fills",()=>{
  const r=simulateWithChecks(bars,5,rules,settings);
  assert.deepEqual(r.result,simulate(bars,5,rules,settings));
  assert.equal(r.checks.split,start+70*300);
  const recalc=cfg=>simulate(bars,5,rules,{...settings,...cfg});
  assert.equal(r.checks.later.net,recalc({start:r.checks.split}).cash-settings.balance);
  assert.equal(r.checks.earlier.net,recalc({end:r.checks.split}).cash-settings.balance);
  assert.equal(r.checks.stress.net,recalc({fee:.07,slippageBps:3}).cash-settings.balance);
  assert.ok(r.checks.stress.net<r.result.cash-settings.balance);
  const changed=bars.map((b,i)=>i<70?b:{...b,high:105,close:104});
  assert.deepEqual(r.checks.earlier,simulateWithChecks(changed,5,rules,settings).checks.earlier);
  const ema=parseStrategy("Buy when close > EMA(21).");
  const trend=bars.map((b,i)=>({...b,close:b.open+i/50,high:b.high+i/50}));
  const check=simulateWithChecks(trend,5,ema,settings);
  assert.equal(check.checks.later.net,simulate(trend,5,ema,{...settings,start:check.checks.split}).cash-settings.balance);
});
test("short datasets and unsafe cost combinations receive no invented validation",()=>{
  const two=simulateWithChecks(bars,5,rules,{...settings,end:start+600});
  assert.equal(two.checks.split,null);
  const stress=simulateWithChecks(bars,5,rules,{...settings,stop:.02}).checks;
  assert.equal(stress.stress,null);
  assert.match(stress.skipped,/slippage/);
  assert.equal(simulateWithChecks(bars,5,rules,{...settings,fee:5,slippageBps:100}).checks.stress,null);
  const dates={start:"2026-09-01",end:"2026-09-30"};
  for(const maxHoldBars of [0.5,-1,289,NaN,true,null]) {
    assert.throws(()=>validateRequest({...settings,...dates,text:"Buy when close > 1.",minutes:5,maxHoldBars},dates,false),/timed/);
    assert.throws(()=>simulate(bars,5,rules,{...settings,maxHoldBars}),/timed/);
  }
});
