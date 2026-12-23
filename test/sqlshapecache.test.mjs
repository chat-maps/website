// SPDX-License-Identifier: AGPL-3.0-only
// within(n.geom, w.shape) in a join (js/sql/tables.js circleOf): each inner row's shape
// prepared once and kept, not again for every outer row (Ohio's golf courses: 774 of
// them, 12 nodes, 1.7 s -> 70 ms), and a small outline's test as right as a big one's.
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { circleOf } = await import("../js/sql/tables.js");

const square = (x, y, d) => JSON.stringify({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });

test("a join's 800 shapes, asked again row by row: prepared once each", () => {
  const shapes = Array.from({ length: 800 }, (_, i) => square(-84 + i * 0.01, 40, 0.005));
  const first = shapes.map((s) => circleOf(s));
  const again = shapes.map((s) => circleOf(s));
  assert.ok(first.every((o, i) => o === again[i]), "the same prepared outline, not made again");
  assert.equal(first[3].has([-84 + 0.03 + 0.0025, 40.0025]), true);
  assert.equal(first[3].has([-84 + 0.03 + 0.0075, 40.0025]), false);
});

test("a small outline (few bands) and a big one (512): the same answers", () => {
  // (A ring of 4 edges, and the same square with 4,000 points along its sides.)
  const pts = [];
  for (let i = 0; i < 1000; i++) pts.push([i / 1000, 0]);
  for (let i = 0; i < 1000; i++) pts.push([1, i / 1000]);
  for (let i = 0; i < 1000; i++) pts.push([1 - i / 1000, 1]);
  for (let i = 0; i < 1000; i++) pts.push([0, 1 - i / 1000]);
  pts.push([0, 0]);
  const small = circleOf(square(0, 0, 1)), big = circleOf(JSON.stringify({ type: "Polygon", coordinates: [pts] }));
  for (let k = 0; k < 2000; k++) {
    const p = [((k * 7919) % 1300) / 1000 - 0.15, ((k * 104729) % 1300) / 1000 - 0.15];
    assert.equal(small.has(p), big.has(p), JSON.stringify(p));
  }
});
