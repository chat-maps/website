// Boxes across 180° (#1315): west > east.
import { test } from "node:test";
import assert from "node:assert/strict";
import { crosses, boxParts, plainBox, boxWidth, unionBox, edgeLines } from "../js/shared/area.js";

const na = [172.11, 5.52, -10.03, 83.88];

test("a box across 180°: its halves, its width, and the globe's width where that's wanted", () => {
  assert.equal(crosses(na), true);
  assert.equal(crosses([-80, 43, -79, 44]), false);
  assert.equal(crosses([[1, 2, 3, 4], [5, 6, 7, 8]]), false, "a list of boxes isn't one");
  assert.deepEqual(boxParts(na), [[172.11, 5.52, 180, 83.88], [-180, 5.52, -10.03, 83.88]]);
  assert.deepEqual(boxParts([1, 2, 3, 4]), [[1, 2, 3, 4]]);
  assert.ok(Math.abs(boxWidth(na) - 177.86) < 1e-9);
  assert.deepEqual(plainBox(na), [-180, 5.52, 180, 83.88]);
  assert.deepEqual(plainBox([1, 2, 3, 4]), [1, 2, 3, 4]);
});

test("boxes joined on the circle: across 180° where that's smaller", () => {
  assert.deepEqual(unionBox([[1, 2, 3, 4], [5, 0, 7, 8]]), [1, 0, 7, 8], "as before");
  // Fiji's Viti and a box of Toronto: from Fiji east to Toronto.
  assert.deepEqual(unionBox([[174.42, -21.95, -178, -12.26], [-79.6, 43.6, -79.1, 43.9]]), [174.42, -21.95, -79.1, 43.9]);
  // North America and Europe: the gap left out is Asia's.
  assert.deepEqual(unionBox([na, [-31.5, 34.4, 69.9, 82.1]]), [172.11, 5.52, 69.9, 83.88]);
  // Round the globe: its width.
  assert.deepEqual(unionBox([na, [-20, 0, 175, 10]]), [-180, 0, 180, 83.88]);
});

test("an outline's edges, but those along 180° (#1342)", () => {
  // Fiji's two sides: its west's edge up 180°, and its east's down -180°.
  const west = [[178, -18], [180, -18], [180, -16], [178, -16], [178, -18]];
  const east = [[-180, -18], [-179, -18], [-179, -16], [-180, -16], [-180, -18]];
  assert.deepEqual(edgeLines({ type: "MultiPolygon", coordinates: [[west], [east]] }).coordinates, [
    [[178, -18], [180, -18]], [[180, -16], [178, -16], [178, -18]],
    [[-180, -18], [-179, -18], [-179, -16], [-180, -16]],
  ]);
  const sq = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  assert.deepEqual(edgeLines({ type: "Polygon", coordinates: [sq] }).coordinates, [sq], "all of one away from it");
});
