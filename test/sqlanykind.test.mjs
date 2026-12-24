// The SQL page's pois without a tag: in a small box, every feature (js/sql/tables.js
// pois.plan, js/sql/reader.js poiRows anyKind): a row a feature, its first kind (#748).
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { TABLES } = await import("../js/sql/tables.js");
const { poiRows } = await import("../js/sql/reader.js");

test("pois.plan: no tag, any box reads every kind; one over 1 km across, its cost checked first (#766)", () => {
  const small = [-80.4865, 43.4494, -80.4852, 43.4502], big = [-80.5, 43.4, -80.4, 43.5];
  const p = TABLES.pois.plan({}, small, null, ["osm"]);
  assert.equal(p?.any, true);
  assert.deepEqual(p.rules, [{}]);
  assert.equal(p.costly, undefined);
  const b = TABLES.pois.plan({}, big, null, ["osm"]);
  assert.equal(b?.any, true);
  assert.equal(b.costly, true);
  // (No box at all: still none.)
  assert.equal(TABLES.pois.plan({}, null, null, ["osm"]), null);
});

test("poiRows anyKind: a row a feature, its first kind; none, NULL (#748)", () => {
  const f = (tags) => ({ type: "Feature", properties: { ...tags, "@type": "way", "@id": 1 }, geometry: { type: "Point", coordinates: [-80.5, 43.4] } });
  const q = { rules: [{}], anyKind: true, fields: ["kind", "osm"] };
  const rows = poiRows([f({ amenity: "parking", building: "yes" }), f({ note: "x" })], q);
  assert.deepEqual(rows.map((r) => r.kind), ["amenity=parking", null]);
});

test("pois.plan: kind like takes a key or value with _ in it, as itself (#679)", () => {
  const box = [-3.45245, 55.98906, -3.33658, 56.03119];
  const p = TABLES.pois.plan({ kind: [{ op: "like", v: "check_date=2026-12%" }] }, box, null, ["osm"]);
  assert.deepEqual(p.rules, [{ check_date: "*" }]);
  assert.equal(p.test({ cols: { kind: ["check_date=2026-12-20", "check_date=2026-11-30"] } }, 0), true);
  assert.equal(p.test({ cols: { kind: ["check_date=2026-12-20", "check_date=2026-11-30"] } }, 1), false);
  assert.deepEqual(TABLES.pois.plan({ kind: [{ op: "like", v: "public_transport=%" }] }, box, null, ["osm"]).rules, [{ public_transport: "*" }]);
});

test("pois.plan: osm = 'r123' with no box, a relation by its id (#685); a kind or has_tag still ask of it", () => {
  const p = TABLES.pois.plan({ osm: [{ op: "eq", v: "r9940" }] }, null, null, ["osm"]);
  assert.equal(p.relation, 9940);
  assert.equal(p.any, true);
  assert.deepEqual(p.rules, [{}]);
  const k = TABLES.pois.plan({ osm: [{ op: "eq", v: "r9940" }], kind: [{ op: "eq", v: "route=bus" }] }, null, null, ["osm"]);
  assert.equal(k.relation, 9940);
  assert.deepEqual(k.rules, [{ route: "bus" }]);
  // (A way's or node's the same, #798: ways.bin, nodes.bin. With a box: as before.)
  assert.deepEqual(TABLES.pois.plan({ osm: [{ op: "eq", v: "w45" }] }, null, null, ["osm"]).byId, { type: "way", id: 45 });
  assert.deepEqual(TABLES.pois.plan({ osm: [{ op: "eq", v: "n7" }] }, null, null, ["osm"]).byId, { type: "node", id: 7 });
  assert.equal(TABLES.pois.plan({ osm: [{ op: "eq", v: "w45" }], kind: [{ op: "eq", v: "amenity=cafe" }] }, [-80.5, 43.4, -80.4, 43.5], null, ["osm"]).byId, undefined);
  assert.equal(TABLES.pois.plan({ osm: [{ op: "eq", v: "r9940" }], kind: [{ op: "eq", v: "amenity=cafe" }] }, [-80.5, 43.4, -80.4, 43.5], null, ["osm"]).relation, undefined);
});

test("pois.plan: has_tag() of a kind's key in a big box, as that kind (#755); anywhere, or of another key, the tag index", () => {
  const ontario = [-95.2, 41.7, -74.3, 56.9];
  const tag = (...vs) => vs.map((v) => ({ op: "has_tag", v }));
  const p = TABLES.pois.plan({ tags: tag("leisure=park") }, ontario, null, ["osm"]);
  assert.equal(p.tagged, undefined);
  assert.equal(p.any, undefined);
  assert.deepEqual(p.rules, [{ leisure: "park" }]);
  // (The first of a kind's key with a value, whatever's before it; the others in its rule.)
  assert.deepEqual(TABLES.pois.plan({ tags: tag("name", "wheelchair=yes", "amenity=toilets") }, ontario, null, ["osm"]).rules, [{ amenity: "toilets", name: "*", wheelchair: "yes" }]);
  // (A key alone: every kind of it.)
  const any = TABLES.pois.plan({ tags: tag("seamark:type") }, ontario, null, ["osm"]);
  assert.deepEqual([any.rules, any.tagged, any.test], [[{ "seamark:type": "*" }], undefined, null]);
  // (Anywhere, or no kind's key: the tag index, as before.)
  assert.deepEqual(TABLES.pois.plan({ tags: tag("leisure=park") }, null, null, ["osm"]).tagged, ["leisure", "park"]);
  assert.deepEqual(TABLES.pois.plan({ tags: tag("brand=Tim Hortons") }, ontario, null, ["osm"]).tagged, ["brand", "Tim Hortons"]);
});
