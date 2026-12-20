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
  const rows = poiRows([f("way", pt, { "@pt": 3 }), f("relation", pt), f("node", pt), f("way", ring)], q);
  assert.deepEqual(rows.map((r) => r.shape), ["", "", JSON.stringify(pt), JSON.stringify(ring)]);
  assert.deepEqual([rows[0].x, rows[0].y], [-8050000, 4340000]); // (its point, still: geom)
});
