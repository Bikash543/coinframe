import assert from "node:assert/strict";
import { test } from "node:test";
import {
  delayedGrossBps,
  outcomeKey,
  readOutcomes,
  summarizeOutcomes,
  trackOutcomes,
} from "../src/features/signalOutcomes.ts";

const boundary = Date.UTC(2026, 2, 1);
function view(offset, side = "wait", minutes = 5, symbol = "BTC") {
  const step = minutes * 60_000;
  const closedAt = boundary + offset * step;
  const bars = Array.from({ length: offset + 22 }, (_, index) => {
    const n = index - 21;
    return {
      time: (boundary + n * step) / 1000,
      open: n === 1 ? 100 : 107,
      close: n === 3 ? 101 : 99,
      low: 98,
      high: 110,
      volume: 20,
      closed: n < offset,
    };
  });
  return { symbol, minutes, closedAt, now: closedAt + step - 1, side, bars };
}

function refresh(now, minutes, symbol = "BTC") {
  const age = Math.floor((now - boundary) / (minutes * 60_000));
  return { ...view(age, "wait", minutes, symbol), now };
}

test("records observed signals only and waits for three complete future candles", () => {
  for (const minutes of [5, 15, 60]) {
    assert.deepEqual(trackOutcomes([], view(4, "wait", minutes)), []);
    const seen = view(0, "up", minutes);
    const pending = trackOutcomes([], seen);
    assert.deepEqual(pending, [
      {
        symbol: "BTC",
        minutes,
        closedAt: boundary,
        side: "up",
        bps: null,
        version: 2,
        observedAt: seen.now,
        status: "pending",
      },
    ]);
    assert.deepEqual(summarizeOutcomes(pending, minutes), {
      count: 0, hits: 0, netHits: 0, pending: 1, expired: 0,
    });
    assert.equal(trackOutcomes(pending, view(3, "wait", minutes)), pending);
    const finished = trackOutcomes(pending, refresh(boundary + 4 * minutes * 60_000, minutes));
    assert.ok(Math.abs(finished[0].bps - 100) < 1e-8);
    assert.equal(pending[0].bps, null);
    assert.equal(finished[0].status, "completed");
    assert.equal(finished[0].observedAt, seen.now);
    assert.deepEqual(summarizeOutcomes(finished, minutes), {
      count: 1, hits: 1, netHits: 1, pending: 0, expired: 0,
    });
    assert.deepEqual(readOutcomes(JSON.stringify(finished)), finished);
    const revised = view(5, "wait", minutes);
    revised.bars.at(-3).close = 98;
    assert.equal(trackOutcomes(finished, revised), finished);
  }
});

test("one direction per close, disjoint holding periods per symbol and interval", () => {
  const first = trackOutcomes([], view(0, "down"));
  for (const offset of [0, 1, 2]) {
    assert.equal(trackOutcomes(first, view(offset, "up")), first);
  }
  let rows = trackOutcomes(first, view(0, "up", 15));
  rows = trackOutcomes(rows, view(0, "up", 5, "ETH"));
  rows = trackOutcomes(rows, view(3, "up"));
  rows = trackOutcomes(readOutcomes(JSON.stringify(rows)), view(4));
  assert.equal(rows.length, 4);
  assert.ok(Math.abs(rows[0].bps + 100) < 1e-8);
  assert.deepEqual(summarizeOutcomes(rows, 5), { count: 1, hits: 0, netHits: 0, pending: 2, expired: 0 });
  assert.deepEqual(summarizeOutcomes(rows, 15), { count: 0, hits: 0, netHits: 0, pending: 1, expired: 0 });
});

test("stale, gapped, duplicate, malformed or unfinished candles cannot produce results", () => {
  const pending = trackOutcomes([], view(0, "up"));
  for (const edit of [
    (snap) => {
      snap.now = snap.closedAt - 1;
    },
    (snap) => {
      snap.now = snap.closedAt + 300_000;
    },
    (snap) => {
      snap.bars.splice(-3, 1);
    },
    (snap) => {
      snap.bars.splice(-3, 0, snap.bars.at(-3));
    },
    (snap) => {
      snap.bars.at(-3).volume = NaN;
    },
    (snap) => {
      snap.bars.at(-4).open = 0;
    },
    (snap) => {
      snap.bars.at(-2).closed = false;
    },
    (snap) => {
      snap.bars.at(-2).high = 1;
    },
    (snap) => {
      snap.bars.at(-2).closed = "true";
    },
    (snap) => {
      delete snap.bars[snap.bars.length - 3];
    },
    (snap) => {
      snap.bars = null;
    },
    (snap) => {
      snap.side = "buy";
    },
    (snap) => {
      snap.symbol = "";
    },
    (snap) => {
      snap.bars = [];
    },
  ]) {
    for (const age of [4, 121]) {
      const snap = view(age, "down");
      edit(snap);
      assert.equal(trackOutcomes(pending, snap), pending);
    }
  }
  for (const now of [NaN, Infinity, -1, 0, boundary + 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(trackOutcomes(pending, { ...view(0, "up"), now }), pending);
    assert.deepEqual(trackOutcomes([], { ...view(0, "up"), now }), []);
  }
  const good = view(4);
  good.bars.pop();
  assert.equal(summarizeOutcomes(trackOutcomes(pending, good), 5).count, 1);
});

test("counts short returns and distinguishes gross wins, flat trades and fees", () => {
  const first = trackOutcomes([], view(0, "down"));
  const snap = view(4);
  snap.bars.at(-2).close = 99;
  const short = trackOutcomes(first, snap);
  assert.ok(Math.abs(short[0].bps - 100) < 1e-8);
  const rows = [0, -1, 5, 10 + 1e-10, 11].map((bps) => ({ ...first[0], bps, status: "completed" }));
  rows.push(first[0]);
  assert.deepEqual(summarizeOutcomes(rows, 5), { count: 5, hits: 3, netHits: 1, pending: 1, expired: 0 });
});

test("all refresh orders keep scoreable signals through the final millisecond of interval 120", () => {
  const orders = [
    [5, 15, 60],
    [5, 60, 15],
    [15, 5, 60],
    [15, 60, 5],
    [60, 5, 15],
    [60, 15, 5],
  ];
  for (const minutes of [5, 15, 60]) {
    const initial = trackOutcomes([], view(0, "up", minutes));
    const step = minutes * 60_000;
    for (const age of [118, 119, 120]) {
      for (const now of [boundary + age * step, boundary + (age + 1) * step - 1]) {
        assert.equal(trackOutcomes(initial, refresh(now, minutes, "ETH")), initial);
        for (const periods of orders) {
          let rows = initial;
          for (const n of periods) {
            const prior = rows;
            rows = trackOutcomes(rows, refresh(now, n));
            if (n !== minutes) assert.equal(rows, prior);
          }
          assert.equal(rows.length, 1);
          assert.equal(rows[0].status, "completed");
          assert.ok(Math.abs(rows[0].bps - 100) < 1e-8);
        }
      }
    }
  }
});

test("truncated data can recover, then expiry is durable and excluded from hit rates", () => {
  for (const minutes of [5, 15, 60]) {
    const initial = trackOutcomes([], view(0, "up", minutes));
    const last = view(120, "wait", minutes);
    const tooShort = { ...last, bars: last.bars.slice(-119) }; // 118 closed and one open.
    assert.equal(trackOutcomes(initial, tooShort), initial);
    const scored = trackOutcomes(initial, last);
    assert.equal(scored[0].status, "completed");
    const now = boundary + 121 * minutes * 60_000;
    const expired = trackOutcomes(initial, refresh(now, minutes));
    assert.deepEqual(expired, [{ ...initial[0], status: "expired", expiryReason: "history-window" }]);
    assert.deepEqual(trackOutcomes(initial, refresh(now, 5, "ETH")), expired);
    assert.deepEqual(readOutcomes(JSON.stringify(expired)), expired);
    assert.equal(trackOutcomes(expired, last), expired);
    assert.equal(trackOutcomes(scored, refresh(now, minutes)), scored);
    assert.deepEqual(summarizeOutcomes(expired, minutes), {
      count: 0, hits: 0, netHits: 0, pending: 0, expired: 1,
    });
  }
});

test("the delayed gross helper uses the same three complete bars for archives and live views", () => {
  for (const minutes of [5, 15, 60]) {
    const { bars } = view(4, "wait", minutes);
    const archive = bars.slice(0, -1).map(({ time, open, close, low, high, volume }) => ({
      time, open, close, low, high, volume,
    }));
    for (const side of ["up", "down"]) {
      const initial = trackOutcomes([], view(0, side, minutes));
      const live = trackOutcomes(initial, view(4, "wait", minutes))[0].bps;
      assert.equal(delayedGrossBps(archive, boundary, minutes, side), live);
      assert.equal(delayedGrossBps(archive.slice(-3), boundary, minutes, side), live);
      assert.equal(delayedGrossBps(archive.slice(0, -1), boundary, minutes, side), null);
      assert.equal(delayedGrossBps(archive.slice(-2), boundary, minutes, side), null);
    }
    for (const part of [
      { closed: false },
      { time: archive.at(-1).time },
      { volume: -1 },
      { high: 1 },
      { open: NaN },
    ]) {
      const broken = archive.with(-2, { ...archive.at(-2), ...part });
      assert.equal(delayedGrossBps(broken, boundary, minutes, "up"), null);
    }
    const overflow = archive.with(-3, { ...archive.at(-3), low: Number.MIN_VALUE, open: Number.MIN_VALUE });
    assert.equal(delayedGrossBps(overflow, boundary, minutes, "up"), null);
    assert.equal(delayedGrossBps(archive, boundary + 1, minutes, "up"), null);
    assert.equal(delayedGrossBps(archive, boundary, minutes, "wait"), null);
    assert.equal(delayedGrossBps(archive, boundary, 30, "up"), null);
    assert.equal(delayedGrossBps([], boundary, minutes, "up"), null);
  }
});

test("storage keeps legacy observations and the first direction across versions", () => {
  assert.equal(outcomeKey, "coinframe.signalOutcomes.v1");
  const first = { symbol: "BTC", minutes: 5, closedAt: boundary, side: "down", bps: null };
  const second = { ...first, symbol: "ETH", bps: -15 };
  const explicit = { ...first, symbol: "SOL", version: 1 };
  const current = trackOutcomes([], view(0, "up"))[0];
  const legacy = readOutcomes(JSON.stringify([first, current, second, explicit]));
  assert.deepEqual(legacy, [first, second, explicit]);
  assert.equal(trackOutcomes(legacy, view(0, "up")), legacy);
  const finished = trackOutcomes(legacy, view(4));
  assert.ok(Math.abs(finished[0].bps + 100) < 1e-8);
  assert.equal(finished[0].observedAt, undefined);
  assert.deepEqual(readOutcomes(JSON.stringify(finished)), finished);
  const expired = trackOutcomes(legacy, view(121));
  assert.deepEqual(readOutcomes(JSON.stringify(expired)), expired);
  assert.deepEqual(summarizeOutcomes(expired, 5), { count: 1, hits: 0, netHits: 0, pending: 0, expired: 2 });
});

test("restoring malformed or conflicting records never changes an eligible observation", () => {
  for (const raw of [null, "bad", "{}", "[null,{},42]"]) assert.deepEqual(readOutcomes(raw), []);
  const initial = trackOutcomes([], view(0, "up"));
  const row = initial[0];
  const invalid = [
    { side: "wait" },
    { closedAt: 1 },
    { minutes: 30 },
    { bps: "0" },
    { symbol: "" },
    { version: 3 },
    { observedAt: boundary - 1 },
    { observedAt: boundary + 300_000 },
    { observedAt: boundary + 0.5 },
    { observedAt: null },
    { status: "unknown" },
    { status: "completed" },
    { status: "expired" },
    { status: "pending", bps: 1 },
    { expiryReason: "history-window" },
    { status: "expired", expiryReason: "unknown" },
    { status: "expired", expiryReason: "history-window", bps: 1 },
  ];
  assert.deepEqual(readOutcomes(JSON.stringify(invalid.map((part) => ({ ...row, ...part })))), []);
  const mixed = [...invalid.map((part) => ({ ...row, ...part })), row, { ...row, side: "down" }];
  assert.deepEqual(readOutcomes(JSON.stringify(mixed)), initial);
});

test("bounded storage evicts settled rows before pending ones on restore and refresh", () => {
  const [row] = trackOutcomes([], view(0, "up"));
  const rows = Array.from({ length: 301 }, (_, i) => ({
    ...row, symbol: "C" + i, status: "completed", bps: 1,
  }));
  const stored = readOutcomes(JSON.stringify(rows));
  assert.deepEqual(stored, rows.slice(1));
  assert.deepEqual(trackOutcomes(stored, view(0, "up")), [...rows.slice(2), row]);
  const mixed = readOutcomes(JSON.stringify([row, ...rows]));
  assert.deepEqual(mixed, [row, ...rows.slice(2)]);
  const more = trackOutcomes(mixed, view(0, "up", 5, "ETH"));
  assert.equal(more.length, 300);
  assert.equal(more[0], mixed[0]);
  assert.equal(more[1].symbol, "C3");
  const allPending = rows.slice(0, 300).map(({ symbol }) => ({ ...row, symbol }));
  assert.equal(trackOutcomes(allPending, view(0, "up")), allPending);
  const withExpired = allPending.with(123, {
    ...allPending[123], status: "expired", expiryReason: "history-window",
  });
  const admitted = trackOutcomes(withExpired, view(0, "up"));
  assert.equal(admitted.length, 300);
  assert.equal(admitted[0], allPending[0]);
  assert.ok(!admitted.some(({ symbol }) => symbol === "C123"));
  assert.deepEqual(admitted.at(-1), row);
});
