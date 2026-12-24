import { test } from "node:test";
import assert from "node:assert/strict";
import { intersects, prepared, intersectsPrepared } from "../js/sql/geometry.js";

// A seeded random: the same shapes each run.
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pt = (s = 10) => [+(rnd() * s).toFixed(2), +(rnd() * s).toFixed(2)];
const line = (n) => Array.from({ length: n }, () => pt());
const ring = (cx, cy, r, n) => { const c = Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI, d = r * (0.5 + rnd()); return [+(cx + d * Math.cos(a)).toFixed(2), +(cy + d * Math.sin(a)).toFixed(2)]; }); return [...c, c[0]]; };
const shape = () => {
  const k = Math.floor(rnd() * 7);
  if (k === 0) return { type: "Point", coordinates: pt() };
  if (k === 1) return { type: "MultiPoint", coordinates: [pt(), pt()] };
  if (k === 2) return { type: "LineString", coordinates: line(2 + Math.floor(rnd() * 5)) };
  if (k === 3) return { type: "MultiLineString", coordinates: [line(3), line(2)] };
  if (k === 4) return { type: "Polygon", coordinates: [ring(5, 5, 1 + rnd() * 4, 12), ring(5, 5, 0.4, 6)] };
  if (k === 5) return { type: "MultiPolygon", coordinates: [[ring(3, 3, 1 + rnd() * 2, 9)], [ring(7, 7, 1 + rnd() * 2, 9)]] };
  return { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: pt() }, { type: "LineString", coordinates: line(3) }] };
};

test("intersectsPrepared: intersects' answers, every kind of shape against every other", () => {
  let yes = 0;
  for (let i = 0; i < 300; i++) {
    const b = shape(), P = prepared(b);
    for (let j = 0; j < 30; j++) {
      const a = shape(), want = intersects(a, b);
      assert.equal(intersectsPrepared(a, P), want, JSON.stringify({ a, b }));
      yes += want;
    }
  }
  assert.ok(yes > 1000 && yes < 8000, String(yes));
});

test("intersectsPrepared: touching, a shared vertex, a shape inside a hole", () => {
  const sq = { type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]] };
  const P = prepared(sq);
  for (const a of [
    { type: "Point", coordinates: [2, 2] }, { type: "Point", coordinates: [0.5, 0.5] }, { type: "Point", coordinates: [4, 2] },
    { type: "LineString", coordinates: [[1.5, 1.5], [2.5, 2.5]] }, { type: "LineString", coordinates: [[5, 0], [4, 0]] },
    { type: "LineString", coordinates: [[-1, 2], [5, 2]] }, { type: "Polygon", coordinates: [[[-1, -1], [5, -1], [5, 5], [-1, 5], [-1, -1]]] },
  ]) assert.equal(intersectsPrepared(a, P), intersects(a, sq), JSON.stringify(a));
});
