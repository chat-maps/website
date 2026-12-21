// The SQL page's pois without a tag: in a small box, every feature (js/sql/tables.js
// pois.plan, js/sql/reader.js poiRows anyKind): a row a feature, kind NULL.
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

test("poiRows anyKind: a row a feature, its kind NULL (none asked for)", () => {
  const f = (tags) => ({ type: "Feature", properties: { ...tags, "@type": "way", "@id": 1 }, geometry: { type: "Point", coordinates: [-80.5, 43.4] } });
  const q = { rules: [{}], anyKind: true, fields: ["kind", "osm"] };
  const rows = poiRows([f({ amenity: "parking", building: "yes" }), f({ note: "x" })], q);
  assert.deepEqual(rows.map((r) => r.kind), [null, null]);
});

test("pois.plan: kind like takes a key or value with _ in it, as itself (#679)", () => {
  const box = [-3.45245, 55.98906, -3.33658, 56.03119];
  const p = TABLES.pois.plan({ kind: [{ op: "like", v: "check_date=2026-12%" }] }, box, null, ["osm"]);
  assert.deepEqual(p.rules, [{ check_date: "*" }]);
  assert.equal(p.test({ cols: { kind: ["check_date=2026-12-20", "check_date=2026-11-30"] } }, 0), true);
  assert.equal(p.test({ cols: { kind: ["check_date=2026-12-20", "check_date=2026-11-30"] } }, 1), false);
  assert.deepEqual(TABLES.pois.plan({ kind: [{ op: "like", v: "public_transport=%" }] }, box, null, ["osm"]).rules, [{ public_transport: "*" }]);
});
