// The SQL page's pois.shape (js/sql/reader.js poiRows): a way or relation whose shape
// the map's data hasn't (only its point: the basemap draws it) has none, not a point (#608).
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { poiRows } = await import("../js/sql/reader.js");

const q = { rules: [{ building: ["yes"] }], fields: ["osm", "shape", "x", "y"] };
const pt = { type: "Point", coordinates: [-80.5, 43.4] };
const ring = { type: "Polygon", coordinates: [[[-80.5, 43.4], [-80.4, 43.4], [-80.4, 43.5], [-80.5, 43.4]]] };
const f = (type, geometry, more = {}) => ({ type: "Feature", properties: { building: "yes", "@type": type, "@id": 1, ...more }, geometry });

test("pois.shape: a way's point stand-in is none; a node's point and a way's outline, theirs", () => {
  const rows = poiRows([f("way", pt), f("relation", pt), f("node", pt), f("way", ring)], q);
  assert.deepEqual(rows.map((r) => r.shape), ["", "", JSON.stringify(pt), JSON.stringify(ring)]);
  assert.deepEqual([rows[0].x, rows[0].y], [-805000000, 434000000]); // (its point, still: geom; 1e-7°, #805)
});

test("pois: a way's point is in its shape (#582): an L-shaped park's, not its box's middle", () => {
  const L = [[-80.6, 43.4], [-80.4, 43.4], [-80.4, 43.44], [-80.56, 43.44], [-80.56, 43.6], [-80.6, 43.6], [-80.6, 43.4]];
  const q = { rules: [{ leisure: "park" }], fields: ["x", "y"] };
  const park = { type: "Feature", geometry: { type: "Polygon", coordinates: [L] }, properties: { "@type": "way", "@id": 1, leisure: "park", "@bbox": [-80.6, 43.4, -80.4, 43.6] } };
  const [r] = poiRows([park], q);
  // (The widest span of the scanline through its middle, 43.5: the L's arm.)
  // (On the map data's grid, as the build's label points are: #805.)
  assert.deepEqual([r.x, r.y], [-805800015, 435000014]);
  // A line's: halfway along it, on it.
  const road = { type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [1, 1], [2, 0]] }, properties: { "@type": "way", "@id": 2, leisure: "park", "@bbox": [0, 0, 2, 1] } };
  assert.deepEqual(Object.values(poiRows([road], q)[0]), [10000026, 10000001]); // ([1, 1], on the grid)
});

test("a line's point (#933): halfway along it, whatever points it has on the way", async () => {
  const { labelPoint } = await import("../js/shared/measure.js");
  const at = (...coordinates) => labelPoint({ type: "LineString", coordinates });
  const near = (a, b) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5, `${a} by ${b}`);
  near(at([0, 0], [0.01, 0]), [0.005, 0]);
  near(at([0, 0], [0.001, 0], [0.002, 0], [0.003, 0], [0.01, 0]), [0.005, 0]);
  // (Several lines, one after another; lines and points, along the lines; one with no length.)
  near(labelPoint({ type: "MultiLineString", coordinates: [[[0, 0], [0.01, 0]], [[1, 0], [1.03, 0]]] }), [1.01, 0]);
  near(labelPoint({ type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [5, 5] }, { type: "LineString", coordinates: [[0, 0], [0.01, 0]] }] }), [0.005, 0]);
  near(at([2, 1], [2, 1]), [2, 1]);
});

test("pois.popularity (#596): its wikidata's rank from the name index's qrank.bin, 0 none; empty with no ranks", () => {
  const q = { rules: [{ tourism: "museum" }], fields: ["flags"] };
  const m = (wikidata) => ({ type: "Feature", geometry: { type: "Point", coordinates: [0, 0] }, properties: { "@type": "node", "@id": 1, tourism: "museum", ...(wikidata ? { wikidata } : {}) } });
  const ranks = new Map([[486358, 67]]);
  assert.deepEqual(poiRows([m("Q486358"), m("Q1"), m(null)], { ...q, ranks }).map((r) => r.flags), [String(67 << 2), "0", "0"]);
  assert.deepEqual(poiRows([m("Q486358")], q).map((r) => r.flags), [""]);
});

test("pois.size_m2: an outline's area; else its box's; a node's 0", async () => {
  const { sizeOf } = await import("../js/sql/reader.js");
  const sq = { type: "Polygon", coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]] }; // (~1.11 km a side)
  const box = sizeOf({ geometry: pt, properties: { "@bbox": [0, 0, 0.01, 0.01] } });
  assert.ok(Math.abs(sizeOf({ geometry: sq, properties: {} }) - 1.236e6) < 0.01e6);
  assert.ok(Math.abs(box - 1.236e6) < 0.01e6);
  assert.equal(sizeOf({ geometry: pt, properties: {} }), 0);
  const [r] = poiRows([f("way", sq)], { ...q, fields: ["area"] });
  assert.equal(r.area, String(Math.round(sizeOf({ geometry: sq, properties: {} }))));
});

test("pois: a way's junctions with their lon and lat, from its shape", () => {
  const road = { type: "Feature", properties: { "@type": "way", "@id": 5, highway: "residential", "@junctions": [[0, 11], [2, 12]] }, geometry: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49, 43.41], [-80.48000000000001, 43.42]] } };
  const [r] = poiRows([road], { rules: [{ highway: "*" }], fields: ["junctions"] });
  assert.deepEqual(JSON.parse(r.junctions), [{ osm: "n11", index: 0, lon: -80.5, lat: 43.4 }, { osm: "n12", index: 2, lon: -80.48, lat: 43.42 }]);
});

test("junctions: a row for each arm, one at an end, two along a way, none to a repeated point; a closed way has no ends", async () => {
  const { armsOf } = await import("../js/sql/junctions.js");
  const at = (js) => js.map(([osm, index]) => [index, +osm.slice(1)]);
  const line = ({ type: "LineString", coordinates: [[0, 0], [0, 1], [0, 1], [1, 1]] });
  assert.deepEqual(armsOf(at([["n1", 0], ["n2", 1], ["n3", 3]]), line), [
    { node: "n1", lon: 0, lat: 0, is_end: 1, forward: 1, bearing: 0 },
    { node: "n2", lon: 0, lat: 1, is_end: 0, forward: 0, bearing: 180 },
    { node: "n2", lon: 0, lat: 1, is_end: 0, forward: 1, bearing: 90 },
    { node: "n3", lon: 1, lat: 1, is_end: 1, forward: 0, bearing: 270 },
  ]);
  // (A loop: its first point and its last, one junction, two arms.)
  const loop = ({ type: "LineString", coordinates: [[0, 0], [0, 1], [1, 1], [0, 0]] });
  assert.deepEqual(armsOf(at([["n1", 0], ["n1", 3]]), loop).map((a) => [a.is_end, a.forward, a.bearing]), [[0, 0, 45], [0, 1, 0]]);
  // (Its bearing: to its point 25 m or more along, not to the next, 5 m east.)
  const bend = ({ type: "LineString", coordinates: [[0, 0], [0.00005, 0], [0.00005, 0.001]] });
  assert.deepEqual(armsOf(at([["n1", 0]]), bend).map((a) => a.bearing), [2.9]);
  assert.deepEqual(armsOf(at([["n1", 0]]), null), []);
  // (As pois reads them for junctions: arms, [node id, lon, lat, is_end, forward, bearing] each.)
  const road = { type: "Feature", properties: { "@type": "way", "@id": 5, highway: "residential", "@junctions": [[0, 11]] }, geometry: { type: "LineString", coordinates: [[0, 0], [0, 1]] } };
  const [r] = poiRows([road], { rules: [{ highway: "*" }], fields: ["arms"] });
  assert.deepEqual(JSON.parse(r.arms), [[11, 0, 0, 1, 1, 0]]);
});
