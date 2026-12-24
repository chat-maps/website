// Testing a city's thousands of buildings against its outline (issue #174):
// each outline is indexed once, and a building far from the outline is
// settled by one point, not by sampling it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clipToArea, featureInArea } from "../js/map/core/area.js";
import { containersOf } from "../js/map/plugins/within/index.js";

// A detailed outline: a circle of radius 1 round (0, 0), with 20,000 points.
const ring = (n, r = 1, [cx, cy] = [0, 0]) => {
  const pts = Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
  return [...pts, pts[0]];
};
const circle = { type: "Polygon", coordinates: [ring(20000)] };
const square = ([x, y], d = 0.001) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
// 20,000 buildings on a grid over the circle's box.
const spots = Array.from({ length: 20000 }, (_, i) => [-1 + (2 * (i % 141)) / 141, -1 + (2 * Math.floor(i / 141)) / 141]);
const feature = (geometry, properties = {}) => ({ type: "Feature", properties: { "@type": "way", "@id": Math.random(), ...properties }, geometry });

test("a city's buildings are clipped to its outline quickly", () => {
  const fc = { type: "FeatureCollection", features: spots.map((p) => feature(square(p))) };
  const t0 = performance.now();
  const kept = clipToArea(fc, [circle]).features;
  const ms = performance.now() - t0;
  // About π/4 of the grid is in the circle.
  assert.ok(Math.abs(kept.length / spots.length - Math.PI / 4) < 0.02, `${kept.length}`);
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`); // about 4 s with each building sampled
});

test("a building on the outline is still judged by its share inside", () => {
  assert.equal(featureInArea(feature(square([0.999, 0], 0.01)), [circle]), false); // mostly outside
  assert.equal(featureInArea(feature(square([0.99, 0], 0.0095)), [circle]), true); // mostly inside
});

test("a sliver of a building inside the area is in it", () => {
  // Too thin to sample: it used to be dropped.
  const sliver = { type: "Polygon", coordinates: [[[0.1, 0.1], [0.2, 0.1], [0.1, 0.1]]] };
  assert.equal(featureInArea(feature(sliver), [circle]), true);
});

test("unnamed things in a detailed park are found in it quickly", () => {
  const park = feature(circle, { name: "Big Park", leisure: "park" });
  const things = spots.slice(0, 5000).map((p) => feature({ type: "Point", coordinates: [p[0] * 0.5, p[1] * 0.5] }));
  const t0 = performance.now();
  const found = containersOf(things, [park]);
  const ms = performance.now() - t0;
  assert.equal(found.size, things.length);
  assert.equal(found.get(things[0]).name, "Big Park");
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`); // about 14 s with the park indexed per thing
});
