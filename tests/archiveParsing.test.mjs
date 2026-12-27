import assert from "node:assert/strict";
import { test } from "node:test";
import { readCandles } from "../src/features/archiveCandles.ts";

const header = "time,open,high,low,close,volume";
const first = "0,1e1,1.1E+1,90e-1,10,0";
const second = "300,10,12,8,11,1.25";

test("archive parsing accepts scientific notation, mixed line endings and an optional final newline", () => {
  const csv = header + "\r\n" + first + "\n" + second;
  for (const ending of ["", "\n", "\r\n"]) {
    assert.deepEqual(readCandles(csv + ending), [
      { time: 0, open: 10, high: 11, low: 9, close: 10, volume: 0 },
      { time: 300, open: 10, high: 12, low: 8, close: 11, volume: 1.25 },
    ]);
  }
});

test("archive parsing rejects skipped rows, partial matches and trailing data at the correct line", () => {
  const prefix = header + "\n" + first + "\r\n";
  for (const invalid of ["\n", "bad row\n", " ", "300,", "300.0,10,12,8,11,1.25\n"]) {
    assert.throws(() => readCandles(prefix + invalid + second), /six numeric CSV fields at row 3$/);
  }
  for (const suffix of ["\r", ",", "e", " text"]) {
    assert.throws(() => readCandles(prefix + second + suffix), /six numeric CSV fields at row 3$/);
  }
  assert.throws(() => readCandles(prefix + second + "\n\n"), /six numeric CSV fields at row 4$/);
  assert.equal(readCandles(prefix + second).length, 2);
});
