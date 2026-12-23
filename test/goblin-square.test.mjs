import { test } from "node:test";
import assert from "node:assert/strict";
import { METRES } from "../js/goblin/codec.js";
import { fitRing, hausdorff, squareRing } from "../tools/goblin/square.mjs";
import { onGrid } from "../tools/goblin/grid.mjs";
import { areaGeometry } from "../js/gob/geometry.js";

// A ring from points in metres, turned `deg` about (lon0, lat0).
const ringOf = (pts, deg, lon0 = -80.52, lat0 = 43.47) => {
  const kx = METRES * Math.cos((lat0 * Math.PI) / 180), t = (deg * Math.PI) / 180;
  return pts.map(([x, y]) => [lon0 + (x * Math.cos(t) - y * Math.sin(t)) / kx, lat0 + (x * Math.sin(t) + y * Math.cos(t)) / METRES]);
};
const house = (deg) => ringOf([[0, 0], [5, 0], [10, 0], [10, 6], [0, 6], [0, 0]], deg);
const ell = (deg, lon0, lat0) => ringOf([[0, 0], [12, 0], [12, 5], [7, 5], [7, 9], [0, 9], [0, 0]], deg, lon0, lat0);
// A fit as before version 9: its first corner on the 1e-5° grid.
const metres = (ring) => { const kx = METRES * Math.cos((ring[0][1] * Math.PI) / 180); return ring.map(([lon, lat]) => [(lon - ring[0][0]) * kx, (lat - ring[0][1]) * METRES]); };

test("goblin square: a house fits, every corner a right angle, its first on the 1e-6° grid", () => {
  const f = fitRing(house(30));
  assert.deepEqual(f.sq, [30, 12, -20]);
  assert.equal(f.ring.length, 5);
  assert.deepEqual(f.ring[4], f.ring[0]);
  for (const v of f.ring[0]) assert.equal(Math.round(v * 1e6) / 1e6, v);
  assert.ok(f.err < 0.7, `${f.err}`);
  const m = metres(f.ring);
  for (let i = 0; i < 4; i++) {
    const a = m[i], b = m[i + 1], c = m[(i + 2) % 4];
    const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
    assert.ok(Math.abs(dot) < 1e-6, `corner ${i + 1}: ${dot}`);
  }
  // An L: six walls, four numbers.
  const l = fitRing(ell(12));
  assert.equal(l.sq[0], 12);
  assert.equal(l.sq.length, 5);
  assert.equal(l.ring.length, 7);
});

test("goblin square: the angle is the walls', 0 to 89", () => {
  assert.equal(fitRing(house(0)).sq[0], 0);
  assert.equal(fitRing(house(89)).sq[0], 89);
  assert.equal(fitRing(house(-10)).sq[0], 80);
  assert.equal(fitRing(house(135)).sq[0], 45);
  assert.equal(fitRing(house(90.3)).sq[0], 0);
});

test("goblin square: not a triangle, a circle, nor what's over 1 m off square", () => {
  assert.equal(fitRing(ringOf([[0, 0], [10, 0], [0, 10], [0, 0]], 0)), null);
  const circle = Array.from({ length: 33 }, (_, i) => [20 * Math.cos((i * Math.PI) / 16), 20 * Math.sin((i * Math.PI) / 16)]);
  assert.equal(fitRing(ringOf(circle, 0)), null);
  // A corner cut off 3 m along: square it isn't.
  assert.equal(fitRing(ringOf([[0, 0], [10, 0], [10, 3], [7, 6], [0, 6], [0, 0]], 20)), null);
  assert.ok(fitRing(ringOf([[0, 0], [10, 0], [10, 3], [7, 6], [0, 6], [0, 0]], 20), Infinity).err > 1);
});

test("goblin square: Hausdorff between outlines, not only corners", () => {
  const a = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const b = [[0, 0], [10, 0], [10, 10], [5, 12], [0, 10], [0, 0]];
  assert.ok(Math.abs(hausdorff(a, b) - 2) < 1e-9);
  assert.equal(hausdorff(a, b, 1), Infinity);
  // The same corners, crossed: none off the other's outline, but the middle of a diagonal 5 m.
  const bow = [[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]];
  assert.ok(Math.abs(hausdorff(a, bow) - 5) < 1e-9);
});

test("goblin square: every edge tried for the nearest (w1450023731, 0.6 m off square)", () => {
  // Searching from the last nearest edge, a nearer one found must not move where the rest are looked for.
  const ring = [[-80.54107, 43.69623], [-80.54095, 43.69614], [-80.54083, 43.69622], [-80.54099, 43.69633], [-80.5411, 43.69625], [-80.54107, 43.69623]];
  const f = fitRing(ring);
  assert.deepEqual(f.sq, [45, 35, -25]);
  assert.ok(f.err < 0.65, `${f.err}`);
});

test("goblin square: its corners from its numbers, to the bit (codec 9's, square.mjs fits them)", () => {
  const r = squareRing(-8052000, 4347000, 30, [12, -20]);
  const b = new Float64Array(1), u = new BigUint64Array(b.buffer);
  const bits = r.flat().map((v) => { b[0] = v; return u[0].toString(16); });
  assert.deepEqual(bits, ["c0542147ae147ae1", "4045bc28f5c28f5c", "c05421484a017cec", "4045bc2a7dc2aa58", "c054214a0c1ff6e7", "4045bc29048ece95", "c05421497032f4dc", "4045bc277c8eb399", "c0542147ae147ae1", "4045bc28f5c28f5c"]);
});

// The Egg Fountain, Waterloo (w182450369, issue #330): 3 m square, half a metre off with
// its first corner on the 1e-5° grid.
const fountain = [[-80.5433209, 43.4717544], [-80.5433049, 43.4717294], [-80.5432656, 43.4717426], [-80.5432815, 43.4717676], [-80.5433209, 43.4717544]];
test("goblin square: its first corner to 1e-6°, so a small ring is where it is (#330)", () => {
  const f = fitRing(fountain);
  assert.deepEqual(f.sq, [25, 6, -7]);
  const kx = METRES * Math.cos((fountain[0][1] * Math.PI) / 180), m = ([lon, lat]) => [lon * kx, lat * METRES];
  // Each of its corners within 10 cm of one of the fountain's.
  for (const c of f.ring.slice(0, 4)) {
    const near = Math.min(...fountain.slice(0, 4).map((o) => Math.hypot(m(c)[0] - m(o)[0], m(c)[1] - m(o)[1])));
    assert.ok(near < 0.1, `${c}: ${near} m`);
  }
  for (const v of f.ring[0]) assert.equal(Math.round(v * 1e6) / 1e6, v);
});

test("goblin grid: a square ring is left as it is", () => {
  const f = fitRing(house(30)), stats = { coarse: 0, fine: 0, square: 0 };
  const plain = [[-80.50001, 43.4], [-80.49, 43.4], [-80.49, 43.41003], [-80.50001, 43.4]];
  const [r] = onGrid([{ t: "r", id: 1, tags: {}, g: { type: "MultiPolygon", coordinates: [[f.ring], [plain]] }, sq: [f.sq, 0] }], stats);
  assert.deepEqual(r.g.coordinates[0][0], f.ring);
  assert.deepEqual(r.g.coordinates[1][0], [[-80.5, 43.4], [-80.49, 43.4], [-80.49, 43.41004], [-80.5, 43.4]]);
  assert.deepEqual(stats, { coarse: 1, fine: 0, square: 1 });
});

test("areaGeometry: which rings are one closed way (a building relation's, to square)", () => {
  const sq = (x0, y0, s) => new Float64Array([x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0]);
  const a = new Float64Array([5000, 0, 6000, 0, 6000, 1000]), b = new Float64Array([5000, 0, 5000, 1000, 6000, 1000]);
  const { geometry, whole } = areaGeometry([sq(0, 0, 1000), a, b], [sq(100, 100, 100)]);
  assert.equal(geometry.type, "MultiPolygon");
  // (Both 1000 x 1000: the closed one first, with the hole, then the one joined.)
  assert.deepEqual(whole, [true, true, false]);
});
