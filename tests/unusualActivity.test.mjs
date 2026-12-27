import assert from "node:assert/strict";
import { test } from "node:test";
import { pressureRows, pressureSummary } from "../src/features/pressure.ts";
import { mergeTrades } from "../src/lib/tradeTape.ts";

const now = 1_800_000_000_000;
const core = new Set(["BTC", "ETH", "SOL"]);
const scan = (trades, at = now) => pressureRows(trades, "", core, 70, at);

function fills(symbol, count, side, price = 1) {
  return Array.from({ length: count }, (_, i) => ({
    id: symbol + "-" + i,
    symbol,
    price,
    qty: 1,
    side: side(i),
    time: now - Math.floor((i + 1) / 2),
  }));
}

test("live batches roll the same 20/80 sample through 100 and 300 trade caps", () => {
  // Both the 20th and 100th fills share their timestamp with the next fill.
  const btc = fills("BTC", 320, (i) => (i >= 20 && i < 100 ? "sell" : "buy"), 2);
  const eth = fills("ETH", 100, (i) => (i < 20 ? "sell" : "buy"));
  const next = { ...btc[0], id: "BTC-next", time: now + 1, side: "sell", qty: 19 };

  for (const cap of [100, 300]) {
    const history = mergeTrades([], [...btc.slice(20), ...eth], cap);
    const tape = Object.freeze(mergeTrades(history, btc.slice(0, 21), cap));
    const before = scan(tape);
    assert.equal(tape.length, cap + 100);
    const { state, strongest } = pressureSummary(before);
    assert.equal(state, "Mixed");
    assert.equal(strongest.symbol, "BTC");
    assert.equal(strongest.buyCount, 20);
    assert.equal(strongest.prev, 0);

    const live = mergeTrades(tape, [next, btc[0]], cap);
    const after = scan(live, now + 1);
    const [flagged, neutral] = after;
    assert.equal(flagged.symbol, "ETH");
    assert.equal(neutral.symbol, "BTC");
    assert.equal(neutral.buyCount, 19);
    assert.equal(neutral.buy, 50);
    assert.equal(neutral.prev, 1.25);
    assert.deepEqual(pressureSummary(after), {
      state: "Selling",
      buying: 0,
      selling: 1,
      neutral: 1,
      strongest: flagged,
    });
    assert.deepEqual(scan(tape), before);
  }
});

test("the clock alone expires old flags and admits a fill at the five-second skew limit", () => {
  const market = (symbol) => fills(symbol, 100, (i) => (i < 20 ? "buy" : "sell"));
  const btc = market("BTC").map((trade) => ({ ...trade, time: trade.time - 90_000 }));
  const eth = market("ETH");
  eth.at(-1).time = now - 900_000;
  const sol = market("SOL");
  sol[0].time = now + 5001;
  const tape = Object.freeze(mergeTrades([], [...btc, ...eth, ...sol], 300));

  const paused = scan(tape);
  assert.deepEqual(paused.map((row) => row.symbol).sort(), ["BTC", "ETH"]);
  const fresh = scan(tape, now + 1);
  assert.deepEqual(fresh.map((row) => row.symbol), ["SOL"]);
  assert.equal(pressureSummary(fresh).strongest.time, now + 5001);
  assert.deepEqual(scan(tape, now + 95_001), fresh);
  assert.deepEqual(pressureSummary(scan(tape, now + 95_002)), {
    state: "Waiting",
    buying: 0,
    selling: 0,
    neutral: 0,
    strongest: undefined,
  });
  assert.deepEqual(scan(tape), paused);
});
