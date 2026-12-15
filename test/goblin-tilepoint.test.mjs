import { test } from "node:test";
import assert from "node:assert/strict";
import { tilePoint } from "../tools/goblin/tilepoint.mjs";
import { encodeTile, decodeTile } from "../js/goblin/codec.js";

// (tools/goblin-rs/src/tilepoint.rs has the same.)
test("a plain building's point: on the grid, inside, off its walls, in one z14 tile", () => {
  const house = [[-80.54107, 43.69623], [-80.54095, 43.69614], [-80.54083, 43.69622], [-80.54099, 43.69633], [-80.5411, 43.69625], [-80.54107, 43.69623]];
  assert.deepEqual(tilePoint(house, [-80.54097, 43.69623]), { p: [-80.54096, 43.69624], size: 5 });
  // 1.1 m wide: no point 0.75 m from both walls.
  assert.equal(tilePoint([[0, 0], [0.00001, 0], [0.00001, 0.001], [0, 0.001], [0, 0]], [0.000005, 0.0005]), null);
  // Across x = 0, a z14 tile edge.
  assert.equal(tilePoint([[-0.0002, 0], [0.0002, 0], [0.0002, 0.0002], [-0.0002, 0.0002], [-0.0002, 0]], [0, 0.0001]), null);
});

test("a label point on a wall: the nearest grid point around it that's off it", () => {
  // An L; its label point on its bottom wall (as rounded to the grid): the point two
  // units north is the first of those around it 0.75 m in.
  const l = [[0.01, 0.01], [0.0103, 0.01], [0.0103, 0.0101], [0.0101, 0.0101], [0.0101, 0.0103], [0.01, 0.0103], [0.01, 0.01]];
  assert.deepEqual(tilePoint(l, [0.01015, 0.010005]), { p: [0.01016, 0.01002], size: 6 });
});

test("codec version 6: a building found by its point keeps its point and size", () => {
  const recs = [
    { t: "w", id: 7, tags: { building: "house" }, p: [-80.54096, 43.69624], pt: 5 },
    { t: "w", id: 9, tags: { building: "yes" }, p: [-80.5, 43.5], b: [-80.501, 43.499, -80.499, 43.501] },
    { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
  ];
  assert.deepEqual(decodeTile(encodeTile(recs, 6), 6), recs);
  assert.deepEqual(decodeTile(encodeTile(recs, 6, { keysets: true }), 6), recs);
  // Version 5 has no such record: it says so, rather than drop the size.
  assert.throws(() => encodeTile(recs, 5), /version 6/);
});
