// The SQL page's pois without a tag: in a small box, every kind (js/sql/tables.js
// pois.plan, js/sql/reader.js poiRows anyKind): a row for each kind a feature has.
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { TABLES } = await import("../js/sql/tables.js");
const { poiRows } = await import("../js/sql/reader.js");

test("pois.plan: no tag, a box under 1 km across reads every kind; a bigger one, none", () => {
  const small = [-80.4865, 43.4494, -80.4852, 43.4502], big = [-80.5, 43.4, -80.4, 43.5];
  const p = TABLES.pois.plan({}, small, null, ["osm"]);
  assert.equal(p?.any, true);
  assert.deepEqual(p.rules, [{}]);
  assert.equal(TABLES.pois.plan({}, big, null, ["osm"]), null);
  assert.equal(TABLES.pois.plan({}, null, null, ["osm"]), null);
});

test("poiRows anyKind: a row for each kind; none of ours, kind ''", () => {
  const f = (tags) => ({ type: "Feature", properties: { ...tags, "@type": "way", "@id": 1 }, geometry: { type: "Point", coordinates: [-80.5, 43.4] } });
  const q = { rules: [{}], anyKind: true, fields: ["kind", "osm"] };
  const rows = poiRows([f({ amenity: "parking", building: "yes" }), f({ note: "x" })], q);
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["", "amenity=parking", "building=yes"]);
});
