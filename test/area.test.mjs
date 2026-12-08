import { test } from "node:test";
import assert from "node:assert/strict";
import { boxPolygon, unionBox, inArea, featureInArea, clipToArea, outsideArea, splitLine, insideOnly } from "../js/area.js";

const f = (geometry) => ({ type: "Feature", properties: {}, geometry });
// The area: a 10×10 square with a 2×2 hole in the middle.
const area = [{ type: "Polygon", coordinates: [boxPolygon([0, 0, 10, 10]).coordinates[0], boxPolygon([4, 4, 6, 6]).coordinates[0]] }];

test("boxes", () => {
  assert.deepEqual(unionBox([[0, 0, 1, 1], [-1, 0.5, 0.5, 3]]), [-1, 0, 1, 3]);
  assert.equal(boxPolygon([0, 0, 1, 1]).coordinates[0].length, 5);
});

test("points and holes", () => {
  assert.ok(inArea([1, 1], area));
  assert.ok(!inArea([5, 5], area), "in the hole");
  assert.ok(!inArea([11, 1], area));
  assert.ok(inArea([12, 1], [...area, { type: "MultiPolygon", coordinates: [boxPolygon([11, 0, 13, 2]).coordinates] }]));
});

test("lines count when any vertex is inside", () => {
  assert.ok(featureInArea(f({ type: "LineString", coordinates: [[-5, 1], [1, 1]] }), area));
  assert.ok(!featureInArea(f({ type: "LineString", coordinates: [[-5, 1], [-1, 1]] }), area));
});

test("polygons: inside, neighbours, and big ones covering part of the area", () => {
  const poly = (b) => f(boxPolygon(b));
  assert.ok(featureInArea(poly([1, 1, 3, 3]), area), "district inside");
  assert.ok(!featureInArea(poly([10, 0, 20, 10]), area), "neighbour sharing a border");
  assert.ok(!featureInArea(poly([9.9, 0, 20, 10]), area), "neighbour overlapping a sliver");
  assert.ok(featureInArea(poly([5, -50, 60, 50]), area), "big district taking in half the area");
});

test("clipToArea keeps the collection's other fields", () => {
  const fc = { type: "FeatureCollection", x: 1, features: [f({ type: "Point", coordinates: [1, 1] }), f({ type: "Point", coordinates: [20, 1] })] };
  const out = clipToArea(fc, area);
  assert.equal(out.x, 1);
  assert.equal(out.features.length, 1);
});

test("outsideArea is the world with the area's outlines cut out", () => {
  const two = [boxPolygon([0, 0, 1, 1]), { type: "MultiPolygon", coordinates: [boxPolygon([2, 2, 3, 3]).coordinates, boxPolygon([4, 4, 5, 5]).coordinates] }];
  const out = outsideArea(two);
  assert.equal(out.coordinates.length, 4);
  assert.ok(inArea([10, 10], [out]));
  assert.ok(!inArea([0.5, 0.5], [out]));
  assert.ok(!inArea([4.5, 4.5], [out]));
});

test("splitLine cuts a line where it crosses the area's outline, holes included", () => {
  assert.deepEqual(splitLine([[-5, 1], [5, 1]], area), { inside: [[[0, 1], [5, 1]]], outside: [[[-5, 1], [0, 1]]] });
  // Across the hole at 4..6.
  assert.deepEqual(splitLine([[2, 5], [8, 5]], area), { inside: [[[2, 5], [4, 5]], [[6, 5], [8, 5]]], outside: [[[4, 5], [6, 5]]] });
  assert.deepEqual(splitLine([[1, 1], [2, 2], [3, 1]], area), { inside: [[[1, 1], [2, 2], [3, 1]]], outside: [] });
});

test("clipToArea keeps a line's part outside the area as a separate _outside feature", () => {
  const line = { type: "Feature", properties: { name: "Route 7" }, geometry: { type: "LineString", coordinates: [[-5, 1], [5, 1]] } };
  const out = clipToArea({ type: "FeatureCollection", features: [line] }, area);
  assert.equal(out.features.length, 2);
  assert.deepEqual(out.features.map((x) => x.properties), [{ name: "Route 7" }, { name: "Route 7", _outside: true }]);
  assert.deepEqual(insideOnly(out).features[0].geometry, { type: "MultiLineString", coordinates: [[[0, 1], [5, 1]]] });
});
