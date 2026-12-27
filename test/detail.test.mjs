// SPDX-License-Identifier: AGPL-3.0-only
// A big layer's shapes, sent to the map with the detail the zoom can show (js/pages/detail.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BIG, manyCorners, shapeAt, firstZoom, inDetail, sentDetail, moreDetail, addDetail, inBatches } from "../js/pages/detail.js";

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

// 60 areas a degree apart, a point and one with no shape.
const layer = () => {
  const f = (id, geometry) => ({ type: "Feature", properties: { "@type": "way", "@id": id }, geometry });
  const features = Array.from({ length: 60 }, (_, i) => f(i, { type: "Polygon", coordinates: [wobbly(5 + (i % 10), 47 + Math.floor(i / 10), 0.3)] }));
  return { type: "FeatureCollection", features: [...features, f(60, { type: "Point", coordinates: [10, 50] }), f(61, null)] };
};
const cornersOf = (g) => g.coordinates[0].length;

test("detail: a big layer: all its features, in order and numbered, as they were but for their shapes", () => {
  const fc = layer();
  assert.ok(manyCorners(fc) && 60 * 2001 > BIG);
  assert.ok(!manyCorners({ features: fc.features.slice(0, 40) }));
  const out = inDetail(fc, firstZoom(fc));
  assert.deepEqual(out.features.map((x) => x.properties), fc.features.map((x) => x.properties));
  assert.deepEqual(out.features.map((x) => x.id), fc.features.map((_, i) => i));
  assert.ok(cornersOf(out.features[0].geometry) < 500);
  assert.equal(cornersOf(fc.features[0].geometry), 2001);
  // (10 degrees across: about zoom 6 on a screen, and two more.)
  assert.equal(firstZoom(fc), 8);
  assert.ok(firstZoom({ features: [] }) >= 0);
});

test("detail: zoomed in, only the shapes round the view that need more, once", () => {
  const fc = layer(), zoom = firstZoom(fc), first = inDetail(fc, zoom), sent = sentDetail(fc, zoom);
  const view = [9.9, 49.9, 10.1, 50.1]; // (inside 35's: at 10, 50)
  assert.deepEqual(moreDetail(fc, sent, view, zoom), []); // (enough as it is)
  const more = moreDetail(fc, sent, view, 10.5);
  assert.deepEqual(more.map((u) => u.id), [35]);
  assert.ok(cornersOf(more[0].newGeometry) > cornersOf(first.features[35].geometry));
  assert.deepEqual(moreDetail(fc, sent, view, 11), []); // (some to spare)
  assert.deepEqual(moreDetail(fc, sent, view, 6), []); // zoomed out
  assert.deepEqual(moreDetail(fc, sent, [10.5, 49.9, 10.7, 50.1], 10.5).map((u) => u.id), [36]); // panned: the next, half a view off
  assert.deepEqual(moreDetail(fc, sent, view, 14).map((u) => [u.id, u.newGeometry]), [[35, fc.features[35].geometry]]); // all of it
  assert.deepEqual(moreDetail(fc, sent, view, 18), []);
  // The same view, the other way round the world.
  assert.deepEqual(moreDetail(fc, sent, [12.9 - 360, 49.9, 13.1 - 360, 50.1], 10.5).map((u) => u.id), [38]);
  // What was sent first is as it was, whatever's been added (so it isn't sent again).
  assert.deepEqual(inDetail(fc, zoom), first);
});

test("detail: a whole shape come in place of a coarse outline is sent when it's in view", () => {
  const fc = layer(), zoom = firstZoom(fc), first = inDetail(fc, zoom), sent = sentDetail(fc, zoom);
  fc.features[35].geometry = { type: "Polygon", coordinates: [wobbly(10, 50, 0.31, 3000)] };
  fc.features[0].geometry = { type: "Polygon", coordinates: [wobbly(5, 47, 0.31, 3000)] };
  assert.deepEqual(moreDetail(fc, sent, [9.9, 49.9, 10.1, 50.1], 7).map((u) => u.id), [35]);
  assert.deepEqual(inDetail(fc, zoom).features[35], first.features[35]);
  assert.deepEqual(moreDetail(fc, sent, [4.9, 46.9, 5.1, 47.1], 7).map((u) => u.id), [0]);
});

test("detail: a shape come that isn't where it was drawn is sent for a view of either (#1220); one added is as the first were", () => {
  const fc = layer(), zoom = firstZoom(fc), sent = sentDetail((inDetail(fc, zoom), fc), zoom);
  fc.features[35].geometry = { type: "Polygon", coordinates: [wobbly(5.5, 47, 0.1, 3000)] }; // (from 10, 50)
  assert.deepEqual(moreDetail(fc, sent, [60, 60, 61, 61], 7), []);
  assert.deepEqual(moreDetail(fc, sent, [9.9, 49.9, 10.1, 50.1], 7).map((u) => u.id), [35]);
  assert.deepEqual(moreDetail(fc, sent, [9.9, 49.9, 10.1, 50.1], 7), []);
  const n = fc.features.length;
  fc.features.push({ ...fc.features[0], geometry: { type: "Polygon", coordinates: [wobbly(60, 60, 0.3, 3000)] } });
  assert.deepEqual(addDetail(fc, sent), [inDetail(fc, zoom).features[n]]);
  assert.deepEqual(moreDetail(fc, sent, [59.9, 59.9, 60.1, 60.1], 14).map((u) => [u.id, u.newGeometry]), [[n, fc.features[n].geometry]]);
});

test("detail: in batches: everything to send, once, in order, none far over the size; nothing, none", () => {
  const f = (id, n) => ({ id, geometry: { type: "LineString", coordinates: Array.from({ length: n }, (_, i) => [i, id]) } });
  const add = [f(1, 100000), f(2, 100000), f(3, 10)], update = [f(4, 60000), f(5, 400000), f(6, 5)].map((x) => ({ id: x.id, newGeometry: x.geometry }));
  const got = [...inBatches([9, 8], add, update)];
  assert.deepEqual(got.map((b) => [b.remove, b.add.map((x) => x.id), b.update.map((x) => x.id)]), [[[9, 8], [1], []], [[], [2, 3], []], [[], [], [4]], [[], [], [5]], [[], [], [6]]]);
  assert.deepEqual([...inBatches([], [], [])], []);
  assert.deepEqual([...inBatches([7], [], [])], [{ remove: [7], add: [], update: [] }]);
});
