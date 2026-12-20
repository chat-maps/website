import { test } from "node:test";
import assert from "node:assert/strict";
import { chartable } from "../js/sql/chart.js";

test("chartable: numbers by numbers, in order", () => {
  assert.deepEqual(chartable(["m", "pct"], [[50, 8], [100, 22], [150, 38]]), { x: 0, ys: [1] });
  assert.deepEqual(chartable(["m", "a", "b"], [[1, 1, null], [2, 2, 3], [3, 3, 4]]), { x: 0, ys: [1, 2] });
});

test("chartable: not text, out of order, too few rows, or a column of text", () => {
  assert.equal(chartable(["name", "n"], [["a", 1], ["b", 2], ["c", 3]]), null);
  assert.equal(chartable(["m", "n"], [[3, 1], [2, 2], [1, 3]]), null);
  assert.equal(chartable(["m", "n"], [[1, 1], [2, 2]]), null);
  assert.equal(chartable(["m", "n", "s"], [[1, 1, "x"], [2, 2, "y"], [3, 3, "z"]]), null);
});

test("chartOf: a text column and numbers, bars; numbers by numbers in order, lines", async () => {
  const { chartOf } = await import("../js/sql/chart.js");
  assert.deepEqual(chartOf(["cuisine", "cafes"], [["pizza", 9], ["thai", 4]]), { kind: "bar", x: 0, ys: [1], color: -1, label: -1 });
  assert.deepEqual(chartOf(["area", "cafes", "shops"], [["a", 1, 2], [null, 3, null]]), { kind: "bar", x: 0, ys: [1, 2], color: -1, label: -1 });
  assert.equal(chartOf(["m", "pct"], [[50, 8], [100, 22], [150, 38]]).kind, "line");
  // (A row's color and label: a bar's, with one number column.)
  assert.deepEqual(chartOf(["run", "n", "color", "label"], [["easy", 9, "green", "9 runs"], ["hard", 4, "black", "4"]]), { kind: "bar", x: 0, ys: [1], color: 2, label: 3 });
  // Not bars: one row, a column of text past the first, a shape, more than four numbers.
  assert.equal(chartOf(["name", "n"], [["a", 1]]), null);
  assert.equal(chartOf(["name", "n", "town"], [["a", 1, "x"], ["b", 2, "y"]]), null);
  assert.equal(chartOf(["b", "lon", "lat"], [["King", -80.5, 43.4], ["Queen", -80.4, 43.5]]), null);
  assert.equal(chartOf(["name", "n", "shape"], [["a", 1, '{"type":"Point"}'], ["b", 2, null]]), null);
  assert.equal(chartOf(["k", "a", "b", "c", "d", "e"], [["x", 1, 1, 1, 1, 1], ["y", 2, 2, 2, 2, 2]]), null);
});

test("chartOf: a chart column says which, 'none' or 'bar'", async () => {
  const { chartOf } = await import("../js/sql/chart.js");
  assert.equal(chartOf(["cuisine", "cafes", "chart"], [["pizza", 9, "none"], ["thai", 4, "none"]]), null);
  assert.equal(chartOf(["m", "pct", "chart"], [[50, 8, "none"], [100, 22, "none"], [150, 38, "none"]]), null);
  assert.deepEqual(chartOf(["m", "homes", "chart"], [[50, 8, "bar"], [100, 22, "bar"], [150, 38, "bar"]]), { kind: "bar", x: 0, ys: [1], color: -1, label: -1 });
  assert.equal(chartOf(["cuisine", "cafes", "chart"], [["pizza", 9, "line"], ["thai", 4, "line"]]).kind, "bar");
});
