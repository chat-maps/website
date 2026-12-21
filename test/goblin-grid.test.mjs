// Codec version 11 (goblin-13): every point on the tile grid, square rings in 0.1 m steps and
// mostly-square ones. The bytes are goblin-rs's (codec.rs and square.rs's tests: the same
// records and bytes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, stored, toCell, fromCell, squareCorners, mostlyRing } from "../js/goblin/codec.js";
import { lonFromX, latFromY } from "../js/gob/mercator.js";
import { encodeRecords, decodeRecords } from "../tools/goblin/recbin.mjs";

const hex = (b) => Buffer.from(b).toString("hex");
const on = (p) => fromCell(...toCell(p));
// A record on the grid, as the build gives it (but a square ring's corners, which are kept).
const pts = (c, sq) => (typeof c[0] === "number" ? on(c) : c.map((x, i) => (sq?.[i] && Array.isArray(sq[i]) ? x : pts(x))));
const onGrid = (r) => ({ ...r, ...(r.p && { p: on(r.p) }), ...(r.b && { b: [...on(r.b.slice(0, 2)), ...on(r.b.slice(2))] }), ...(r.g && { g: { ...r.g, coordinates: pts(r.g.coordinates, r.g.type === "Polygon" && r.sq) } }), ...(r.o && { o: { ...r.o, coordinates: pts(r.o.coordinates) } }) });
const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));

test("tile grid: a point's cell, and the cell's point, on it", () => {
  const p = [-80.52, 43.47], c = toCell(p), q = fromCell(...c);
  // (A cell: 64 GeoDesk units, ~0.43 m here.)
  assert.ok(Math.abs(q[0] - p[0]) < 3e-6 && Math.abs(q[1] - p[1]) < 3e-6, `${q}`);
  assert.deepEqual(toCell(q), c);
  assert.deepEqual(fromCell(...toCell(q)), q);
  assert.deepEqual(fromCell(1, -1), [lonFromX(64), latFromY(-64)]);
});

const line = { type: "LineString", coordinates: [[-80.52, 43.47], [-80.51, 43.47], [-80.5, 43.48]] };
const links = [
  { t: "w", id: 8112706, tags: { highway: "tertiary" }, g: line, pa: [6910483, 13657767], j: [[0, 3734406049], [2, 12304932212]] },
  { t: "w", id: 8112707, tags: { highway: "service" }, g: line, j: [[0, 12304932212], [1, 1129336642]] },
  { t: "n", id: 9407970235, tags: { highway: "bus_stop" }, p: [-80.52, 43.47], pa: [6910483] },
];
const numbers = [
  { t: "w", id: 1, tags: { building: "yes", "building:levels": "3" }, p: [-80.5, 43.4] },
  { t: "w", id: 2, tags: { building: "yes", "building:levels": "4" }, p: [-80.5, 43.41] },
  { t: "n", id: 3, tags: { "addr:housenumber": "12", "addr:street": "King" }, p: [-80.51, 43.41] },
  { t: "n", id: 4, tags: { "addr:housenumber": "007", ref: "-3", ele: "1.5", unit: "12A", x: "0", y: "999999999999999", z: "1000000000000000" }, p: [-80.52, 43.41] },
];
const ring = [[-80.5276, 43.488], [-80.5239, 43.488], [-80.5239, 43.4903], [-80.5276, 43.4903], [-80.5276, 43.488]];
const lakes = [
  { t: "w", id: 39945896, tags: { natural: "water" }, p: [-80.52521, 43.48916], b: [-80.52758, 43.48802, -80.52394, 43.49029], tl: true, wz: 9, ca: 290 },
  { t: "w", id: 41, tags: { natural: "water" }, p: [-80.5, 43.5], b: [-80.501, 43.499, -80.499, 43.501], tl: true, wz: 12, o: { type: "Polygon", coordinates: [ring] } },
  { t: "w", id: 50, tags: { natural: "wood" }, p: [-80.4, 43.4], b: [-80.401, 43.399, -80.399, 43.401], tl: true, wz: 14, ca: 300 },
  { t: "w", id: 51, tags: { waterway: "stream" }, p: [-80.3, 43.3], b: [-80.301, 43.299, -80.299, 43.301], tl: true, wz: 14, cl: 180 },
  { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
];
// A square house (6 by 10 m, 30°) and a mostly-square one (a free wall), from one first
// corner in eighths of a cell.
const first = [lonFromX(-120000000 * 8), latFromY(64875000 * 8)];
const mostly = mostlyRing(first, 30, 5, [2, 2], [60, 40, -100, 30, 20]);
const houses = [
  { t: "w", id: 1, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [squareCorners(first, 30, [60, -100], 0.1)] }, sq: [[30, 60, -100]] },
  { t: "w", id: 2, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [mostly] }, sq: [[-31, 2, 2, 60, 40, -100, 30, 20]] },
];

test("codec version 11: as goblin-rs writes it, and read back as stored", () => {
  const want = {
    links: "080407686967687761790874657274696172790773657276696365086275735f73746f700301000201000301000403030a03000200041a002521210084a9de0702f6ee918c46000102000001180118bfa3a80ec6c4cc08901d00901d92289f3a9128901d00901d922802a6c8cb06a8d2b7060200c28eb4e91b02a6e7beed3f0002000001e3b8f0a15301a7d2b706",
    numbers: "0011086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020002030004060703070709090b0b0d0d000e000f11040404040c110000000001010000020206020000010203040c00ffff99a6eaafe3019fe9a70ee2abca08008c288f1d008f1d00",
    lakes: "0407076e61747572616c05776174657204776f6f640877617465727761790673747265616d07616d656e69747904636166650401000201000301030501050705050b05001e28030d000d4d0d0d08d09a8c26fd998c261202060000010203d5b2a80eba91cd08b649c42ba4a3029b9103a2a302c59003e58005988105f406ca04da03c404f128f4028204f602820407f6028204f4028204aa2af4028204f4028004c31900020121b1509730e40a00009e09e30a00",
    houses: "0002086275696c64696e670379657301010002020202020000000a17002121020200000201251e02012f1e0202ff86a70efef4dd07000078c701000000007850c7013c28",
  };
  const recs = { links, numbers, lakes, houses };
  for (const [k, rs] of Object.entries(recs)) {
    assert.equal(hex(encodeTile(rs, 11)), want[k], k);
    const back = decodeTile(bytes(want[k]), 11);
    assert.deepEqual(back.map(({ pa, j, ...r }) => r), rs.map((r) => stored(onGrid(r), 11)).map(({ pa, j, ...r }) => r), k);
  }
  // Keysets too.
  assert.equal(hex(encodeTile(numbers, 11, { keysets: true })), "0111086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020304070307090b0d0e0f0404040414110000000001010000020206020000010202070209190a0c10141801ffffb3ccd4dfc603209fe9a70ee2abca08008c288f1d008f1d00");
  // Every point on the grid: a node's, the line's.
  const [l, , n] = decodeTile(bytes(want.links), 11);
  assert.deepEqual(n.p, on([-80.52, 43.47]));
  assert.deepEqual(l.g.coordinates, line.coordinates.map(on));
  // (Read past when not kept: the next one's still right.)
  const kept = decodeTile(bytes(want.houses), 11, (tags, t, id) => id !== 1);
  assert.deepEqual(kept.at(-1).g.coordinates[0], mostly);
});

test("codec version 11: a mostly-square ring's corners, from its walls", () => {
  // (Its first square wall across the angle, 6 m; a free wall (4, -10 m) after it; then
  // square ones of 3 and 2 m, and a free one back.)
  assert.deepEqual(mostly, [[-80.46627046551423, 39.839382171806875], [-80.46630560240757, 39.83942890189746], [-80.46620646832899, 39.8393690048334], [-80.46622403677567, 39.839392369878695], [-80.46620375048083, 39.839401363088825], [-80.46627046551423, 39.839382171806875]]);
  // A square ring, as a mostly-square one with no free wall but the last, isn't one: its
  // corners from the square ones' walls alone.
  const sq = squareCorners(first, 0, [10, 20], 0.1);
  assert.equal(sq.length, 5);
  assert.deepEqual(sq[0], sq[4]);
});

test("recbin: points on the tile grid are kept as cells, exactly", () => {
  const g = (f) => [{ t: "w", id: 1, tags: {}, p: f([-80.52, 43.47]), b: [...f([-80.53, 43.46]), ...f([-80.51, 43.48])], g: { type: "LineString", coordinates: [[-80.52, 43.47], [-80.5212, 43.4709], [-80.53, 43.48]].map(f) } }];
  const grid = g(on), off = g((p) => p.map((v) => Math.round(v * 1e5) / 1e5));
  assert.deepEqual(decodeRecords(encodeRecords(grid)), grid);
  // (Cells are smaller than the doubles they'd be.)
  assert.ok(encodeRecords(grid).length < encodeRecords(off).length + 8, `${encodeRecords(grid).length} ${encodeRecords(off).length}`);
});
