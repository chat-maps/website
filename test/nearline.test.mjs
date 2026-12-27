import { test } from "node:test";
import assert from "node:assert/strict";
import { lineDistance, nearestLine } from "../js/map/core/nearline.js";

const line = (id, coordinates, more = {}) => ({ type: "Feature", properties: { "@id": id, ...more }, geometry: { type: "LineString", coordinates } });

test("the nearest line is found between its corners, of any of its parts", () => {
  const far = line(1, [[0, 1], [10, 1]]);
  const near = { ...line(2), geometry: { type: "MultiLineString", coordinates: [[[0, 5], [1, 5]], [[0, 0.1], [10, 0.1]]] } };
  assert.equal(nearestLine([near, far], [5, 0], 2), near);
  assert.equal(nearestLine([far], [5, 0], 0.5), null);
});

test("on a shared street the last is found; not parts outside the area, nor hidden ones", () => {
  const street = [[0, 0], [1, 0], [2, 1]];
  const a = line(1, street), b = line(2, street), out = line(3, street, { _outside: true }), hidden = line(4, street, { _hidden: true });
  assert.equal(nearestLine([a, b, out, hidden], [0.5, 0.01], 1), b);
});

test("distances are as on the map: a degree north is twice one east at 60°", () => {
  const g = line(1, [[0, 60], [10, 60]]).geometry;
  assert.ok(Math.abs(lineDistance(g, [5, 60.001], 1) - 0.002) < 1e-5);
  assert.equal(lineDistance(g, [5, 61], 1), Infinity);
  assert.equal(lineDistance({ type: "Point", coordinates: [5, 60] }, [5, 60], 1), Infinity);
});
