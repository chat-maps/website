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

test("lines that join: no dot for a short one; of short ones alone, one dot till they're seen together", () => {
  const line = (...xs) => ({ type: "LineString", coordinates: xs.map((x) => [x, 43]) });
  const long = line(-81, -80.5, -80), bridge = line(-80, -79.9999), siding = line(-80.5, -80.4999), alone = line(-70, -69.9999);
  const zooms = (...gs) => tinyDots(fc(...gs)).features.filter((d) => d.properties._z > 8).map((d) => d.properties.row);
  assert.deepEqual(zooms(long, bridge, siding, alone), [3], "at its end, or along it");
  assert.deepEqual(zooms(bridge, siding, long), [], "whichever's first");
  // Three in a row, joined by the middle one: the longest's, up to a zoom told by all three.
  const [a, b, c] = [line(-60, -59.9999), line(-59.9999, -59.9997), line(-59.9997, -59.9996)];
  const [d, ...more] = tinyDots(fc(a, c, b)).features;
  assert.deepEqual([d.properties.row, more.length], [2, 0]);
  assert.ok(Math.abs(d.properties._z - tinyDots(fc(line(-60, -59.9996))).features[0].properties._z) < 1e-6);
  // Of another colour: a dot, as it's something else.
  const two = fc(long, bridge);
  two.features[1].properties._colour = "#0f0";
  assert.deepEqual(tinyDots(two).features.filter((d) => d.properties._z > 8).map((d) => d.properties.row), [1]);
});
