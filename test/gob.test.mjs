// Unit tests for js/gob/. Run: npm test
// Live test against OpenPlanetData's planet file: GOB_LIVE=1 npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { ByteReader, unzigzag, isWide, crc32c, unsealChunk } from "../js/gob/bytes.js";
import { xFromLon, yFromLat, lonFromX, latFromY, tileBounds, columnFromX, rowFromY } from "../js/gob/mercator.js";
import { decodeTile } from "../js/gob/tile.js";
import { areaGeometry } from "../js/gob/geometry.js";
import { openGob, matchTags, httpSource, GobChangedError } from "../js/gob/index.js";

// ---- tiny encoder for test fixtures ----
class W {
  constructor() { this.b = []; }
  varint(v) {
    while (v >= 128) { this.b.push((v % 128) | 128); v = Math.floor(v / 128); }
    this.b.push(v);
    return this;
  }
  svarint(v) { return this.varint(v < 0 ? -2 * v - 1 : 2 * v); }
  u8(v) { this.b.push(v); return this; }
  str(s) {
    const u = new TextEncoder().encode(s);
    if (u.length < 128) this.b.push(u.length);
    else this.b.push((u.length & 0x7f) | 0x80, u.length >> 7);
    this.b.push(...u);
    return this;
  }
  bytes() { return new Uint8Array(this.b); }
}

test("varints and zigzag", () => {
  const w = new W().varint(0).varint(300).varint(2 ** 40 + 5).svarint(-1).svarint(123456789012).svarint(-987654321);
  const r = new ByteReader(w.bytes());
  assert.equal(r.varint(), 0);
  assert.equal(r.varint(), 300);
  assert.equal(r.varint(), 2 ** 40 + 5);
  assert.equal(r.svarint(), -1);
  assert.equal(r.svarint(), 123456789012);
  assert.equal(r.svarint(), -987654321);
  assert.equal(r.remaining, 0);
  assert.equal(unzigzag(3), -2);
});

test("isWide matches two's-complement range", () => {
  assert.equal(isWide(2047, 12), false);
  assert.equal(isWide(2048, 12), true);
  assert.equal(isWide(-2048, 12), false);
  assert.equal(isWide(-2049, 12), true);
  assert.equal(isWide(16383, 15), false);
  assert.equal(isWide(16384, 15), true);
});

test("crc32c check value", () => {
  assert.equal(crc32c(new TextEncoder().encode("123456789")), 0xe3069283);
  assert.equal(crc32c(new Uint8Array(0)), 0);
});

test("crc32c: the word-at-a-time CRC matches the bytewise one at every length and offset", () => {
  const bytewise = (b) => {
    let c = 0xffffffff;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const data = new Uint8Array(300);
  let s = 12345;
  for (let i = 0; i < data.length; i++) data[i] = (s = (s * 1103515245 + 12345) >>> 0) >>> 24;
  for (let off = 0; off < 9; off++) {
    for (let len = 0; len <= 70; len++) assert.equal(crc32c(data.subarray(off, off + len)), bytewise(data.subarray(off, off + len)), `off ${off} len ${len}`);
  }
  assert.equal(crc32c(data), bytewise(data));
});

test("sealed chunk round trip and checksum", async () => {
  const data = new TextEncoder().encode("hello hello hello GOB");
  const cs = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const deflated = new Uint8Array(await new Response(cs).arrayBuffer());
  const sealed = new Uint8Array(8 + deflated.length);
  const dv = new DataView(sealed.buffer);
  dv.setUint32(0, data.length, true);
  dv.setUint32(4, crc32c(data), true);
  sealed.set(deflated, 8);
  assert.deepEqual(await unsealChunk(sealed), data);
  dv.setUint32(4, 1, true);
  await assert.rejects(unsealChunk(sealed), /checksum/);
});

test("mercator round trip and tile grid", () => {
  for (const [lon, lat] of [[-80.52, 43.46], [0, 0], [179.9, -60], [-179.9, 84]]) {
    assert.ok(Math.abs(lonFromX(xFromLon(lon)) - lon) < 1e-7);
    assert.ok(Math.abs(latFromY(yFromLat(lat)) - lat) < 1e-7);
  }
  const x = xFromLon(-80.52), y = yFromLat(43.46);
  const z = 12, col = columnFromX(x, z), row = rowFromY(y, z);
  const b = tileBounds(z, col, row);
  assert.ok(x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY);
  assert.equal(col, 1131);
  assert.equal(row, 1497);
  const world = tileBounds(0, 0, 0);
  assert.equal(world.minX, -(2 ** 31));
  assert.equal(world.maxY, 2 ** 31 - 1);
});

test("decodeTile: tags, nodes, area ways, relations, exports", () => {
  const g = ["", "no", "yes", "outer", "inner", "name", "amenity", "building", "school"];
  const bounds = { minX: 1000, minY: 2000, maxX: 9000, maxY: 9000 };
  const w = new W();
  // 1. feature index: node 10 (changed), way 20, way 21, relation 30
  w.varint(4);
  w.varint(10 * 2 + 1).varint(0);
  w.varint(20 * 2 + 1).varint(1 * 2 + 1).varint(0);
  w.varint(30 * 2 + 1);
  // 2. local strings
  w.varint(2).str("fixme").str("Erb School");
  // 3. shared tag tables: #0 = { amenity=school (global/global), name=Erb School (global key, local value) }
  //    GOL size: amenity 2+2, name 2+4 = 10
  w.varint(1);
  w.varint(10);
  //   global keys ascend and are delta-coded against the previous key
  w.varint((5 << 2) | 3).varint(1); // name -> local "Erb School"
  w.varint(((6 << 2) | 1) - (5 << 2)).varint(8); // amenity -> global "school"
  // 4. shared relation tables
  w.varint(0);
  // 5. records
  // node 10: TAGS (private table with a local key and numbers) + GEOMETRY
  w.u8(1 | 8);
  //   private tag table: local "fixme"=narrow 5, global building=wide 12.5
  //   local size 6 (narrow value), global size 2+4 -> total 12, has-locals bit
  w.varint(12 | 1).varint(3);
  w.varint((0 << 2) | 0).varint(5 + 256);
  w.varint((7 << 2) | 2).varint((125 + 256) * 4 + 1);
  w.svarint(500).svarint(700); // -> (1500, 2700)
  // way 20: shared tags #0, geometry, area; 4 coords (ring without closing vertex)
  w.u8(1 | 2 | 8 | 64).varint(0);
  w.varint(4).svarint(100).svarint(100).svarint(1000).svarint(0).svarint(0).svarint(1000).svarint(-1000).svarint(0);
  // way 21: no tags, geometry only, 2 coords, plus node IDs and a node table
  w.u8(8 | 32 | 16);
  w.varint(2).svarint(10).svarint(10).svarint(5).svarint(5);
  w.svarint(111).svarint(1); // node IDs
  w.varint(4).varint(0 << 1); // node table: one local node (4 bytes)
  // relation 30: tags (private, global only), bbox, members
  w.u8(1 | 32 | 16 | 64);
  w.varint(4).varint((7 << 2) | 1).varint(2); // building=yes
  w.svarint(0).svarint(0).varint(5000).varint(5000);
  //   members: local way #1 role outer(global 3), foreign (tip delta +5, tex delta -3) same role,
  //   local node #0 with local role "fixme"
  w.varint((1 << 2) | 2).varint((3 << 1) | 1);
  w.varint((5 << 3) | 4 | 1).svarint(5); // texDelta zigzag(-3)=5, different tile
  w.varint((0 << 2) | 2).varint(0 << 1);
  //   GOL size: 4 + 2 (role) + 2 + 2 (tip) + 4 + 4 (local role) = 18
  // 6. removed
  w.varint(0);
  // 7. exports: v1 full replace, 2 entries -> features #3 and #1
  w.varint(2 << 1).varint(3).varint(1);

  // Fix up the relation member size: insert 18 before the member table.
  const bytes = w.bytes();
  // Find the member table start: re-encode with the size in place.
  const patched = insertMemberSize(bytes, 18);

  const t = decodeTile(patched, { strings: g, bounds });
  const [node, way, way2, rel] = t.features;
  assert.ok(Object.getOwnPropertyDescriptor(rel, "members").get, "members are decoded only when read");
  assert.deepEqual(node.tags, { fixme: "5", building: "12.5" });
  assert.equal(node.x, 1500);
  assert.equal(node.y, 2700);
  assert.deepEqual(way.tags, { amenity: "school", name: "Erb School" });
  assert.equal(way.area, true);
  assert.deepEqual([...way.coords], [1600, 2800, 2600, 2800, 2600, 3800, 1600, 3800]);
  assert.equal(way2.tags, null);
  assert.deepEqual([...way2.coords], [1610, 2810, 1615, 2815]);
  assert.deepEqual(rel.tags, { building: "yes" });
  assert.deepEqual(rel.bounds, { minX: 1610, minY: 2810, maxX: 6610, maxY: 7810 });
  assert.deepEqual(rel.members, [
    { local: 1, role: "outer" },
    { tip: 0x4000 + 5, tex: 0x400 - 3, role: "outer" },
    { local: 0, role: "fixme" },
  ]);
  assert.deepEqual([...t.exports], [3, 1]);
});

// The member-table size precedes the table; computing the offset by hand in
// the fixture is error-prone, so locate it by its first bytes.
function insertMemberSize(bytes, size) {
  const marker = [(1 << 2) | 2, (3 << 1) | 1, (5 << 3) | 4 | 1];
  for (let i = 0; i < bytes.length; i++) {
    if (marker.every((m, k) => bytes[i + k] === m)) {
      return new Uint8Array([...bytes.slice(0, i), size, ...bytes.slice(i)]);
    }
  }
  throw new Error("marker not found");
}

test("areaGeometry joins open ways into a ring with a hole", () => {
  const sq = (x0, y0, s) => [x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0];
  // Square 0,0 -> 1000,1000 split into two open ways, the second one reversed.
  const a = new Float64Array([0, 0, 1000, 0, 1000, 1000]);
  const b = new Float64Array([0, 0, 0, 1000, 1000, 1000]);
  const hole = new Float64Array(sq(100, 100, 100));
  const { geometry, incomplete } = areaGeometry([a, b], [hole]);
  assert.equal(incomplete, 0);
  assert.equal(geometry.type, "Polygon");
  assert.equal(geometry.coordinates.length, 2);
});

test("matchTags", () => {
  const f = matchTags({ route: ["bus", "tram"], name: "*" }, { types: ["relation"] });
  assert.equal(f({ route: "bus", name: "7" }, "relation"), true);
  assert.equal(f({ route: "bus" }, "relation"), false);
  assert.equal(f({ route: "ferry", name: "x" }, "relation"), false);
  assert.equal(f({ route: "bus", name: "7" }, "way"), false);
});

test("live: Waterloo Region from the planet GOB", { skip: !process.env.GOB_LIVE, timeout: 300_000 }, async () => {
  const gob = await openGob();
  assert.match(gob.info.guid, /^[0-9a-f]{32}$/);
  const bbox = [-80.6, 43.42, -80.48, 43.5];
  const cities = await gob.query({ bbox, filter: matchTags({ place: "city" }, { types: ["node"] }) });
  const waterloo = cities.features.find((f) => f.properties.name === "Waterloo");
  assert.ok(waterloo, "Waterloo city node");
  const [lon, lat] = waterloo.geometry.coordinates;
  assert.ok(Math.abs(lon + 80.52) < 0.05 && Math.abs(lat - 43.465) < 0.05);
  const civic = await gob.query({
    bbox,
    filter: matchTags({ boundary: "administrative", admin_level: "8" }, { types: ["relation"] }),
  });
  const names = civic.features.map((f) => f.properties.name);
  assert.ok(names.includes("Kitchener") && names.includes("Waterloo"), names.join(", "));
  for (const f of civic.features) assert.match(f.geometry.type, /Polygon/);
  // Routes list their stops (platform members), for "only the routes' stops".
  const routes = await gob.query({ bbox, filter: matchTags({ type: "route", route: "bus", network: "Grand River Transit" }, { types: ["relation"] }) });
  const stops = await gob.query({ bbox, filter: matchTags({ highway: "bus_stop" }, { types: ["node"] }) });
  const listed = new Set(routes.features.flatMap((f) => f.properties["@stops"] || []));
  assert.ok(routes.features.filter((f) => f.properties["@stops"]?.length).length > routes.features.length * 0.9);
  assert.ok(stops.features.filter((f) => listed.has(`node/${f.properties["@id"]}`)).length > stops.features.length * 0.8);
});

// ---- a whole (one-tile) archive in memory, for the store tests ----

async function seal(data) {
  const cs = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const deflated = new Uint8Array(await new Response(cs).arrayBuffer());
  const out = new Uint8Array(8 + deflated.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, true);
  dv.setUint32(4, crc32c(data), true);
  out.set(deflated, 8);
  return out;
}

async function tinyArchive({ relation = false } = {}) {
  const strings = ["", "yes", "amenity", "school"];
  // Tile: one node (id 10) with amenity=school; with `relation`, also
  // relation 30, amenity=school, whose one member is the node.
  const t = new W();
  if (relation) t.varint(2).varint(10 * 2 + 1).varint(0).varint(0).varint(30 * 2 + 1); // feature index
  else t.varint(1).varint(10 * 2 + 1);
  t.varint(0); // local strings
  t.varint(0); // shared tag tables
  t.varint(0); // shared relation tables
  t.u8(1 | 8).varint(4).varint((2 << 2) | 1).varint(3); // node: amenity=school
  t.svarint(2 ** 31).svarint(2 ** 31); // relative to the tile corner -> (0, 0)
  if (relation) {
    t.u8(1 | 32 | 16).varint(4).varint((2 << 2) | 1).varint(3); // tags
    t.svarint(-5).svarint(-5).varint(10).varint(10); // bbox round the node
    t.varint(6).varint((0 << 2) | 2).varint((0 << 1) | 1); // members: local node #0, role ""
  }
  t.varint(0); // removed
  t.varint(0); // exports
  const tile = await seal(t.bytes());

  const st = new W().u8(strings.length).u8(0);
  for (const s of strings.slice()) st.str(s);
  const sections = [
    [2, [1, 0]], // settings: zoomLevels = 1 (zoom 0 only)
    [3, [...new Uint8Array(new Uint32Array([0, 0]).buffer)]], // tile index: root tip 1
    [4, [...st.bytes()]],
  ];
  const m = new W();
  for (const [type, body] of sections) m.u8(type).varint(body.length).b.push(...body);
  const meta = await seal(m.bytes());

  const catalog = new Uint8Array(64 + 8 + 4);
  const dv = new DataView(catalog.buffer);
  dv.setUint32(0, 0xe0f6b060, true);
  dv.setUint16(4, 2, true);
  catalog.fill(0xab, 8, 24); // guid
  dv.setUint32(28, 1, true); // tileCount
  dv.setBigInt64(40, 0n, true);
  dv.setUint32(48, meta.length, true);
  dv.setUint32(64, 1, true); // tip 1
  dv.setUint32(68, tile.length, true);
  dv.setUint32(72, crc32c(catalog.subarray(0, 72)), true);

  const file = new Uint8Array(catalog.length + meta.length + tile.length);
  file.set(catalog, 0);
  file.set(meta, catalog.length);
  file.set(tile, catalog.length + meta.length);
  return file;
}

function memorySource(file) {
  const src = { reads: 0, async read(offset, length) { src.reads++; return file.slice(offset, offset + length); } };
  return src;
}

function memoryStore() {
  const m = new Map();
  return { m, async get(k) { return m.get(k); }, async put(k, v) { m.set(k, v); } };
}

const SCHOOLS = { bbox: [-10, -10, 10, 10], filter: matchTags({ amenity: "school" }) };

test('relations: "tags" returns matching relations with their tags and no geometry, without assembling them', async () => {
  const gob = await openGob(memorySource(await tinyArchive({ relation: true })));
  const fc = await gob.query({ ...SCHOOLS, relations: "tags" });
  const rel = fc.features.find((f) => f.id === "relation/30");
  assert.ok(rel, "the relation is there");
  assert.equal(rel.geometry, null);
  assert.equal(rel.properties.amenity, "school");
  assert.equal(rel.properties["@id"], 30);
  assert.ok(fc.features.some((f) => f.id === "node/10"));
  // Without: no relations at all.
  assert.ok(!(await gob.query({ ...SCHOOLS, relations: false })).features.some((f) => f.id === "relation/30"));
});

test("store: a second session reads the head and tiles from the store", async () => {
  const file = await tinyArchive();
  const store = memoryStore();

  const src1 = memorySource(file);
  const fc1 = await (await openGob(src1, { store })).query(SCHOOLS);
  assert.equal(fc1.features.length, 1);
  assert.deepEqual(fc1.features[0].properties, { amenity: "school", "@type": "node", "@id": 10 });
  assert.ok(fc1.stats.downloaded > 0);
  await new Promise((r) => setTimeout(r)); // puts are fire-and-forget
  assert.deepEqual([...store.m.keys()].sort(), ["abababababababababababababababab/head", "abababababababababababababababab/tile/1"]);

  const src2 = memorySource(file);
  const fc2 = await (await openGob(src2, { store })).query(SCHOOLS);
  assert.equal(src2.reads, 1); // only the 64-byte header
  assert.equal(fc2.features.length, 1);
  assert.equal(fc2.stats.downloaded, 0);
});

test("store: damaged or failing stores fall back to the network", async () => {
  const file = await tinyArchive();
  const store = memoryStore();
  await (await openGob(memorySource(file), { store })).query(SCHOOLS);
  await new Promise((r) => setTimeout(r));
  for (const [k, v] of store.m) { const bad = v.slice(); bad[bad.length - 1] ^= 0xff; store.m.set(k, bad); }
  const fc = await (await openGob(memorySource(file), { store })).query(SCHOOLS);
  assert.equal(fc.features.length, 1);

  const broken = { get: () => { throw new Error("nope"); }, put: async () => { throw new Error("nope"); } };
  const fc2 = await (await openGob(memorySource(file), { store: broken })).query(SCHOOLS);
  assert.equal(fc2.features.length, 1);
});

test("httpSource: a replaced file raises GobChangedError", async () => {
  let lm = "Mon, 07 Dec 2026 02:53:57 GMT";
  const fetch = async (url, { headers }) => {
    const [, a, b] = headers.Range.match(/bytes=(\d+)-(\d+)/);
    return new Response(new Uint8Array(b - a + 1), { status: 206, headers: { "last-modified": lm } });
  };
  const src = httpSource("https://example.invalid/x.gob", { fetch });
  await src.read(0, 4);
  await src.read(4, 4);
  lm = "Tue, 08 Dec 2026 02:50:00 GMT";
  await assert.rejects(src.read(0, 4), GobChangedError);
});

// A decoded tile as relationGeometry and areaOutside use it: features by index.
const mockTile = (features, exports = []) => ({ exports, feature: (i) => features[i] });

test("relationGeometry: an area's rings are its outer and inner members, not its subareas", async () => {
  const { relationGeometry } = await import("../js/gob/index.js");
  const { WAY, NODE } = await import("../js/gob/tile.js");
  const sq = (x0, y0, s) => new Float64Array([x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0]);
  // A city (one square), with a neighbourhood (a square overlapping its edge) as a subarea, and a label node.
  const hood = { type: 2, id: 2, members: [{ local: 2, role: "outer" }] };
  const features = [
    { type: WAY, coords: sq(0, 0, 1000) },
    { type: NODE, x: 500, y: 500 },
    { type: WAY, coords: sq(800, 800, 400) },
    hood,
  ];
  const city = { id: 1, area: true, members: [{ local: 0, role: "outer" }, { local: 1, role: "label" }, { local: 3, role: "subarea" }] };
  const { geometry, incomplete } = await relationGeometry(0, city, async () => mockTile(features));
  assert.equal(incomplete, 0);
  assert.equal(geometry.type, "Polygon", "one ring: the city's own");
  assert.equal(geometry.coordinates.length, 1);
});

test("relationGeometry: a line's own members: no tributaries, platforms or houses; a way once, but in a route (#1234)", async () => {
  const { relationGeometry } = await import("../js/gob/index.js");
  const { WAY, NODE } = await import("../js/gob/tile.js");
  const way = (x) => ({ type: WAY, coords: new Float64Array([x, 0, x + 1000, 1000]) });
  const features = [way(0), way(2000), way(4000), { type: 2, id: 9, members: [{ local: 1, role: "main_stream" }] }, { type: NODE, x: 5, y: 5 }];
  const lines = async (type, ...members) => {
    const { geometry } = await relationGeometry(0, { id: 1, tags: { type }, members: members.map(([local, role]) => ({ local, role })) }, async () => mockTile(features));
    return geometry && [geometry.type, geometry.coordinates.map((l) => Math.round((l[0][0] ?? l[0]) * 1e6))];
  };
  const [a, b, c] = (await lines("route", [0, ""], [1, ""], [2, ""]))[1], own = (...l) => ["MultiLineString", l];
  assert.deepEqual(await lines("waterway", [0, "main_stream"], [3, "tributary"], [2, "side_stream"]), own(a, c));
  assert.deepEqual(await lines("waterway", [0, ""], [3, ""]), own(a, b), "a section that's a relation of its own");
  assert.deepEqual(await lines("waterway", [4, "spring"], [3, "tributary"]), own(b), "all it has");
  assert.deepEqual(await lines("route", [2, "platform"], [0, ""], [1, "forward"], [0, ""]), own(a, b, a), "there and back");
  assert.deepEqual(await lines("route_master", [0, ""], [0, ""], [2, "platform_exit_only"]), own(a));
  assert.deepEqual(await lines("associatedStreet", [0, "street"], [1, "house"]), own(a));
  assert.deepEqual(await lines("public_transport", [0, "platform"]), own(a));
});

// A U-shaped lake, 0..100 square with a notch 40..60 wide cut down from the
// top to y=40, its shore in eight ways, each in a tile of its own (tips 10..17)
// that reaches just its way's box. The relation is in tile 1.
function uLake() {
  const shore = [
    [[0, 100], [0, 0]], [[0, 0], [100, 0]], [[100, 0], [100, 100]], [[100, 100], [60, 100]],
    [[60, 100], [60, 40]], [[60, 40], [40, 40]], [[40, 40], [40, 100]], [[40, 100], [0, 100]],
  ];
  const tiles = new Map();
  const reach = new Map();
  shore.forEach((pts, i) => {
    const coords = Float64Array.from(pts.flat());
    tiles.set(10 + i, mockTile([{ type: 1, id: 100 + i, coords }], [0]));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    reach.set(10 + i, { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) });
  });
  const rel = { type: 2, id: 1, area: true, bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, members: shore.map((_, i) => ({ tip: 10 + i, tex: 0, role: "outer" })) };
  tiles.set(1, mockTile([rel], []));
  const read = [];
  const opts = {
    getTile: async (tip) => { if (tip !== 1) read.push(tip); return tiles.get(tip) ?? null; },
    costOf: (tip) => (tip === 1 ? 0 : 10),
    reachOf: (tip) => reach.get(tip),
  };
  return { rel, tiles, read, opts };
}
const box = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });

test("areaOutside: a box in a lake's notch is outside it, found with no tile read", async () => {
  const { areaOutside } = await import("../js/gob/index.js");
  const { rel, read, opts } = uLake();
  assert.equal(await areaOutside(1, rel, box(45, 60, 55, 70), opts), true);
  assert.deepEqual(read, []); // straight up crosses no shore tile
});

test("areaOutside: a box in the lake is inside it; one counted crossing", async () => {
  const { areaOutside } = await import("../js/gob/index.js");
  const { rel, read, opts } = uLake();
  assert.equal(await areaOutside(1, rel, box(10, 10, 20, 20), opts), false);
  assert.equal(read.length, 1);
});

test("areaOutside: through the notch, three crossings is still inside", async () => {
  const { areaOutside } = await import("../js/gob/index.js");
  const { rel, read, opts } = uLake();
  // In the left arm, with the shore up, left and down dear: the line goes right, across both notch walls and the far shore.
  const dear = { ...opts, costOf: (tip) => ([10, 11, 17].includes(tip) ? 1000 : opts.costOf(tip)) };
  assert.equal(await areaOutside(1, rel, box(10, 60, 20, 70), dear), false);
  assert.deepEqual(read.sort(), [12, 14, 16]);
});

test("areaOutside: tiles whose reach covers the box are read for their ways' exact boxes", async () => {
  const { areaOutside } = await import("../js/gob/index.js");
  const { rel, read, opts } = uLake();
  const wide = { ...opts, reachOf: (tip) => { const r = opts.reachOf(tip); return box(r.minX - 10, r.minY - 10, r.maxX + 10, r.maxY + 10); } };
  assert.equal(await areaOutside(1, rel, box(45, 60, 55, 70), wide), true);
  assert.deepEqual(read.sort(), [12, 14, 16]); // the notch's walls (near, but not in the box), then the far shore for the line
});

test("areaOutside: no answer when the shore may cross the box, a member is a relation, or a tile can't be read", async () => {
  const { areaOutside } = await import("../js/gob/index.js");
  let { rel, read, opts, tiles } = uLake();
  assert.equal(await areaOutside(1, rel, box(35, 60, 45, 70), opts), false); // the notch's left wall
  assert.deepEqual(read, [16]);
  ({ rel, opts, tiles } = uLake());
  tiles.set(10, mockTile([{ type: 2, id: 9, bounds: box(0, 0, 0, 100) }], [0]));
  assert.equal(await areaOutside(1, rel, box(10, 10, 20, 20), opts), false);
  ({ rel, opts, tiles } = uLake());
  tiles.delete(10);
  assert.equal(await areaOutside(1, rel, box(10, 10, 20, 20), opts), false);
});
