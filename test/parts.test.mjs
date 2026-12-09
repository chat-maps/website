import { test } from "node:test";
import assert from "node:assert/strict";
import { placeParts, nearestCells, simplifyShape, isBig, bboxOf } from "../js/core/parts.js";
import { geometryArea } from "../js/core/measure.js";

const box = (w, s, e, n) => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
const city = box(0, 0, 0.1, 0.1); // ~11 km square
const area = (type, id, props, g) => ({ type: "Feature", properties: { "@type": type, "@id": id, ...props }, geometry: g });
const point = (id, place, name, c) => ({ type: "Feature", properties: { "@type": "node", "@id": id, place, name }, geometry: { type: "Point", coordinates: c } });
// The city in a 2×2 and a 4×4 grid of admin areas, one level apart.
const grid = (n, level, id0) => Array.from({ length: n * n }, (_, i) => {
  const x = (i % n) * (0.1 / n), y = Math.floor(i / n) * (0.1 / n);
  return area("relation", id0 + i, { boundary: "administrative", admin_level: String(level), name: `L${level}-${i}` }, box(x, y, x + 0.1 / n, y + 0.1 / n));
});

test("big: over 30 MB of map data (Boston 35, Toronto 77), not Kitchener (16) or Vancouver (23)", () => {
  assert.equal(isBig(35e6), true);
  assert.equal(isBig(16e6), false);
  assert.equal(isBig(23e6), false);
});

test("of the admin levels that cover the place, the one with the most parts (neighbourhoods, not wards)", () => {
  const r = placeParts({ osm: "r1" }, city, 8, [...grid(2, 9, 100), ...grid(4, 10, 200)]);
  assert.equal(r.from, "admin 10");
  assert.equal(r.parts.length, 16);
  assert.equal(r.parts[0].osm, "r200");
  assert.equal(r.parts[0].approx, false);
  assert.deepEqual(r.parts[0].bbox, [0, 0, 0.025, 0.025]);
});

test("a level that covers only some of the place isn't offered; nor parts mostly outside it, nor levels above it", () => {
  const some = grid(4, 10, 200).slice(0, 6); // 6 of 16: under half
  const outside = area("relation", 9, { boundary: "administrative", admin_level: "9", name: "Next town" }, box(0.08, 0, 0.3, 0.1));
  const r = placeParts({ osm: "r1" }, city, 8, [...grid(2, 9, 100), ...some, outside, ...grid(2, 7, 300)]);
  assert.equal(r.from, "admin 9");
  assert.equal(r.parts.length, 4);
  assert.equal(placeParts({ osm: "r1" }, city, 8, [...some]), null);
});

test("place areas count where there are no admin parts (Boston's boundary=place suburbs)", () => {
  const suburbs = grid(2, 9, 100).map((f) => ({ ...f, properties: { "@type": "way", "@id": f.properties["@id"], place: "suburb", name: f.properties.name } }));
  const r = placeParts({ osm: "r1" }, city, 8, suburbs);
  assert.equal(r.from, "place suburb");
  assert.equal(r.parts[0].osm, "w100");
});

test("only points (Seattle): each gets the nearest part of the place, approximate; the biggest kind there are enough of", () => {
  const pts = [[0.025, 0.025], [0.075, 0.025], [0.025, 0.075], [0.075, 0.075]].map((c, i) => point(i + 1, "suburb", `S${i}`, c));
  const small = [point(9, "neighbourhood", "N", [0.05, 0.05])];
  const r = placeParts({ osm: "r1" }, city, 8, [...pts, ...small, point(10, "suburb", "Far away", [5, 5])]);
  assert.equal(r.from, "points suburb");
  assert.equal(r.parts.length, 4);
  assert.ok(r.parts.every((p) => p.approx));
  for (const p of r.parts) assert.ok(Math.abs(geometryArea(p.geometry) / geometryArea(city) - 0.25) < 0.01, p.name);
  assert.deepEqual(r.parts[0].bbox.map((v) => +v.toFixed(6)), [0, 0, 0.05, 0.05]);
  assert.equal(placeParts({ osm: "r1" }, city, 8, pts.slice(0, 3)), null); // too few
});

test("nearest cells split the place between the points, clipped to it", () => {
  const cells = nearestCells([[0.02, 0.05], [0.08, 0.05]], city);
  const [a, b] = cells.map(bboxOf);
  assert.deepEqual(a.map((v) => +v.toFixed(6)), [0, 0, 0.05, 0.1]);
  assert.deepEqual(b.map((v) => +v.toFixed(6)), [0.05, 0, 0.1, 0.1]);
});

test("a shape to save: simplified and rounded, still closed", () => {
  const wiggly = { type: "Polygon", coordinates: [[[0, 0], [0.05, 0.000001], [0.1, 0], [0.1, 0.1], [0, 0.1], [0, 0]]] };
  const s = simplifyShape(wiggly);
  assert.deepEqual(s.coordinates[0], [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1], [0, 0]]);
});
