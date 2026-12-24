// Points spread over an area's shape (js/map/core/scatter.js), and census blocks
// read as outlines, their people spread over them (js/map/plugins/census/). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { scatter, inside, seedOf } from "../js/map/core/scatter.js";
import { spreadBlock } from "../js/map/plugins/census/index.js";

// A square about `km` across at Victoria's latitude, with a square hole in the middle if asked.
const square = (km, hole = 0) => {
  const dx = km / 73.9, dy = km / 110.57, x = -123.36, y = 48.43;
  const ring = (fx, fy) => [[x - fx, y - fy], [x + fx, y - fy], [x + fx, y + fy], [x - fx, y + fy], [x - fx, y - fy]];
  return { type: "Polygon", coordinates: [ring(dx / 2, dy / 2), ...(hole ? [ring((dx * hole) / 2, (dy * hole) / 2)] : [])] };
};

test("scatter: inside the shape, spread over it, the same each time for the same seed", () => {
  const g = square(0.6);
  const a = scatter(g, { seed: 7 });
  assert.ok(a.length >= 20 && a.length <= 25, `one per ~120 m cell of 600 m square: ${a.length}`);
  assert.ok(a.every((p) => inside(p, g)));
  assert.deepEqual(scatter(g, { seed: 7 }), a, "seeded: nothing moves between reloads");
  assert.notDeepEqual(scatter(g, { seed: 8 }), a);
  // Spread: points in every quarter of the square.
  const [cx, cy] = [-123.36, 48.43];
  const quarters = new Set(a.map(([x, y]) => `${x > cx},${y > cy}`));
  assert.equal(quarters.size, 4);
});

test("scatter: not in holes; at most `max`; a shape too small for a cell is its fallback point", () => {
  const g = square(1, 0.5);
  const pts = scatter(g, { seed: 1, max: 1000 });
  assert.ok(pts.every((p) => inside(p, g)));
  assert.ok(!pts.some((p) => inside(p, square(0.5))), "none in the hole");
  assert.equal(scatter(square(3), { seed: 1 }).length, 40, "at most 40 by default");
  const tiny = square(0.01);
  assert.deepEqual(scatter(tiny, { seed: 1, fallback: [-123.36, 48.43] }).length, 1);
  assert.deepEqual(scatter(tiny, { seed: 1, spacing: 5000, fallback: [1, 2] }).length, 1);
  assert.deepEqual(scatter(null, { fallback: [1, 2] }), [[1, 2]]);
});

test("a census block read as its outline: a MultiPoint over its shape, its people and id as the points file has them; nobody, none", () => {
  const f = { geometry: square(0.6), properties: { id: "59170001001", pop: 900, dwellings: 300, households: 290, land_km2: 0.36, lon: -123.36, lat: 48.43 } };
  const b = spreadBlock(f);
  assert.equal(b.geometry.type, "MultiPoint");
  assert.ok(b.geometry.coordinates.length > 10);
  assert.equal(b.properties["@id"], "59170001001");
  assert.equal(b.properties.pop, 900);
  assert.equal(b.properties.lon, undefined, "the outline's own point and land aren't facts of a block's point");
  assert.deepEqual(spreadBlock(f).geometry, b.geometry, "the same points each time");
  assert.equal(spreadBlock({ ...f, properties: { ...f.properties, pop: 0 } }), null);
  assert.equal(seedOf("a"), seedOf("a"));
});
