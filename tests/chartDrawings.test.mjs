import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rewardRisk,
  createDrawings,
  indexAt,
  isDrawing,
  timeAt,
} from "../src/features/chartDrawings.ts";

const bars = [1_800_000_000, 1_800_000_300, 1_800_000_900].map((time) => ({ time }));

test("chart anchors preserve time across intervals, gaps, zoom and blank space beyond history", () => {
  for (const index of [-5, 0, 0.5, 1, 1.75, 2, 3.5]) {
    assert.equal(indexAt(bars, timeAt(bars, index, 300), 300), index);
  }
  const wider = [bars[0], bars[2]];
  const original = timeAt(bars, 0.75, 300);
  assert.equal(indexAt(wider, original, 900), 0.25);
  assert.equal(timeAt(wider, 0.25, 900), original);
});

test("stored drawings require valid tools, anchors, and positive finite prices", () => {
  const from = { time: bars[0].time, price: 123 };
  const to = { time: bars[1].time, price: 128 };
  for (const type of ["trend", "rectangle", "measure", "fibonacci"]) {
    assert.ok(isDrawing({ type, from, to }));
    assert.ok(!isDrawing({ type, from }));
    assert.ok(!isDrawing({ type, from, to: { ...to, time: NaN } }));
  }
  assert.ok(isDrawing({ type: "horizontal", price: 12 }));
  for (const value of [
    null,
    {},
    "line",
    { type: "cursor", from, to },
    { type: "horizontal", price: Infinity },
  ]) {
    assert.ok(!isDrawing(value));
  }
});

test("paired taps, single horizontal marks and interrupted drafts respect the main price pane", () => {
  const listeners = new Map();
  const surface = {
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  };
  const chart = {
    chartElement: () => surface,
    timeScale: () => ({ logicalToCoordinate: (i) => i * 8 }),
    paneSize: () => ({ width: 200, height: 100 }),
    priceScale: () => ({ width: () => 0 }),
  };
  const series = {
    coordinateToPrice: (y) => 200 - y,
    attachPrimitive() {},
    detachPrimitive() {},
  };
  const chartTools = createDrawings(chart, series, 5);
  const saved = [];
  function tool(drawingTool) {
    chartTools.update(bars, { drawingTool, drawings: [...saved], onDraw: (d) => saved.push(d) }, false);
  }
  function touch(x, y, name) {
    listeners.get(name)({
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      clientX: x + 10,
      clientY: y + 20,
    });
  }
  function tap(x, y) {
    touch(x, y, "pointerdown");
    touch(x, y, "pointerup");
  }
  tool("trend");
  tap(4, 20);
  tool("trend");
  tap(16, 40);
  assert.deepEqual(saved, [
    {
      type: "trend",
      from: { time: bars[0].time + 150, price: 180 },
      to: { time: bars[2].time, price: 160 },
    },
  ]);
  tool("rectangle");
  tap(10, 10);
  tool("cursor");
  tool("rectangle");
  tap(70, 50);
  tool("horizontal");
  tap(10, 101);
  tap(205, 50);
  touch(14, 20, "pointerdown");
  touch(35, 20, "pointermove");
  touch(14, 20, "pointerup");
  assert.equal(saved.length, 1);
  tap(24, 20);
  assert.deepEqual(saved[1], { type: "horizontal", price: 180 });
  tool("long");
  tap(5, 50);
  tap(20, 30); // wrong side for the stop
  tap(20, 70);
  tap(40, 80); // wrong side for the target
  assert.equal(saved.length, 2);
  tap(80, 10);
  assert.equal(saved[2].type, "long");
  assert.equal(saved[2].stop, 130);
  assert.equal(rewardRisk(saved[2]).ratio, 2);
  tool("short");
  tap(10, 40);
  tap(30, 20);
  tap(50, 70);
  assert.equal(saved[3].type, "short");
  assert.equal(rewardRisk(saved[3]).ratio, 1.5);
  for (const d of saved.slice(2)) {
    assert.ok(isDrawing(d));
    assert.ok(!isDrawing({ ...d, stop: d.from.price }));
    assert.ok(!isDrawing({ ...d, stop: d.to.price }));
    assert.ok(!isDrawing({ ...d, type: d.type === "long" ? "short" : "long" }));
  }
  chartTools.destroy();
  assert.equal(listeners.size, 0);
});
