// #900: a way's points past the map's north edge, at the GOB's south edge, back at the north's
// (js/gob/tile.js northEdge, as goblin-rs tile.rs north_edge).
import test from "node:test";
import assert from "node:assert/strict";
import { northEdge } from "../js/gob/tile.js";

const lo = -2147483648, hi = 2147483647;
test("a run at the south edge next to a point in the north goes to the north edge", () => {
  assert.deepEqual([...northEdge(Float64Array.from([0, 2e9, 1, lo, 2, lo, 3, 2.1e9]))], [0, 2e9, 1, hi, 2, hi, 3, 2.1e9]);
  assert.deepEqual([...northEdge(Float64Array.from([0, lo, 1, 2e9]))], [0, hi, 1, 2e9]);
});
test("Antarctica's points at the south edge stay there", () => {
  assert.deepEqual([...northEdge(Float64Array.from([0, lo, 1, -2e9, 2, lo]))], [0, lo, 1, -2e9, 2, lo]);
});
