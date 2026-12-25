// The SQL page's table of many rows (js/sqlpage/rows.js, #1014): which rows it draws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsInView, OVER } from "../js/sqlpage/rows.js";

test("rowsInView: those in view and OVER either side, within the rows", () => {
  // (Rows 20 px tall, 100,000 of them.)
  assert.deepEqual(rowsInView(0, 600, 20, 100000), [0, 30 + OVER]);
  assert.deepEqual(rowsInView(20000, 20600, 20, 100000), [1000 - OVER, 1030 + OVER]);
  assert.deepEqual(rowsInView(10, 590, 20, 100000), [0, 30 + OVER]);
  // (At the end; past it; above the table, in view or not.)
  assert.deepEqual(rowsInView(1999400, 2000000, 20, 100000), [99970 - OVER, 100000]);
  assert.deepEqual(rowsInView(5e6, 5e6 + 600, 20, 100000), [100000 - OVER, 100000]);
  assert.deepEqual(rowsInView(-800, -200, 20, 100000), [0, OVER - 10]);
  // (Not measured, or none: the first few.)
  assert.deepEqual(rowsInView(0, 600, 0, 100000), [0, OVER]);
  assert.deepEqual(rowsInView(0, 600, 20, 0), [0, 0]);
});
