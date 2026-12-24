// SPDX-License-Identifier: AGPL-3.0-only
// A big layer's shapes, sent to the map with the detail the zoom can show (js/map/core/detail.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BIG, manyCorners, shapeAt, detailFor, inDetail } from "../js/map/core/detail.js";

const wobbly = (x, y, r, n = 2000) => Array.from({ length: n + 1 }, (_, i) => { const a = (2 * Math.PI * (i % n)) / n, k = r * (1 + 0.1 * Math.sin(a * 9) + 0.01 * Math.sin(a * 200)); return [x + k * Math.cos(a), y + k * Math.sin(a) * 0.64]; });
const px = (zoom) => (512 * 2 ** zoom) / 360;
const KX = Math.cos((50 * Math.PI) / 180);
// How far a corner is from a ring, in pixels at a zoom, near 50° north.
const farFrom = ([x, y], ring, zoom) => {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], dx = ring[i][0] - ax, dy = (ring[i][1] - ay) / KX, qx = x - ax, qy = (y - ay) / KX;
    const t = Math.max(0, Math.min(1, (qx * dx + qy * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(qx - t * dx, qy - t * dy));
  }
  return best * px(zoom);
};

test("detail: far fewer corners, none left out further than half a pixel; the shape itself unchanged", () => {
  const ring = wobbly(10, 50, 0.5), g = { type: "Polygon", coordinates: [ring] }, before = structuredClone(g);
  let was = 0;
  for (const zoom of [6, 9, 12]) {
    const [out] = shapeAt(g, zoom).coordinates;
    assert.ok(out.length > was && out.length < ring.length, `zoom ${zoom}: ${out.length}`);
    assert.deepEqual(out[0], out.at(-1));
    for (const p of ring) assert.ok(farFrom(p, out, zoom) < 0.5);
    was = out.length;
  }
  assert.deepEqual(g, before);
  assert.deepEqual(shapeAt(g, 24), g); // (zoomed right in: all of it)
});

test("detail: no feature is lost: a tiny area is its box, a line keeps its ends", () => {
  const tiny = { type: "MultiPolygon", coordinates: [[wobbly(10, 50, 1e-4)], [wobbly(10.0003, 50, 1e-4)]] };
  const box = shapeAt(tiny, 5);
  assert.equal(box.type, "Polygon");
  assert.equal(box.coordinates[0].length, 5);
  // Specks far apart: one of them, still an area.
  const specks = { type: "MultiPolygon", coordinates: [[wobbly(10, 50, 1e-4)], [wobbly(12, 50, 1e-4)]] };
  assert.ok(shapeAt(specks, 5).coordinates.every((p) => p[0].length >= 4));
  // A big one's holes and islands too small to see go.
  const holed = { type: "MultiPolygon", coordinates: [[wobbly(10, 50, 1), wobbly(10, 50, 1e-4)], [wobbly(12, 50, 1e-4)]] };
  const out = shapeAt(holed, 6);
  assert.equal(out.coordinates.length, 1);
  assert.equal(out.coordinates[0].length, 1);
  const line = { type: "LineString", coordinates: wobbly(10, 50, 0.5).slice(0, 900) }, l = shapeAt(line, 3).coordinates;
  assert.deepEqual([l[0], l.at(-1)], [line.coordinates[0], line.coordinates.at(-1)]);
  const point = { type: "Point", coordinates: [1, 2] };
  assert.equal(shapeAt(point, 5), point);
  assert.equal(shapeAt(null, 5), null);
});

test("detail: enough for a zoom, going up in few steps and never down", () => {
  assert.equal(detailFor(undefined, 5.4), 7);
  assert.equal(detailFor(7, 7), 7);
  assert.equal(detailFor(7, 2), 7); // (zoomed out: nothing to send)
  assert.equal(detailFor(7, 7.4), 11);
  assert.equal(detailFor(11, 11.2), Infinity);
  assert.equal(detailFor(7, 14), Infinity);
  assert.equal(detailFor(Infinity, 20), Infinity);
});

test("detail: a big layer: all its features, in order, as they were but for their shapes", () => {
  const f = (id, geometry) => ({ type: "Feature", properties: { "@id": id }, geometry });
  const features = Array.from({ length: 260 }, (_, i) => f(i, { type: "Polygon", coordinates: [wobbly(5 + (i % 10), 47 + Math.floor(i / 50), 0.3)] }));
  features.push(f(260, { type: "Point", coordinates: [10, 50] }), f(261, null));
  const fc = { type: "FeatureCollection", features };
  assert.ok(manyCorners(fc) && 260 * 2001 > BIG);
  assert.ok(!manyCorners({ features: features.slice(0, 200) }));
  const out = inDetail(fc, 7);
  assert.deepEqual(out.features.map((x) => x.properties), features.map((x) => x.properties));
  assert.ok(out.features[0].geometry.coordinates[0].length < 500);
  assert.equal(features[0].geometry.coordinates[0].length, 2001);
  assert.equal(inDetail(fc, Infinity), fc);
});
