import assert from "node:assert/strict";
import { test } from "node:test";
import { levelsInMode, switchPlanSide } from "../src/features/planLevels.ts";

const entry = "80.00";
const percent = Object.freeze({ entry, stop: ".50", target: "2.25" });
const long = Object.freeze({ entry, stop: "79.6", target: "81.8" });
const short = Object.freeze({ entry, stop: "80.4", target: "78.2" });

test("positive percentages measure unleveraged stop and target distances on either side", () => {
  for (const [side, prices] of [
    ["Long", long],
    ["Short", short],
  ]) {
    assert.deepEqual(levelsInMode(percent, "percent", "price", side), prices);
    assert.deepEqual(levelsInMode(prices, "price", "percent", side), { ...percent, stop: "0.5" });
    assert.deepEqual(levelsInMode(prices, "price", "price", side), prices);
    assert.deepEqual(levelsInMode(percent, "percent", "percent", side), percent);
  }
});

test("side switches reflect each level about entry and preserve typed percentages", () => {
  assert.deepEqual(switchPlanSide(long, "price", "Long"), short);
  assert.deepEqual(switchPlanSide(short, "price", "Short"), long);
  for (const side of ["Long", "Short"])
    assert.deepEqual(switchPlanSide(percent, "percent", side), percent);
});

test("small market prices round-trip without truncation to fixed decimal places", () => {
  const draft = { entry: "2.00e-10", stop: "0.125", target: "3" };
  const prices = { entry: draft.entry, stop: "1.9975e-10", target: "2.06e-10" };
  assert.deepEqual(levelsInMode(draft, "percent", "price", "Long"), prices);
  assert.deepEqual(levelsInMode(prices, "price", "percent", "Long"), draft);
  assert.deepEqual(switchPlanSide(prices, "price", "Long"), {
    entry: draft.entry,
    stop: "2.0025e-10",
    target: "1.94e-10",
  });
});

test("invalid fields never trigger partial conversions or silent repairs", () => {
  for (const [mode, draft] of [
    ["price", long],
    ["percent", percent],
  ]) {
    for (const key of ["entry", "stop", "target"]) {
      for (const value of [
        "",
        " ",
        "0",
        "-1",
        "+2",
        "0x10",
        "1e",
        "1,2",
        "1 2",
        "2%",
        "NaN",
        "Infinity",
        "1e999",
        "1e-999",
        1,
        null,
        undefined,
      ]) {
        const invalid = Object.freeze({ ...draft, [key]: value });
        for (const to of ["price", "percent"])
          assert.equal(levelsInMode(invalid, mode, to, "Long"), null);
        assert.equal(switchPlanSide(invalid, mode, "Long"), null);
      }
    }
  }
});

test("misplaced prices cannot turn into valid distances by changing side or mode", () => {
  for (const [side, prices, opposite] of [
    ["Long", long, short],
    ["Short", short, long],
  ]) {
    for (const key of ["stop", "target"]) {
      for (const value of [entry, opposite[key]]) {
        const invalid = { ...prices, [key]: value };
        assert.equal(levelsInMode(invalid, "price", "percent", side), null);
        assert.equal(levelsInMode(invalid, "price", "price", side), null);
        assert.equal(switchPlanSide(invalid, "price", side), null);
      }
    }
  }
});

test("a rise of 100% or more cannot be mirrored into a nonpositive price", () => {
  for (const [side, other, key] of [
    ["Long", "Short", "target"],
    ["Short", "Long", "stop"],
  ]) {
    for (const distance of ["100", "150"]) {
      const draft = { ...percent, [key]: distance };
      const prices = levelsInMode(draft, "percent", "price", side);
      assert.equal(prices[key], distance === "100" ? "160" : "200");
      assert.equal(levelsInMode(draft, "percent", "price", other), null);
      assert.equal(switchPlanSide(draft, "percent", side), null);
      assert.equal(switchPlanSide(prices, "price", side), null);
    }
  }
});

test("overflow and moves lost to rounding cannot create unusable prices", () => {
  for (const draft of [
    { ...percent, target: "1e-99" },
    { ...percent, entry: "1.7e308", target: "20" },
    { ...percent, entry: "5e-324" },
  ])
    assert.equal(levelsInMode(draft, "percent", "price", "Long"), null);
  assert.equal(levelsInMode({ ...long, stop: "1e-20" }, "price", "percent", "Long"), null);
  assert.equal(
    levelsInMode({ entry: "1e-300", stop: "9e-301", target: "1e300" }, "price", "percent", "Long"),
    null,
  );
});

test("repeating percentages preserve exact levels when switching modes or sides", () => {
  const prices = { entry: "3", stop: "1", target: "5" };
  const distances = levelsInMode(prices, "price", "percent", "Long");
  assert.deepEqual(levelsInMode(distances, "percent", "price", "Long"), prices);
  assert.deepEqual(switchPlanSide(prices, "price", "Long"), { entry: "3", stop: "5", target: "1" });
});
