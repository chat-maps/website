// The SQL map's dots for lines and areas too small to see zoomed out (js/sqlpage/tiny.js, #1284).
import { test } from "node:test";
import assert from "node:assert/strict";
import { tinyDots, PIXELS } from "../js/sqlpage/tiny.js";
import { metresPerPixel } from "../js/map/core/coarse.js";

const fc = (...gs) => ({ type: "FeatureCollection", features: gs.map((geometry, row) => ({ type: "Feature", properties: { row, _colour: "#f00" }, geometry })) });

test("a small line is a dot at its middle, up to the zoom it's PIXELS across from", () => {
  // (A dam, about 100 m east to west.)
  const dam = { type: "LineString", coordinates: [[-80.3368, 43.734], [-80.33556, 43.734]] };
  const [d] = tinyDots(fc(dam)).features;
  assert.deepEqual(d.geometry.coordinates, [(-80.3368 + -80.33556) / 2, 43.734]);
  assert.deepEqual([d.properties.row, d.properties._colour], [0, "#f00"]);
  const across = (z) => 100 / metresPerPixel(z, 43.734);
  assert.ok(Math.abs(across(d.properties._z) - PIXELS) < 0.1, `${across(d.properties._z)} px`);
});

test("points have none; a shape too big to need one has none", () => {
  const planet = { type: "Polygon", coordinates: [[[-170, -80], [170, -80], [170, 80], [-170, 80], [-170, -80]]] };
  assert.deepEqual(tinyDots(fc({ type: "Point", coordinates: [1, 2] }, { type: "MultiPoint", coordinates: [[1, 2]] }, planet)).features, []);
});

test("a collection's parts together; one with no extent a dot at every zoom", () => {
  const g = { type: "GeometryCollection", geometries: [{ type: "LineString", coordinates: [[0, 0], [0.001, 0]] }, { type: "Polygon", coordinates: [[[0.002, 0], [0.003, 0], [0.003, 0.001], [0.002, 0]]] }] };
  const same = { type: "LineString", coordinates: [[5, 5], [5, 5]] };
  const [a, b] = tinyDots(fc(g, same)).features;
  assert.deepEqual(a.geometry.coordinates, [0.0015, 0.0005]);
  assert.equal(b.properties._z, 24);
});
