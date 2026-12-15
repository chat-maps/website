// Walking over the basemap's OpenFreeMap tiles (issue #117): reading vector
// tiles, which of their lines are walkable, and joining what the tiles cut
// apart (T-junctions without their point, crossings, tile edges).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTile, geometryLines } from "../js/core/mvt.js";
import { walkable, tilesOver, clipToTile, tileWalkways, tileShapes, readTiles, OFM_GRAPH } from "../js/core/ofmways.js";
import { buildSVG } from "../js/core/svg.js";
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
// features: [{ props: {k: string|number}, lines, type?, id? }]
function tile(name, features, extent = 4096) {
  const keys = [], values = [];
  const at = (arr, v) => { let i = arr.indexOf(v); if (i < 0) { i = arr.length; arr.push(v); } return i; };
  const layer = [];
  bytes(1, str(name), layer);
  for (const f of features) {
    const tags = Object.entries(f.props).flatMap(([k, v]) => [at(keys, k), at(values, v)]);
    const fb = [];
    if (f.id !== undefined) { field(1, 0, fb); varint(f.id, fb); }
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
  // platform: a footway that's a transit platform (Waterloo's Ion stops) is subclass platform in the tiles.
  for (const p of [{ class: "minor" }, { class: "service" }, { class: "track" }, { class: "primary" }, { class: "path", subclass: "footway" }, { class: "path", subclass: "steps" }, { class: "path", subclass: "cycleway" }, { class: "path", subclass: "platform" }, { class: "motorway", foot: "yes" }])
    assert.ok(walkable(p), JSON.stringify(p));
  for (const p of [{ class: "motorway" }, { class: "trunk" }, { class: "rail" }, { class: "busway" }, { class: "path", subclass: "corridor" }, { class: "minor", access: "no" }, { class: "path", subclass: "footway", foot: "no" }])
    assert.ok(!walkable(p), JSON.stringify(p));
});

test("tiles over a box, and lines cut at a tile's edge", () => {
  // Kitchener's city hall is in 14/4528/5992.
  assert.deepEqual(tilesOver([-80.4926, 43.4515, -80.4924, 43.4517]), [[4528, 5992]]);
  assert.equal(tilesOver([-80.50, 43.44, -80.48, 43.46]).length, 4);
  // In, out (across the corner of the buffer) and back in: two pieces, each ending on the edge.
  assert.deepEqual(clipToTile([[10, 10], [-10, 10], [-10, 20], [10, 20]], 100), [[[10, 10], [0, 10]], [[0, 20], [10, 20]]]);
  assert.deepEqual(clipToTile([[-5, -5], [-1, -1]], 100), []);
});

test("a tile's walkable lines, in lng/lat, levels apart", () => {
  const t = tile("transportation", [
    { props: { class: "minor" }, lines: [[[0, 2048], [4096, 2048]]] },
    { props: { class: "path", subclass: "footway", brunnel: "bridge", layer: 1 }, lines: [[[2048, 0], [2048, 4096]]] },
    { props: { class: "rail" }, lines: [[[0, 0], [4096, 4096]]] },
    // A layer but no bridge or tunnel (steps down to a station): on the ground's level, as OSM joins it there.
    { props: { class: "path", subclass: "steps", layer: -1 }, lines: [[[100, 100], [200, 200]]] },
    // A subway platform under the street (Christie station): its layer kept, though it's no tunnel.
    { props: { class: "path", subclass: "platform", layer: -1 }, lines: [[[300, 300], [400, 400]]] },
  ]);
  const fs = tileWalkways(t, 4528, 5992);
  assert.deepEqual(fs.map((f) => [f.properties.class, f.properties._level]), [["minor", ""], ["path", "bridge1"], ["path", ""], ["path", "-1"]]);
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
  const d = far(buildGraph([street, side], OFM_GRAPH), [0, 0], [100, 150]);
  assert.ok(Math.abs(d - 250) < 2, `${d}`);
  // Farther than the join: left apart (a path that just ends near a road).
  assert.equal(far(buildGraph([street, line([[100, 5], [100, 150]])], OFM_GRAPH), [0, 0], [100, 150]), Infinity);
});

test("joining lines that cross with no point there, but not a bridge over a street (#117)", () => {
  const street = line([[0, 0], [200, 0]]);
  const across = line([[100, -100], [100, 100]]);
  assert.equal(far(buildGraph([street, across]), [0, 0], [100, 100]), Infinity);
  assert.ok(Math.abs(far(buildGraph([street, across], OFM_GRAPH), [0, 0], [100, 100]) - 200) < 1);
  const bridge = line([[100, -100], [100, 100]], "bridge1");
  assert.equal(far(buildGraph([street, bridge], OFM_GRAPH), [0, 0], [100, 100]), Infinity);
});

test("joining a line cut in two at a tile's edge (#117)", () => {
  // The two halves end at the edge a little apart (each tile's own rounding).
  const a = line([[0, 0], [100, 0]]), b = line([[100.2, 0.1], [200, 0]]);
  assert.equal(far(buildGraph([a, b]), [0, 0], [200, 0]), Infinity);
  assert.ok(Math.abs(far(buildGraph([a, b], OFM_GRAPH), [0, 0], [200, 0]) - 200) < 1);
});

test("joining a loop's end to its own line, where the tiles dropped the junction (#117)", () => {
  // A driveway from the street that loops back on itself: its end is on its own first stretch.
  const street = line([[0, -50], [0, 0], [0, 50]]);
  const loop = line([[0, 0], [100, 0], [100, 60], [50, 60], [50, 0.3]]);
  // Without the join it goes the long way round (30 + 50 + 60 + 100, then 50 up the street);
  // with it, straight down to the first stretch and along (30 + 50, then 50).
  assert.ok(Math.abs(far(buildGraph([street, loop]), [50, 30], [0, 50]) - 290) < 2);
  const d = far(buildGraph([street, loop], OFM_GRAPH), [50, 30], [0, 50]);
  assert.ok(Math.abs(d - 130) < 2, `${d}`);
});

test("joining a line that crosses itself with no point there (#117)", () => {
  const figure = line([[0, 0], [100, 0], [100, 100], [50, 100], [50, -100]]);
  assert.ok(Math.abs(far(buildGraph([figure]), [0, 0], [50, -100]) - 450) < 1);
  assert.ok(Math.abs(far(buildGraph([figure], OFM_GRAPH), [0, 0], [50, -100]) - 150) < 1);
});

test("tileStreets: named streets, not paths or unnamed ways (issue #129)", () => {
  const t = tile("transportation_name", [
    { props: { name: "King Street West", class: "secondary" }, lines: [[[0, 2048], [4096, 2048]]] },
    { props: { name: "Iron Horse Trail", class: "path" }, lines: [[[2048, 0], [2048, 4096]]] },
    { props: { class: "minor" }, lines: [[[0, 0], [4096, 4096]]] },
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

test("vector tiles: features' ids", () => {
  const t = tile("water", [{ id: 399458962, props: { class: "lake" }, lines: [[[0, 0], [10, 0], [10, 10]]], type: 3 }, { props: {}, lines: [[[1, 1], [2, 2]]] }]);
  assert.deepEqual(decodeTile(t).water.features.map((f) => f.id), [399458962, undefined]);
});

// A z12 tile over Haliburton, x 1131 y 1476: a lake (by its ID, 22), another lake, a river.
const Z = 12, X = 1131, Y = 1476;
const lakeRing = [[100, 100], [2000, 100], [2000, 2000], [100, 2000], [100, 100]];
const lakes = tile("water", [
  { id: 22, props: { class: "lake" }, lines: [lakeRing], type: 3 },
  { id: 32, props: { class: "lake" }, lines: [[[3000, 3000], [3100, 3000], [3100, 3100], [3000, 3000]]], type: 3 },
]);
const lng = (px) => ((X + px / 4096) / 2 ** Z) * 360 - 180;
const lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y + py / 4096)) / 2 ** Z))) * 180) / Math.PI;

test("a tile's shapes of features by their IDs, in lng/lat: fills and outlines", () => {
  const s = tileShapes(lakes, X, Y, Z, (l) => (l === "water" ? new Set([22]) : null), { fills: ["water"], lines: ["water", "waterway"] });
  assert.deepEqual(s.fills, [lakeRing.map(([x, y]) => [lng(x), lat(y)])]);
  assert.deepEqual(s.outlines, s.fills);
  assert.deepEqual(s.lines, []);
  // No IDs wanted from the layer: none.
  assert.deepEqual(tileShapes(lakes, X, Y, Z, () => null, { fills: ["water"], lines: ["water"] }), { fills: [], outlines: [], lines: [] });
});

test("reading tiles at another zoom, a tile that fails passed over", async () => {
  const urls = [], failed = [];
  const fetch = async (url) => { urls.push(url); return url.includes("/1132/") ? new Response("", { status: 500 }) : new Response(lakes); };
  const box = [lng(10), lat(4000), lng(4096 + 10), lat(10)]; // tiles 1131 and 1132
  const got = [];
  await readTiles(box, (b, x, y) => got.push([x, y]), { fetch, tiles: "t/{z}/{x}/{y}", zoom: Z, onError: (x, y) => failed.push([x, y]) });
  assert.deepEqual(urls.sort(), ["t/12/1131/1476", "t/12/1132/1476"]);
  assert.deepEqual([got, failed], [[[1131, 1476]], [[1132, 1476]]]);
  await assert.rejects(readTiles(box, () => {}, { fetch, tiles: "t/{z}/{x}/{y}", zoom: Z }), /HTTP 500/);
});

test("the picture draws a lake as the map does: from the tiles, each clipped to its tile, not its outline or dot", () => {
  const style = { visible: true, color: "#2563eb", width: 2, fill: true };
  const coarse = { type: "Polygon", coordinates: [[[lng(100), lat(100)], [lng(2000), lat(100)], [lng(2000), lat(2000)], [lng(100), lat(100)]]] };
  const features = [
    // From zoom 11, by ID, its coarse outline before; from zoom 9, no outline (a dot before).
    { type: "Feature", properties: { "@type": "way", "@id": 2, "@tile": [22], "@wz": 11, _ov: true }, geometry: coarse },
    { type: "Feature", properties: { "@type": "way", "@id": 3, "@tile": [32], "@wz": 9, "@area": 1e4 }, geometry: { type: "Point", coordinates: [lng(3050), lat(3050)] } },
  ];
  const bounds = [lng(0), lat(4096), lng(4096), lat(0)];
  const opts = { title: "lakes", bounds, width: 512, height: 512, legend: false, layers: [{ id: "L1", label: "lakes", style, geojson: { type: "FeatureCollection", features } }] };
  const ids = new Set([22, 32]);
  const shapes = tileShapes(lakes, X, Y, Z, (l) => (l === "water" ? ids : null), { fills: ["water"], lines: ["water"] });
  const tiles = { L1: { z: Z, tiles: [{ x: X, y: Y, ...shapes }], failed: new Set() } };
  const svg = buildSVG({ ...opts, zoom: 12.5, tiles });
  // The tile's rectangle (the whole view here), and its shapes in it.
  assert.match(svg, /<clipPath id="vt-L1-12-1131-1476"><rect x="0" y="0" width="512" height="512"\/><\/clipPath>\n<g clip-path="url\(#vt-L1-12-1131-1476\)">\n<path d="M12\.5 12\.5L250 12\.5L250 250L12\.5 250L12\.5 12\.5ZM375 375L387\.5 375L387\.5 387\.5L375 375Z" fill="#2563eb"/);
  assert.equal((svg.match(/<path d="M12\.5 12\.5L250 12\.5L250 250L12\.5 250/g) || []).length, 2); // filled and outlined, once each
  // Not its coarse outline (three corners), nor the other's dot.
  assert.doesNotMatch(svg, /L250 250L12\.5 12\.5Z"/);
  assert.doesNotMatch(svg, /<circle/);
  // Below its zoom, as the map: the outline, and the other's dot; and a tile not read, the same.
  for (const s of [buildSVG({ ...opts, zoom: 8 }), buildSVG({ ...opts, zoom: 12.5, tiles: { L1: { ...tiles.L1, tiles: [], failed: new Set(["way/2", "way/3"]) } } })]) {
    assert.match(s, /L250 250L12\.5 12\.5Z"/);
    assert.match(s, /<circle/);
    assert.doesNotMatch(s, /clipPath id="vt-/);
  }
});
