// Walking over the basemap's Protomaps tiles (issues #117, #180): reading
// vector tiles, which of their lines are walkable, and joining what the tiles
// cut apart (T-junctions without their point, crossings, tile edges).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTile, geometryLines } from "../js/core/mvt.js";
import { walkable, tilesOver, clipToTile, tileWalkways, TILE_GRAPH } from "../js/core/tileways.js";
import { buildGraph, distancesFrom, walkTo } from "../js/core/routing.js";
import { tileStreets, nearStreets } from "../js/core/streets.js";

// ---- a small vector tile encoder, to make tiles to read ----
const varint = (n, out) => { while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); return out; };
const field = (f, wire, out) => varint(f * 8 + wire, out);
const bytes = (f, b, out) => { field(f, 2, out); varint(b.length, out); out.push(...b); return out; };
const str = (s) => [...new TextEncoder().encode(s)];
const packed = (f, xs, out) => bytes(f, xs.reduce((o, x) => varint(x, o), []), out);
const zz = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
// lines: [[x, y], ...] each, in tile units.
const lineCmds = (lines) => {
  const out = [];
  let x = 0, y = 0;
  for (const l of lines) {
    out.push((1 & 7) | (1 << 3), zz(l[0][0] - x), zz(l[0][1] - y));
    [x, y] = l[0];
    out.push((2 & 7) | ((l.length - 1) << 3));
    for (const [px, py] of l.slice(1)) { out.push(zz(px - x), zz(py - y)); [x, y] = [px, py]; }
  }
  return out;
};
// features: [{ props: {k: string|number}, lines, type? }]
function tile(name, features, extent = 4096) {
  const keys = [], values = [];
  const at = (arr, v) => { let i = arr.indexOf(v); if (i < 0) { i = arr.length; arr.push(v); } return i; };
  const layer = [];
  bytes(1, str(name), layer);
  for (const f of features) {
    const tags = Object.entries(f.props).flatMap(([k, v]) => [at(keys, k), at(values, v)]);
    const fb = [];
    packed(2, tags, fb);
    field(3, 0, fb); varint(f.type ?? 2, fb);
    packed(4, lineCmds(f.lines), fb);
    bytes(2, fb, layer);
  }
  for (const k of keys) bytes(3, str(k), layer);
  for (const v of values) bytes(4, typeof v === "string" ? bytes(1, str(v), []) : (v < 0 ? field(6, 0, []).concat(varint(zz(v), [])) : field(5, 0, []).concat(varint(v, []))), layer);
  field(5, 0, layer); varint(extent, layer);
  return new Uint8Array(bytes(3, layer, []));
}

test("vector tiles: a layer's features, their properties and lines", () => {
  const t = tile("transportation", [
    { props: { class: "minor", layer: 1 }, lines: [[[0, 0], [100, 0], [100, 50]], [[10, 10], [20, 20]]] },
    { props: { class: "path", subclass: "footway" }, lines: [[[5, -3], [4096, 7]]] },
  ]);
  const { transportation } = decodeTile(t);
  assert.equal(transportation.extent, 4096);
  assert.deepEqual(transportation.features.map((f) => f.properties), [{ class: "minor", layer: 1 }, { class: "path", subclass: "footway" }]);
  assert.deepEqual(geometryLines(transportation.features[0].geometry), [[[0, 0], [100, 0], [100, 50]], [[10, 10], [20, 20]]]);
  assert.deepEqual(geometryLines(transportation.features[1].geometry), [[[5, -3], [4096, 7]]]);
  assert.deepEqual(decodeTile(t, ["water"]), {});
});

test("walkable: the tiles' paths and streets, as WALK_RULES has them", () => {
  // platform: a transit platform (Waterloo's Ion stops); sidewalk and crossing: footway=sidewalk, footway=crossing.
  const ok = [["minor_road", "residential"], ["minor_road", "service"], ["minor_road", "track"], ["major_road", "primary"], ["major_road", "secondary_link"], ["other", "living_street"],
    ["path", "footway"], ["path", "sidewalk"], ["path", "crossing"], ["path", "steps"], ["path", "cycleway"], ["path", "pedestrian"], ["other", "platform"]];
  for (const [kind, kind_detail] of ok) assert.ok(walkable({ kind, kind_detail }), `${kind}/${kind_detail}`);
  const no = [["highway", "motorway"], ["highway", "trunk"], ["rail", "rail"], ["other", "busway"], ["path", "corridor"], ["aeroway", "taxiway"], ["ferry", "ferry"]];
  for (const [kind, kind_detail] of no) assert.ok(!walkable({ kind, kind_detail }), `${kind}/${kind_detail}`);
  assert.ok(!walkable({ kind: "minor_road", kind_detail: "service", access: "private" }));
  assert.ok(!walkable({ kind: "path", kind_detail: "footway", access: "no" }));
});

test("tiles over a box, and lines cut at a tile's edge", () => {
  // Kitchener's city hall is in 15/9057/11984 (14/4528/5992).
  assert.deepEqual(tilesOver([-80.4926, 43.4515, -80.4924, 43.4517]), [[9057, 11984]]);
  assert.deepEqual(tilesOver([-80.4926, 43.4515, -80.4924, 43.4517], 14), [[4528, 5992]]);
  assert.equal(tilesOver([-80.50, 43.44, -80.48, 43.46], 14).length, 4);
  // In, out (across the corner of the buffer) and back in: two pieces, each ending on the edge.
  assert.deepEqual(clipToTile([[10, 10], [-10, 10], [-10, 20], [10, 20]], 100), [[[10, 10], [0, 10]], [[0, 20], [10, 20]]]);
  assert.deepEqual(clipToTile([[-5, -5], [-1, -1]], 100), []);
});

test("a tile's walkable lines, in lng/lat, bridges and tunnels apart", () => {
  const t = tile("roads", [
    { props: { kind: "minor_road", kind_detail: "residential" }, lines: [[[0, 2048], [4096, 2048]]] },
    { props: { kind: "path", kind_detail: "footway", is_bridge: 1 }, lines: [[[2048, 0], [2048, 4096]]] },
    { props: { kind: "rail", kind_detail: "rail" }, lines: [[[0, 0], [4096, 4096]]] },
    { props: { kind: "path", kind_detail: "steps" }, lines: [[[100, 100], [200, 200]]] },
    { props: { kind: "path", kind_detail: "corridor", is_tunnel: 1 }, lines: [[[300, 300], [400, 400]]] },
    { props: { kind: "major_road", kind_detail: "secondary", is_tunnel: 1 }, lines: [[[500, 500], [600, 600]]] },
  ]);
  const fs = tileWalkways(t, 4528, 5992, 14);
  assert.deepEqual(fs.map((f) => [f.properties.kind_detail, f.properties._level]), [["residential", ""], ["footway", "bridge"], ["steps", ""], ["secondary", "tunnel"]]);
  const [w, y] = fs[0].geometry.coordinates[0];
  assert.ok(Math.abs(w - -80.5078) < 1e-3 && Math.abs(y - 43.4449) < 1e-3, `${w}, ${y}`);
});

// A street (west–east) and the paths that meet it, as tiles give them:
// coordinates in metres east and north of a point, made lng/lat.
const at = ([x, y]) => [-80.49 + x / 80800, 43.45 + y / 111195];
const line = (pts, level = "") => ({ type: "Feature", properties: { _level: level }, geometry: { type: "LineString", coordinates: pts.map(at) } });
const far = (graph, from, to) => walkTo(graph, distancesFrom(graph, at(from), { max: 5000, within: 5 }), { type: "Point", coordinates: at(to) }, { within: 5 })?.metres ?? Infinity;

test("joining a T-junction whose point the tiles dropped from the through street (#117)", () => {
  const street = line([[0, 0], [200, 0]]);
  const side = line([[100, 0.3], [100, 150]]); // stops 30 cm short of the street: no shared point
  assert.equal(far(buildGraph([street, side]), [0, 0], [100, 150]), Infinity);
  const d = far(buildGraph([street, side], TILE_GRAPH), [0, 0], [100, 150]);
  assert.ok(Math.abs(d - 250) < 2, `${d}`);
  // Farther than the join: left apart (a path that just ends near a road).
  assert.equal(far(buildGraph([street, line([[100, 5], [100, 150]])], TILE_GRAPH), [0, 0], [100, 150]), Infinity);
});

test("joining lines that cross with no point there, but not a bridge over a street (#117)", () => {
  const street = line([[0, 0], [200, 0]]);
  const across = line([[100, -100], [100, 100]]);
  assert.equal(far(buildGraph([street, across]), [0, 0], [100, 100]), Infinity);
  assert.ok(Math.abs(far(buildGraph([street, across], TILE_GRAPH), [0, 0], [100, 100]) - 200) < 1);
  const bridge = line([[100, -100], [100, 100]], "bridge");
  assert.equal(far(buildGraph([street, bridge], TILE_GRAPH), [0, 0], [100, 100]), Infinity);
});

test("joining a line cut in two at a tile's edge (#117)", () => {
  // The two halves end at the edge a little apart (each tile's own rounding).
  const a = line([[0, 0], [100, 0]]), b = line([[100.2, 0.1], [200, 0]]);
  assert.equal(far(buildGraph([a, b]), [0, 0], [200, 0]), Infinity);
  assert.ok(Math.abs(far(buildGraph([a, b], TILE_GRAPH), [0, 0], [200, 0]) - 200) < 1);
});

test("joining a loop's end to its own line, where the tiles dropped the junction (#117)", () => {
  // A driveway from the street that loops back on itself: its end is on its own first stretch.
  const street = line([[0, -50], [0, 0], [0, 50]]);
  const loop = line([[0, 0], [100, 0], [100, 60], [50, 60], [50, 0.3]]);
  // Without the join it goes the long way round (30 + 50 + 60 + 100, then 50 up the street);
  // with it, straight down to the first stretch and along (30 + 50, then 50).
  assert.ok(Math.abs(far(buildGraph([street, loop]), [50, 30], [0, 50]) - 290) < 2);
  const d = far(buildGraph([street, loop], TILE_GRAPH), [50, 30], [0, 50]);
  assert.ok(Math.abs(d - 130) < 2, `${d}`);
});

test("joining a line that crosses itself with no point there (#117)", () => {
  const figure = line([[0, 0], [100, 0], [100, 100], [50, 100], [50, -100]]);
  assert.ok(Math.abs(far(buildGraph([figure]), [0, 0], [50, -100]) - 450) < 1);
  assert.ok(Math.abs(far(buildGraph([figure], TILE_GRAPH), [0, 0], [50, -100]) - 150) < 1);
});

test("tileStreets: named streets, not paths, tracks or unnamed ways (issue #129)", () => {
  const t = tile("roads", [
    { props: { name: "King Street West", kind: "major_road", kind_detail: "secondary" }, lines: [[[0, 2048], [4096, 2048]]] },
    { props: { name: "Iron Horse Trail", kind: "path", kind_detail: "path" }, lines: [[[2048, 0], [2048, 4096]]] },
    { props: { name: "Farm Lane", kind: "minor_road", kind_detail: "track" }, lines: [[[0, 100], [4096, 100]]] },
    { props: { kind: "minor_road", kind_detail: "residential" }, lines: [[[0, 0], [4096, 4096]]] },
  ]);
  const fs = tileStreets(t, 0, 0, 0);
  assert.deepEqual(fs.map((f) => f.properties.name), ["King Street West"]);
  assert.deepEqual(fs[0].geometry.coordinates, [[-180, 0], [180, 0]]);
});

test("nearStreets: the nearest street, and a cross street that meets it close by (issue #129)", () => {
  const st = (name, pts) => ({ type: "Feature", properties: { name }, geometry: { type: "LineString", coordinates: pts.map(at) } });
  const king = st("King Street West", [[-500, 0], [500, 0]]);
  const weber = st("Weber Street", [[40, -400], [40, 400]]); // crosses King 40 m east
  const water = st("Water Street", [[-500, 90], [500, 90]]); // parallel, 90 m north: never meets King
  const far = st("Fairway Road", [[-500, 900], [500, 900]]);
  assert.equal(nearStreets(at([0, 10]), [king, weber, water, far]), "near King Street West & Weber Street");
  assert.equal(nearStreets(at([0, 10]), [king, water, far]), "near King Street West");
  assert.equal(nearStreets(at([0, 600]), [king, weber, water, far]), "");
});
