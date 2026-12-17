// tools/goblin/simplify.mjs: a huge outline simplified, and its error measured (#383):
// every point of the outline within it of the simplified edge, and back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { simplified } from "../tools/goblin/simplify.mjs";
import { isBig } from "../tools/goblin/big.mjs";
import { edgeMetres, segmentMetres } from "../js/goblin/edge.js";

// A wobbly coastline round a point: a ring of n points, and an island or two.
const ring = (x, y, r, n, wobble) => {
  const out = [];
  for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n, d = r * (1 + wobble * Math.sin(a * 37) + wobble * 0.5 * Math.sin(a * 211)); out.push([Math.round((x + d * Math.cos(a) / Math.cos((y * Math.PI) / 180)) * 1e5) / 1e5, Math.round((y + d * Math.sin(a)) * 1e5) / 1e5]); }
  out.push(out[0]);
  return out;
};
const coast = { type: "MultiPolygon", coordinates: [[ring(-125, 50, 0.3, 4000, 0.02), ring(-125, 50, 0.05, 300, 0.1)], [ring(-124.4, 50.1, 0.02, 200, 0.05)]] };

test("simplified: small enough to keep beside its record, every point of the outline within its error of it", () => {
  assert.ok(isBig(coast));
  const { g, tol } = simplified(coast);
  assert.ok(!isBig(g), "not huge");
  assert.ok(tol >= 10 && tol < 2000, `error ${tol} m`);
  assert.equal(g.coordinates.length, 2);
  assert.equal(g.coordinates[0].length, 2, "its hole too");
  for (const poly of g.coordinates) for (const r of poly) {
    assert.ok(r.length >= 4);
    assert.deepEqual(r[0], r.at(-1), "closed");
    for (const [x, y] of r) assert.equal(Math.round(x * 1e5) / 1e5, x, "on the codec's grid");
  }
  // Both ways: the outline's points from the simplified edge, and the simplified edge's
  // (its segments' middles) from the outline.
  for (const poly of coast.coordinates) for (const r of poly) for (const p of r) assert.ok(edgeMetres(p, g) <= tol + 1e-6);
  for (const poly of g.coordinates) for (const r of poly) for (let i = 1; i < r.length; i++) {
    const m = [(r[i - 1][0] + r[i][0]) / 2, (r[i - 1][1] + r[i][1]) / 2];
    assert.ok(edgeMetres(m, coast) <= tol + 1);
  }
  assert.equal(simplified({ type: "LineString", coordinates: [[0, 0], [1, 1]] }), null);
});

test("edgeMetres: metres to the nearest edge, longitude scaled by latitude", () => {
  const sq = { type: "Polygon", coordinates: [[[0, 60], [1, 60], [1, 61], [0, 61], [0, 60]]] };
  assert.ok(Math.abs(edgeMetres([0.5, 60.5], sq) - 0.5 * 111320 * Math.cos((60.5 * Math.PI) / 180)) < 1);
  assert.ok(Math.abs(segmentMetres([0, 0.001], [-1, 0], [1, 0], 1) - 111.32) < 0.01);
});
