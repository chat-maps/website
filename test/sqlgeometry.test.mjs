import { test } from "node:test";
import assert from "node:assert/strict";
import { length, area, centroid, intersects, collect, hull, parse, roadLength, cover, distance, dwithin } from "../js/sql/geometry.js";

// A square 0.01° a side at the equator (~1.11 km), with a hole in its middle; a line
// through it, one beside it, and points in, on and out.
const sq = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const square = { type: "Polygon", coordinates: [sq(0, 0, 0.01)] };
const holed = { type: "Polygon", coordinates: [sq(0, 0, 0.01), sq(0.004, 0.004, 0.002)] };
const through = { type: "LineString", coordinates: [[-0.01, 0.005], [0.02, 0.005]] };
const beside = { type: "LineString", coordinates: [[0.02, 0], [0.02, 0.01]] };
const pt = (x, y) => ({ type: "Point", coordinates: [x, y] });

test("length: a line's metres, a polygon's rings', a point's none", () => {
  assert.ok(Math.abs(length({ type: "LineString", coordinates: [[0, 0], [0, 1]] }) - 111195) < 5);
  assert.ok(Math.abs(length(square) - 4 * 1111.95) < 2);
  assert.equal(length(pt(1, 2)), 0);
});

test("area: a polygon's, less its hole", () => {
  assert.ok(Math.abs(area(square) - 1111.95 ** 2) / area(square) < 0.001);
  assert.ok(Math.abs(area(holed) - area(square) * 0.96) / area(square) < 0.001);
  assert.equal(area(through), 0);
});

test("centroid: a square's middle, a line's middle, points' mean", () => {
  assert.deepEqual(centroid(square).coordinates, [0.005, 0.005]);
  assert.deepEqual(centroid(through).coordinates, [0.005, 0.005]);
  assert.deepEqual(centroid({ type: "MultiPoint", coordinates: [[0, 0], [2, 4]] }).coordinates, [1, 2]);
});

test("intersects: crossing, inside, touching, apart", () => {
  assert.equal(intersects(square, through), true);
  assert.equal(intersects(square, beside), false);
  assert.equal(intersects(square, pt(0.002, 0.002)), true);
  assert.equal(intersects(holed, pt(0.005, 0.005)), false); // (in the hole)
  assert.equal(intersects(square, pt(0.01, 0.005)), true); // (on its edge)
  assert.equal(intersects(pt(1, 1), pt(1, 1)), true);
  assert.equal(intersects(square, { type: "Polygon", coordinates: [sq(0.002, 0.002, 0.001)] }), true); // (wholly inside)
});

test("collect: one kind as its Multi-, kinds mixed as a collection", () => {
  assert.equal(collect([JSON.stringify(through), beside]).type, "MultiLineString");
  assert.equal(collect([square, holed]).coordinates.length, 2);
  assert.equal(collect([square, pt(0, 0)]).type, "GeometryCollection");
  assert.equal(collect([null, "nope"]), null);
  assert.equal(parse("not json"), null);
});

test("hull: the convex polygon round a shape's points, a line or a point when that's all", () => {
  // An L and a point inside it: its hull's the L's box but the notch's corner.
  const L = { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 0]]] };
  assert.deepEqual(hull(collect([L, pt(0.5, 0.5)])), hull(L));
  assert.deepEqual(hull(L), { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 1], [1, 2], [0, 2], [0, 0]]] });
  // Its area: the box's but the notch's corner, 7/8 of it (a small one: near flat).
  const small = (g) => ({ type: "Polygon", coordinates: g.coordinates.map((r) => r.map(([x, y]) => [x / 100, y / 100])) });
  const box = { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] };
  assert.ok(Math.abs(area(small(hull(L))) / area(small(box)) - 7 / 8) < 1e-3);
  // Points along a line (and the same twice), a line; one point, a point; none, null.
  assert.deepEqual(hull({ type: "MultiPoint", coordinates: [[0, 0], [1, 1], [2, 2], [1, 1]] }), { type: "LineString", coordinates: [[0, 0], [2, 2]] });
  assert.deepEqual(hull(pt(3, 4)), pt(3, 4));
  assert.equal(hull(null), null);
  // A hole's points are inside: the same as without it. Lines and points together.
  assert.deepEqual(hull(holed), hull(square));
  // (A point on its edge, through's east end on beside, isn't a corner: a triangle.)
  assert.deepEqual(hull(collect([JSON.stringify(through), beside])), { type: "Polygon", coordinates: [[[-0.01, 0.005], [0.02, 0], [0.02, 0.01], [-0.01, 0.005]]] });
});

test("roadLength: a divided stretch counted once, a road's next way not", () => {
  // 1 km east, as two ways end to end; then a 1 km divided stretch, carriageways ~20 m apart.
  const m = 1 / 111320, line = (y, x0, x1) => ({ type: "LineString", coordinates: [[x0 * m, y * m], [x1 * m, y * m]] });
  const km = length(line(0, 0, 1000)), near = (a, b) => Math.abs(a - b) < 2;
  assert.ok(near(roadLength(collect([line(0, 0, 500), line(0, 500, 1000)])), km));
  assert.ok(near(roadLength(collect([line(0, 1000, 2000), line(20, 2000, 1000)])), km));
  assert.ok(near(roadLength(collect([line(0, 0, 1000), line(0, 1000, 2000), line(20, 2000, 1000)])), 2 * km));
  // Two one-way ways drawn on one line, opposite ways: once.
  assert.ok(near(roadLength(collect([line(0, 0, 1000), line(0, 1000, 0)])), km));
  // Two streets of a name a block (100 m) apart: both count.
  assert.ok(near(roadLength(collect([line(0, 0, 1000), line(100, 0, 1000)])), 2 * km));
});

test("cover: a triangle's half of its box, every point inside it covered", () => {
  const tri = { type: "Polygon", coordinates: [[[0, 0], [16, 0], [0, 16], [0, 0]]] };
  const has = ([x, y]) => x >= 0 && y >= 0 && x + y <= 16;
  const c = cover(tri, [0, 0, 16, 16], has);
  assert.ok(c.cells > 128 && c.cells < 160, String(c.cells));
  for (let x = 0.25; x < 16; x += 0.5) for (let y = 0.25; x + y < 16; y += 0.5)
    assert.ok(c.boxes.some((b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]), `${x},${y}`);
});

test("cover: a cell an edge only clips the corner of is in it (#1064)", () => {
  const tri = { type: "Polygon", coordinates: [[[0, 16], [0, 10.95], [10.95, 0], [16, 0], [0, 16]]] };
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const inside = (ring) => ([x, y]) => {
    let odd = false;
    for (let i = 1; i < ring.length; i++) { const [a, b] = ring[i - 1], [c, d] = ring[i]; if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) odd = !odd; }
    return odd;
  };
  const shapes = [tri];
  for (let t = 0; t < 40; t++) {
    const ring = Array.from({ length: 9 }, (_, i) => { const r = 3 + 5 * rand(), a = (i / 9) * 2 * Math.PI; return [8 + r * Math.cos(a), 8 + r * Math.sin(a)]; });
    shapes.push({ type: "Polygon", coordinates: [[...ring, ring[0]]] });
  }
  for (const g of shapes) {
    const ring = g.coordinates[0], has = inside(ring), { boxes } = cover(g, [0, 0, 16, 16], has);
    for (let i = 1; i < ring.length; i++) for (let k = 0; k <= 2000; k++) {
      // (Points along each edge, a hair to either side: those inside.)
      const [a, b] = ring[i - 1], [c, d] = ring[i], x = a + ((c - a) * k) / 2000, y = b + ((d - b) * k) / 2000;
      for (const e of [-1e-4, 1e-4]) for (const f of [-1e-4, 1e-4])
        if (has([x + e, y + f])) assert.ok(boxes.some((q) => x + e >= q[0] && x + e <= q[2] && y + f >= q[1] && y + f <= q[3]), `${x + e},${y + f}`);
    }
  }
});

test("nearest: the k nearest, as a search of everything finds them, none past max", async () => {
  const { nearest } = await import("../js/sql/geometry.js");
  const dist = ([x1, y1], [x2, y2]) => Math.hypot(x2 - x1, y2 - y1) * 111195;
  // (A grid of points, a few hundred metres apart, some gone.)
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pts = [];
  for (let i = 0; i < 400; i++) pts.push({ id: i, p: [rand() * 0.2, rand() * 0.2] });
  // read(r): everything in the box around pt (more than the circle, as the tables give).
  for (let t = 0; t < 50; t++) {
    const pt = [rand() * 0.2, rand() * 0.2], k = 1 + (t % 4), max = [300, 1000, 2000, 5000][t % 4];
    const read = (r) => pts.filter(({ p }) => Math.abs(p[0] - pt[0]) * 111195 <= r && Math.abs(p[1] - pt[1]) * 111195 <= r);
    const all = pts.map((x) => ({ ...x, d: dist(pt, x.p) })).filter((x) => x.d <= max).sort((a, b) => a.d - b.d).slice(0, k);
    assert.deepEqual(nearest(pt, k, max, read, dist).rows.map((x) => x.id), all.map((x) => x.id));
  }
  // (Near one: the first circle, one read.)
  assert.equal(nearest([0, 0], 1, 2000, () => [{ p: [0.001, 0] }], dist).reads, 1);
});

test("byCells: what a box's read finds, each cell read once, the same rows", async () => {
  const { byCells } = await import("../js/sql/geometry.js");
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // (Some on the cells' edges, which are one cell's alone.)
  const all = Array.from({ length: 2000 }, (_, id) => ({ id, p: id % 50 ? [-80.6 + rnd() * 0.2, 43.4 + rnd() * 0.1] : [-80.5, 43.45] }));
  const inBox = (b) => all.filter((r) => r.p[0] >= b[0] && r.p[0] <= b[2] && r.p[1] >= b[1] && r.p[1] <= b[3]);
  let gets = 0;
  const read = byCells((b) => { gets++; return inBox(b); }, 0.01);
  for (let n = 0; n < 500; n++) {
    const x = -80.6 + rnd() * 0.2, y = 43.4 + rnd() * 0.1, r = rnd() * 0.03;
    const box = [x - r, y - r, x + r, y + r];
    assert.deepEqual(read(box).map((r) => r.id).sort((a, b) => a - b), inBox(box).map((r) => r.id));
  }
  // (500 reads, a cell each at most once: the area's 21 × 11 cells and its edges'.)
  assert.ok(gets <= 26 * 16, `${gets} reads`);
  // Past max rows kept, cells are read again, the same rows.
  let again = 0;
  const few = byCells((b) => { again++; return inBox(b); }, 0.01, new Map(), 10);
  const box = [-80.6, 43.4, -80.4, 43.5];
  assert.deepEqual(few(box).map((r) => r.id).sort((a, b) => a - b), inBox(box).map((r) => r.id));
  const first = again;
  few(box);
  assert.ok(again > first);
});

test("distance: to a line's or an area's nearest edge (#721), 0 where they meet", () => {
  // (0.001° at the equator: about 111 m.)
  assert.ok(Math.abs(distance(pt(0.025, 0.005), beside) - 556.6) < 1); // (beside the line, level with its middle)
  assert.ok(Math.abs(distance(pt(0.02, 0.012), beside) - 221.1) < 1); // (past its end: to the end)
  assert.ok(Math.abs(distance(square, beside) - 1113.2) < 1); // (line to area)
  assert.equal(distance(square, pt(0.005, 0.005)), 0); // (inside)
  assert.ok(Math.abs(distance(holed, pt(0.005, 0.005)) - 110.5) < 1); // (in the hole: to its edge)
  assert.equal(distance(square, through), 0);
  assert.equal(distance(pt(0, 0), { type: "MultiPoint", coordinates: [] }), null);
});

test("dwithin: a shape within metres of another", () => {
  assert.equal(dwithin(pt(0.025, 0.005), beside, 600), true);
  assert.equal(dwithin(pt(0.025, 0.005), beside, 500), false);
  assert.equal(dwithin(pt(1, 1), beside, 1000), false); // (far: by their boxes)
  assert.equal(dwithin(square, through, 0), true);
});

test("hull: in SQL, of a group's shapes (collect's) and of one", async () => {
  const { default: sqlite3InitModule } = await import("@sqlite.org/sqlite-wasm");
  globalThis.onmessage ??= null; // (reader.js, imported by tables.js's imports, is a worker)
  const { installTables } = await import("../js/sql/tables.js");
  const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
  const db = new sqlite3.oo1.DB(":memory:");
  installTables(sqlite3, db, () => ({ declined: true }), []);
  const pts = [[0, 0], [2, 0], [1, 1], [2, 2], [0, 2]].map(([x, y]) => `('${JSON.stringify(pt(x, y))}')`).join(", ");
  const got = JSON.parse(db.selectValue(`with s(shape) as (values ${pts}) select hull(collect(shape)) from s`));
  assert.deepEqual(got, { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] });
  assert.deepEqual(JSON.parse(db.selectValue(`select hull('${JSON.stringify(square)}')`)), square);
  assert.equal(db.selectValue("select hull(null)"), null);
});
