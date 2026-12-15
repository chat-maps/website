import { test } from "node:test";
import assert from "node:assert/strict";
import { buildingParts, partAt, outlineBuildings, withOutlines } from "../js/core/outlines.js";

// A vector tile (MVT) of one layer, "building": each feature a list of rings in tile units.
function tile(features, extent = 4096) {
  const out = [];
  const varint = (b, v) => { while (v >= 128) { b.push((v % 128) | 128); v = Math.floor(v / 128); } b.push(v); };
  const field = (b, n, bytes) => { varint(b, (n << 3) | 2); varint(b, bytes.length); b.push(...bytes); };
  const zz = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
  const layer = [];
  field(layer, 1, [...Buffer.from("building")]);
  for (const rings of features) {
    const cmds = [];
    let x = 0, y = 0;
    for (const r of rings) {
      cmds.push((1 << 3) | 1, zz(r[0][0] - x), zz(r[0][1] - y));
      [x, y] = r[0];
      // (Its last point, the first again, left to ClosePath, as MVT has it.)
      cmds.push(((r.length - 2) << 3) | 2);
      for (const p of r.slice(1, -1)) { cmds.push(zz(p[0] - x), zz(p[1] - y)); [x, y] = p; }
      cmds.push((1 << 3) | 7);
    }
    const f = [];
    varint(f, (3 << 3) | 0); varint(f, 3); // type: polygon
    const g = []; for (const c of cmds) varint(g, c);
    field(f, 4, g);
    field(layer, 2, f);
  }
  varint(layer, (5 << 3) | 0); varint(layer, extent);
  field(out, 3, layer);
  return new Uint8Array(out);
}

// Outer rings clockwise on screen (y down), holes the other way, as the tiles have them.
const square = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]];
const hole = (x, y, w) => [[x, y], [x, y + w], [x + w, y + w], [x + w, y], [x, y]];
const bytes = tile([
  [square(100, 100, 50), square(300, 100, 50)], // two buildings the tiles merged into one feature
  [square(1000, 1000, 400), hole(1100, 1100, 200)], // one round a courtyard
]);

test("a tile's buildings, one part each, merged features split", () => {
  const { extent, parts } = buildingParts(bytes);
  assert.equal(extent, 4096);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map((p) => p.area), [2500, 2500, 160000 - 40000]);
  assert.equal(partAt(parts, [125, 125]), parts[0]);
  assert.equal(partAt(parts, [325, 125]), parts[1]);
  assert.equal(partAt(parts, [1200, 1200]), null); // in the courtyard
  assert.equal(partAt(parts, [1050, 1050]), parts[2]);
});

// z14 tile 4575/5990 (Waterloo) and a point (tile units) as a lng/lat.
const TX = 4575, TY = 5990, K = 2 ** 14;
const at = (px, py) => [((TX + px / 4096) / K) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TY + py / 4096)) / K))) * 180) / Math.PI];
const fetchTile = (asked) => async (url) => { asked.push(url); return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer }; };
const building = (p, tags = { building: "yes" }) => ({ type: "Feature", properties: { ...tags, "@pt": 4 }, geometry: { type: "Point", coordinates: p } });

test("buildings found by their points get the tile's outline; one in no part stays a point", async () => {
  const fs = [building(at(125, 125)), building(at(1050, 1050)), building(at(2000, 2000))];
  const asked = [];
  const r = await outlineBuildings(fs, { fetch: fetchTile(asked), tiles: "t/{z}/{x}/{y}" });
  assert.deepEqual(asked, [`t/14/${TX}/${TY}`]);
  assert.deepEqual(r, { tiles: 1, bytes: bytes.length, left: 1 });
  assert.equal(fs[0].geometry.type, "Polygon");
  assert.equal(fs[0].geometry.coordinates[0].length, 5);
  const [w, n] = at(100, 100), [e, s] = at(150, 150);
  const xs = fs[0].geometry.coordinates[0].map((c) => c[0]), ys = fs[0].geometry.coordinates[0].map((c) => c[1]);
  assert.ok(Math.abs(Math.min(...xs) - w) < 1e-6 && Math.abs(Math.max(...xs) - e) < 1e-6);
  assert.ok(Math.abs(Math.min(...ys) - s) < 1e-6 && Math.abs(Math.max(...ys) - n) < 1e-6);
  assert.equal(fs[1].geometry.coordinates.length, 2); // its courtyard too
  assert.equal(fs[2].geometry.type, "Point");
});

test("past maxTiles, nothing is read: they stay points", async () => {
  const fc = { type: "FeatureCollection", features: [building(at(125, 125))], stats: { bytes: 7 } };
  const asked = [];
  await withOutlines(fc, { maxTiles: 0, fetch: fetchTile(asked), tiles: "t/{z}/{x}/{y}" });
  assert.deepEqual(asked, []);
  assert.equal(fc.features[0].geometry.type, "Point");
  assert.deepEqual(fc.stats, { bytes: 7, outlineTiles: 0, outlineBytes: 0, outlinesLeft: 1 });
});

test("buildings waiting for their outlines are dots their size", async () => {
  const { byZoom, buildingOr } = await import("../js/core/zoom.js");
  const r = buildingOr(byZoom((f) => 3 * f + 1.5));
  const at = (z, pt) => {
    const out = r[r.indexOf(z, 3) + 1];
    // ["case", ["has","@pt"], ["max", 0.75, ["*", k, ["^",2,["get","@pt"]]]], other]
    return pt === undefined ? out[3] : Math.max(out[2][1], out[2][2][1] * 2 ** pt);
  };
  assert.equal(at(13, undefined), 4.5);
  assert.ok(Math.abs(at(16, 4) - 0.4 * 16 / (55346 / 2 ** 16)) < 1e-9); // a 16 m house at z16: ~7.6 px
  assert.equal(at(10, 4), 0.75); // and at z10, the smallest dot
});
