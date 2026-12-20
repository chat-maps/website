// Relations' shapes from their members' (#646, js/goblin/assemble.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinRings, polygonOf, relationShape } from "../js/goblin/assemble.js";

test("assemble: ways joined into rings either way round, an inner in its outer", () => {
  const a = [[0, 0], [10, 0], [10, 10]], b = [[0, 0], [0, 10], [10, 10]]; // (b backwards)
  const rings = joinRings([a, b, [[20, 20], [21, 20]]]);
  assert.equal(rings.length, 1);
  assert.deepEqual(rings[0][0], rings[0][rings[0].length - 1]);
  const hole = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];
  const g = polygonOf(rings, [hole]);
  assert.equal(g.type, "Polygon");
  assert.equal(g.coordinates.length, 2);
});

test("assemble: a multipolygon, a route and a route_master from their members", () => {
  const ways = { 1: { type: "LineString", coordinates: [[0, 0], [10, 0], [10, 10]] }, 2: { type: "LineString", coordinates: [[10, 10], [0, 10], [0, 0]] }, 3: { type: "LineString", coordinates: [[0, 0], [5, 5]] } };
  const rels = { 9: { id: 9, tags: { type: "route" }, m: [["w", 3, ""], ["n", 7, "stop"]] } };
  const shapeOf = (t, id) => (t === "w" ? ways[id] : t === "r" ? rels[id] : t === "n" ? [1, 1] : null) || null;
  const mp = relationShape({ id: 5, tags: { type: "multipolygon" }, m: [["w", 1, "outer"], ["w", 2, "outer"], ["w", 4, "outer"]] }, shapeOf);
  assert.equal(mp.geometry.type, "Polygon");
  assert.equal(mp.missing, 1);
  const route = relationShape(rels[9], shapeOf);
  assert.deepEqual(route.geometry, ways[3]);
  const master = relationShape({ id: 10, tags: { type: "route_master" }, m: [["r", 9, ""]] }, shapeOf);
  assert.deepEqual(master.geometry, ways[3]);
});
