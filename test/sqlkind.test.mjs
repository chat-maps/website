// The SQL page's pois.kind where the query names none (#748: has_tag() alone, a box, an
// id; js/sql/reader.js poiRows): has_tag()'s tag if it's a kind, else the first kind.
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { poiRows } = await import("../js/sql/reader.js");

const f = (tags) => ({ type: "Feature", properties: { "@type": "node", "@id": 1, ...tags }, geometry: { type: "Point", coordinates: [-80.5, 43.4] } });
const kinds = (features, rule) => poiRows(features, { rules: [rule], anyKind: true, fields: ["kind"] }).map((r) => r.kind);

test("pois.kind, no kind named: has_tag()'s tag, if the feature's kind", () => {
  assert.deepEqual(kinds([f({ amenity: "cafe", shop: "bakery" })], { shop: "bakery" }), ["shop=bakery"]);
  assert.deepEqual(kinds([f({ route: "light_rail", type: "route" })], { route: ["light_rail"] }), ["route=light_rail"]);
  assert.deepEqual(kinds([f({ amenity: "cafe" })], { amenity: "*" }), ["amenity=cafe"]);
});

test("pois.kind, no kind named: else its first kind; none, NULL; one row a feature", () => {
  // (wheelchair isn't a kind: amenity, the first of its kinds, before building.)
  assert.deepEqual(kinds([f({ wheelchair: "yes", building: "yes", amenity: "cafe" })], { wheelchair: "yes" }), ["amenity=cafe"]);
  assert.deepEqual(kinds([f({ building: "yes", shop: "bakery" })], {}), ["shop=bakery"]);
  assert.deepEqual(kinds([f({ name: "x" })], {}), [null]);
});

test("pois.kind, a kind named: that kind, as before", () => {
  const rows = poiRows([f({ amenity: "cafe", shop: "bakery" })], { rules: [{ shop: ["bakery"] }], fields: ["kind"] });
  assert.deepEqual(rows.map((r) => r.kind), ["shop=bakery"]);
});
