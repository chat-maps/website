import { test } from "node:test";
import assert from "node:assert/strict";
import { chartable } from "../js/sqlpage/chart.js";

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
