import { test } from "node:test";
import assert from "node:assert/strict";
import { areaGeometry } from "../js/gob/geometry.js";

test("areaGeometry: which rings are one closed way (a building relation's, to square)", () => {
  const sq = (x0, y0, s) => new Float64Array([x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0]);
  const a = new Float64Array([5000, 0, 6000, 0, 6000, 1000]), b = new Float64Array([5000, 0, 5000, 1000, 6000, 1000]);
  const { geometry, whole } = areaGeometry([sq(0, 0, 1000), a, b], [sq(100, 100, 100)]);
  assert.equal(geometry.type, "MultiPolygon");
  // (Both 1000 x 1000: the closed one first, with the hole, then the one joined.)
  assert.deepEqual(whole, [true, true, false]);
});
