// Chain or independent (issue #249).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chainsOf, nameKey } from "../js/map/plugins/chain/index.js";
import { fieldsFor } from "../js/map/plugins/index.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
let id = 0;
// A place at [lng, lat] near Waterloo; 0.002° of latitude is about 220 m.
const at = (properties, [x, y] = [-80.52, 43.46]) => ({ type: "Feature", properties: { "@type": "node", "@id": ++id, ...properties }, geometry: { type: "Point", coordinates: [x, y] } });
const kinds = (fs) => { const of = chainsOf(fs); return fs.map((f) => of.get(f)); };

test("a place with a brand is a chain, and so are others of its name", () => {
  const fs = [
    at({ name: "Tim Hortons", brand: "Tim Hortons", "brand:wikidata": "Q175106" }),
    at({ name: "Tim Hortons" }, [-80.5, 43.47]), // not tagged like the others
    at({ name: "Starbucks", "brand:wikidata": "Q37158" }),
  ];
  assert.deepEqual(kinds(fs), ["chain", "chain", "chain"]);
});

test("one name at places apart, with no brand, is a local chain", () => {
  const fs = [at({ name: "City Pizza" }, [-80.52, 43.46]), at({ name: "City  pizza" }, [-80.52, 43.464]), at({ name: "Café Pyrus" })];
  assert.deepEqual(kinds(fs), ["local", "local", "independent"]);
});

test("one place mapped twice, a few metres apart, is still independent", () => {
  const fs = [at({ name: "Zack's" }, [-80.52, 43.46]), at({ name: "Zacks" }, [-80.5201, 43.4601])];
  assert.deepEqual(kinds(fs), ["independent", "independent"]);
});

test("a place with no name and no brand can't say", () => {
  assert.deepEqual(kinds([at({ amenity: "cafe" }), at({ brand: "Subway" })]), ["unknown", "chain"]);
});

test("names compare without case, accents or punctuation", () => {
  assert.equal(nameKey("Café  Pyrus!"), nameKey("cafe pyrus"));
  assert.equal(nameKey("Zack’s"), nameKey("Zacks"));
});

test("shops and places to eat have the field; parks don't", () => {
  const has = (tags) => fieldsFor({ id: "x", tags }).some((f) => f.key === "chain.kind");
  assert.equal(has({ amenity: "restaurant" }), true);
  assert.equal(has({ shop: "supermarket" }), true);
  assert.equal(has({ amenity: ["cafe", "fast_food"] }), true);
  assert.equal(has({ leisure: "park" }), false);
});

test("'independent restaurants' adds restaurants, only the independent ones", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "independent restaurants", fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  assert.deepEqual(spec.layers.map((l) => [l.label, l.where || []]), [["restaurants", [{ field: "chain.kind", op: "in", value: ["independent"] }]]]);
});

test("'local chain restaurants' is local chains only, not chains too", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "local chain restaurants", fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  assert.deepEqual(spec.layers[0].where, [{ field: "chain.kind", op: "in", value: ["local"] }]);
});
