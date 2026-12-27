import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBoard, validNickname } from "../src/features/rankings.ts";

const row = (rank, nickname, pnl, mine = false) => ({ rank, nickname, trades: 4, pnl, mine });

test("leaderboard names allow 3 to 20 letters, digits or underscores", () => {
  assert.ok(validNickname("A_0"));
  assert.ok(validNickname("X".repeat(20)));
  for (const name of [null, 123, "ab", "X".repeat(21), "a@b.co", "a b", "one-two"]) {
    assert.equal(validNickname(name), false);
  }
});

test("ties share a rank, the following rank skips, and only public fields survive", () => {
  const me = row(1, "Beta", 2.5, true);
  const rows = [row(1, "Alpha", 2.5), me, row(3, "Gamma", -1)];
  const privateData = { email: "test@example.org", user_id: "private" };
  const result = parseBoard({
    total: 3,
    rows: rows.map((r) => ({ ...r, ...privateData })),
    me: { ...me, ...privateData },
    ...privateData,
  });
  assert.deepEqual(result, { total: 3, rows, me });
});

test("reject duplicate names, incorrect order, invalid scores and conflicting ownership", () => {
  const first = row(1, "Alpha", 2);
  const me = row(2, "Beta", 1, true);
  const board = { total: 2, rows: [first, me], me };
  for (const entry of [
    { total: 3 },
    { rows: [{ ...first, nickname: "bETA" }, me] },
    { rows: [{ ...first, pnl: 0 }, me] },
    { rows: [{ ...first, pnl: 1 }, me] },
    { rows: [{ ...first, pnl: Infinity }, me] },
    { rows: [{ ...first, trades: -1 }, me] },
    { rows: [{ ...first, mine: true }, me] },
    { me: null },
    { me: { ...me, mine: false } },
    { me: { ...me, pnl: 99 } },
    { me: { ...me, trades: 5 } },
    { me: { ...me, nickname: "beta" } },
  ]) {
    assert.equal(parseBoard({ ...board, ...entry }), null);
  }
});

test("a personal row outside the first 50 must respect the cutoff and ties", () => {
  const rows = Array.from({ length: 50 }, (_, i) => row(i + 1, "User_" + i, 49 - i));
  const parse = (me) => parseBoard({ total: 51, rows, me });
  const last = row(51, "Mine", -1, true);
  const tied = row(50, "Zed", 0, true);
  assert.deepEqual(parse(last)?.me, last);
  assert.deepEqual(parse(tied)?.me, tied);
  assert.equal(parse({ ...last, rank: 50 }), null);
  assert.equal(parse({ ...last, rank: 52 }), null);
  assert.equal(parse({ ...last, nickname: "user_49" }), null);
  assert.equal(parse({ ...last, pnl: 2 }), null);
  assert.equal(parse({ ...tied, rank: 51 }), null);
  assert.equal(parse({ ...tied, nickname: "Mine" }), null);
});

test("accept empty boards and rounded scores, reject malformed or impossible totals and scores", () => {
  const empty = { total: 0, rows: [], me: null };
  assert.deepEqual(parseBoard(empty), empty);
  for (const total of [-1, 0.5, "0", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseBoard({ ...empty, total }), null);
  }
  const first = row(1, "Alpha", 0.29);
  const parse = (fields) => parseBoard({ total: 1, rows: [{ ...first, ...fields }], me: null });
  assert.deepEqual(parse({})?.rows, [first]);
  assert.ok(parse({ trades: 0, pnl: 0 }));
  assert.ok(parse({ pnl: -0.07 }));
  for (const fields of [
    { pnl: 0.291 },
    { pnl: "0.29" },
    { pnl: Number.MAX_VALUE },
    { trades: 0 },
    { trades: Number.MAX_SAFE_INTEGER + 1 },
    { mine: "false" },
  ]) {
    assert.equal(parse(fields), null);
  }
});

test("ties follow the server's case-sensitive ASCII nickname order", () => {
  const rows = ["009", "Zed", "_01", "amy"].map((name) => row(1, name, 0));
  const board = { total: rows.length, rows, me: null };
  assert.deepEqual(parseBoard(board), board);
  assert.equal(parseBoard({ ...board, rows: [rows[0], rows[2], rows[1], rows[3]] }), null);
});

test("a large board can have a tie across the cutoff and a personal rank beyond 32 bits", () => {
  const total = 2 ** 32 + 31;
  const rows = Array.from({ length: 50 }, (_, i) => row(1, "T" + String(i).padStart(2, "0"), 0));
  const parse = (me) => parseBoard({ total, rows, me });
  const tied = row(1, "T50", 0, true);
  const last = row(total, "A00", -1, true);
  assert.deepEqual(parse(tied), { total, rows, me: tied });
  assert.deepEqual(parse(last), { total, rows, me: last });
  assert.equal(parse({ ...tied, rank: 50 }), null);
  assert.equal(parse({ ...tied, nickname: "A00" }), null);
  assert.equal(parse({ ...last, rank: 50 }), null);
  assert.equal(parse({ ...last, rank: total + 1 }), null);
  assert.equal(parse({ ...last, pnl: -0.001 }), null);
  assert.equal(parseBoard({ total: 50, rows, me: tied }), null);
  assert.equal(parseBoard({ total, rows: rows.slice(1), me: last }), null);
  assert.equal(parseBoard({ total, rows: [...rows, tied], me: tied }), null);
});
