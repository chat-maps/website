import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, stored, squareRing, METRES } from "../js/goblin/codec.js";
import { fitRing, hausdorff } from "../tools/goblin/square.mjs";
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
const coarse = (f) => ({ ...f, ring: squareRing(Math.round(f.ring[0][0] * 1e5), Math.round(f.ring[0][1] * 1e5), f.sq[0], f.sq.slice(1)) });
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

test("goblin square: its corners from its numbers, to the bit (as tools/goblin-rs square_ring)", () => {
  const r = squareRing(-8052000, 4347000, 30, [12, -20]);
  const b = new Float64Array(1), u = new BigUint64Array(b.buffer);
  const bits = r.flat().map((v) => { b[0] = v; return u[0].toString(16); });
  assert.deepEqual(bits, ["c0542147ae147ae1", "4045bc28f5c28f5c", "c05421484a017cec", "4045bc2a7dc2aa58", "c054214a0c1ff6e7", "4045bc29048ece95", "c05421497032f4dc", "4045bc277c8eb399", "c0542147ae147ae1", "4045bc28f5c28f5c"]);
});

test("goblin codec version 5: square rings read back as their corners, the rest as version 4", () => {
  const f = coarse(fitRing(house(30))), l = coarse(fitRing(ell(12)));
  const shed = [[-80.48002, 43.41002], [-80.48, 43.41002], [-80.48, 43.41004], [-80.48002, 43.41002]];
  const recs = [
    { t: "w", id: 1, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [f.ring] }, sq: [f.sq] },
    { t: "w", id: 2, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49002, 43.40996]] } },
    // A relation's: a square outer, a hole as it is, and a square second part.
    { t: "r", id: 3, tags: { building: "yes" }, g: { type: "MultiPolygon", coordinates: [[l.ring, shed], [f.ring]] }, sq: [l.sq, 0, f.sq], m: [["w", 9, "outer"]] },
    { t: "n", id: 4, tags: { amenity: "cafe" }, p: [-80.50002, 43.40004] },
  ];
  for (const keysets of [false, true]) {
    const back = decodeTile(encodeTile(recs, 5, { keysets }), 5);
    assert.deepEqual(back, recs.map((r) => stored(r, 5)));
    assert.equal(back[0].sq, undefined);
  }
  // A square ring costs its count, angle, first corner and k - 2 numbers.
  const one = (r) => encodeTile([r], 5).length;
  assert.ok(one(recs[0]) < one({ ...recs[0], sq: undefined }));
  // Before version 5, sq is left out and the corners are rounded as any.
  const v4 = decodeTile(encodeTile(recs, 4), 4);
  assert.deepEqual(v4[0].g.coordinates[0], f.ring.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]));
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

test("goblin codec version 9: a square ring's first corner to 1e-6°, read back as it was", () => {
  const f = fitRing(fountain), l = fitRing(ell(12, -80.520004, 43.470006));
  const recs = [
    { t: "w", id: 1, tags: { amenity: "fountain" }, g: { type: "Polygon", coordinates: [f.ring] }, sq: [f.sq] },
    { t: "w", id: 2, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49002, 43.40996]] } },
    { t: "r", id: 3, tags: { building: "yes" }, g: { type: "MultiPolygon", coordinates: [[l.ring], [f.ring]] }, sq: [l.sq, f.sq], m: [["w", 9, "outer"]] },
  ];
  assert.ok([f, l].every((x) => x.ring[0].some((v) => Math.round(v * 1e5) / 1e5 !== v)), "corners off the 1e-5° grid");
  for (const keysets of [false, true]) assert.deepEqual(decodeTile(encodeTile(recs, 9, { keysets }), 9), recs.map((r) => stored(r, 9)));
  // Two numbers more a ring than version 8, which can't have such a corner.
  assert.throws(() => encodeTile(recs, 8), /needs version 9/);
  const ok = coarse(fitRing(house(30))), one = (v) => encodeTile([{ ...recs[0], g: { type: "Polygon", coordinates: [ok.ring] }, sq: [ok.sq] }], v).length;
  assert.equal(one(9), one(8) + 2);
});

test("goblin codec: older versions' bytes are as they were", () => {
  const recs = [
    { t: "n", id: 1, tags: { amenity: "cafe" }, p: [-80.50002, 43.40004] },
    { t: "w", id: 3, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49002, 43.40996], [-80.48, 43.42]] } },
    { t: "w", id: 4, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[-80.48002, 43.41002], [-80.48, 43.41002], [-80.48, 43.41004], [-80.48002, 43.41002]]] } },
    { t: "w", id: 5, tags: { landuse: "grass" }, g: { type: "Polygon", coordinates: [[[-80.46, 43.4], [-80.45001, 43.4], [-80.45, 43.41], [-80.46, 43.4]]] } },
  ];
  // (encodeTile(recs, v) before version 5 was added)
  const before = {
    2: "0807616d656e6974790463616665076869676877617907666f6f74776179086275696c64696e6703796573076c616e6475736505677261737304010001010203010405010607040404040800082100002121210206020200010203a3d5d607c8e4910401030201040201040407cc0fc80fd40fd80f03cb0f040000040303a41fd30fce0f0002d00fcf0fcf0f",
    3: "000807616d656e6974790463616665076869676877617907666f6f74776179086275696c64696e6703796573076c616e647573650567726173730401000101020301040501060704040404000800081b00002121210206020200010203a3d5d607c8e4910401060201070201070407cc0fc80fd40fd80f03cb0f04000004a01fd70fce0f0002d00f",
    4: "020807616d656e6974790463616665076869676877617907666f6f74776179086275696c64696e6703796573076c616e647573650567726173730401000101020301040501060704040404000800081b00002121210206020200010203d1aaeb03a4f28802010e02010f02010d0407e607e407ea07ec0703cb0f02000002a01fd70fce0f0002d00f",
  };
  for (const v of [2, 3, 4]) {
    const bytes = Uint8Array.from(Buffer.from(before[v], "hex"));
    assert.deepEqual(encodeTile(recs, v), bytes);
    assert.deepEqual(decodeTile(bytes, v), recs.map((r) => stored(r, v)));
  }
});

test("goblin grid: a square ring is left as it is", () => {
  const f = fitRing(house(30)), stats = { coarse: 0, fine: 0, square: 0 };
  const plain = [[-80.50001, 43.4], [-80.49, 43.4], [-80.49, 43.41003], [-80.50001, 43.4]];
  const [r] = onGrid([{ t: "r", id: 1, tags: {}, g: { type: "MultiPolygon", coordinates: [[f.ring], [plain]] }, sq: [f.sq, 0] }], stats);
  assert.deepEqual(r.g.coordinates[0][0], f.ring);
  assert.deepEqual(r.g.coordinates[1][0], [[-80.5, 43.4], [-80.49, 43.4], [-80.49, 43.41004], [-80.5, 43.4]]);
  assert.deepEqual(stats, { coarse: 1, fine: 0, square: 1 });
});

test("goblin grid and codec: a building ring kept at ~1 m as not square (sq 1) stays off the grid", () => {
  const ring = [[-80.50001, 43.4], [-80.49, 43.4], [-80.49, 43.41003], [-80.50001, 43.4]];
  const stats = { coarse: 0, fine: 0, square: 0 };
  const rec = { t: "w", id: 1, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [ring] }, sq: [1] };
  const [r] = onGrid([rec], stats);
  assert.deepEqual(r.g.coordinates[0], ring);
  assert.deepEqual(stats, { coarse: 0, fine: 1, square: 0 });
  // Written as any line.
  assert.deepEqual(encodeTile([r], 5), encodeTile([{ ...r, sq: undefined }], 5));
  assert.deepEqual(decodeTile(encodeTile([r], 5), 5), [stored(r, 5)]);
});

test("areaGeometry: which rings are one closed way (a building relation's, to square)", () => {
  const sq = (x0, y0, s) => new Float64Array([x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0]);
  const a = new Float64Array([5000, 0, 6000, 0, 6000, 1000]), b = new Float64Array([5000, 0, 5000, 1000, 6000, 1000]);
  const { geometry, whole } = areaGeometry([sq(0, 0, 1000), a, b], [sq(100, 100, 100)]);
  assert.equal(geometry.type, "MultiPolygon");
  // (Both 1000 x 1000: the closed one first, with the hole, then the one joined.)
  assert.deepEqual(whole, [true, true, false]);
});
