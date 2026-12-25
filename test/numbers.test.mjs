// Tags that are numbers (js/map/plugins/numbers): a peak's elevation, how many a car park
// holds (#6): sorting by a number field, filtering, and its total in the layer's panel.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields, fieldsFor } from "../js/map/plugins/index.js";
import { layerSummary, sortItems } from "../js/map/core/layerbar.js";
import { summarize } from "../js/map/core/featureinfo.js";
import { countOf as capacityOf, metresOf, capacityKindFor as kindFor } from "../js/map/plugins/numbers/index.js";
import { fromDoc, toDoc } from "../js/map/core/mapdoc.js";

let id = 0;
const place = (tags, extra = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-80.5, 43.45] }, properties: { "@type": "node", "@id": ++id, ...tags, ...extra } });
async function panel(layer, features) {
  const r = await enrichLayer(features, layer, { bbox: [-81, 43, -80, 44] });
  const fields = fitFields(r.fields, r.features);
  return { fields, s: layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields }) };
}

test("capacity: only plain numbers", () => {
  assert.equal(capacityOf("12"), 12);
  assert.equal(capacityOf(" 1,200 "), 1200);
  assert.equal(capacityOf("~20"), null);
  assert.equal(capacityOf("10;4"), null);
  assert.equal(capacityOf("yes"), null);
  assert.equal(capacityOf(undefined), null);
});

test("which layers: bike parking, car parks, chargers, stadiums", () => {
  assert.equal(kindFor({ tags: { amenity: "bicycle_parking" } }).many, "spaces");
  assert.equal(kindFor({ tags: { amenity: "charging_station" } }).many, "charging points");
  assert.equal(kindFor({ tags: { amenity: ["parking", "bicycle_parking"] } }), null);
  assert.deepEqual(fieldsFor({ tags: { amenity: "restaurant" } }).filter((f) => f.plugin === "numbers"), [], "before anything is read: only a kind that has it");
});

test("bike parking: sorted by spaces, added up over all of them, named or not", async () => {
  const fs = [
    place({ name: "Station", amenity: "bicycle_parking", capacity: "60" }),
    place({ name: "City Hall", amenity: "bicycle_parking", capacity: "5" }),
    place({ name: "Library", amenity: "bicycle_parking" }),
    place({ name: "Arena", amenity: "bicycle_parking", capacity: "1" }),
    place({ amenity: "bicycle_parking", capacity: "8" }),
    place({ amenity: "bicycle_parking", capacity: "8" }),
    place({ amenity: "bicycle_parking", capacity: "8" }, { _outside: true }), // outside the area: not counted
    place({ amenity: "bicycle_parking", capacity: "lots" }),
  ];
  const { fields, s } = await panel({ tags: { amenity: "bicycle_parking" } }, fs);
  assert.deepEqual(s.totals.map((t) => t.text), ["82 spaces · 5 of 7 say how many"]);
  const f = fields.find((x) => x.key === "numbers.capacity");
  assert.equal(f.sort, "most spaces");
  const sorted = sortItems(s.items, "field:numbers.capacity", { fields });
  assert.deepEqual(sorted.map((i) => i.name), ["Station", "City Hall", "Arena", "Library"], "biggest first, those that don't say last");
  assert.equal(sorted[0].facts[0], "60 spaces");
  assert.equal(sorted[2].facts[0], "1 space");
  assert.deepEqual(sorted[3].facts, [], "no 'no data' fact");
  const rows = summarize(fs[0].properties, { fields }).rows;
  assert.ok(rows.some((r) => r[0] === "capacity" && r[1] === "60 spaces"), "and in the popup");
});

test("when every one says: just the total", async () => {
  const { s } = await panel({ tags: { amenity: "charging_station" } }, [place({ name: "FLO", amenity: "charging_station", capacity: "2" }), place({ name: "Tesla", amenity: "charging_station", capacity: "8" })]);
  assert.deepEqual(s.totals.map((t) => t.text), ["10 charging points"]);
});

test("elevation: metres, and feet as metres; nothing else", () => {
  assert.equal(metresOf("3954"), 3954);
  assert.equal(metresOf("3,954 m"), 3954);
  assert.equal(metresOf("3954.5"), 3954.5);
  assert.equal(metresOf("-28"), -28);
  assert.equal(metresOf("12972'"), 3953.9);
  assert.equal(metresOf("12972 ft"), 3953.9);
  assert.equal(metresOf("~3000"), null);
  assert.equal(metresOf("3954;3950"), null);
  assert.equal(metresOf(""), null);
  assert.equal(metresOf(undefined), null);
});

test("peaks: elevation, highest first, in the popup and under the name", async () => {
  const fs = [
    place({ name: "Mount Robson", natural: "peak", ele: "3954" }),
    place({ name: "Whistler", natural: "peak", ele: "2182 m" }),
    place({ name: "Unknown Knob", natural: "peak" }),
    place({ name: "Mount Tom", natural: "peak", ele: "1000'" }),
  ];
  const { fields, s } = await panel({ tags: { natural: "peak" } }, fs);
  const f = fields.find((x) => x.key === "numbers.elevation");
  assert.equal(f.sort, "highest");
  assert.equal(f.type, "number");
  const sorted = sortItems(s.items, "field:numbers.elevation", { fields });
  assert.deepEqual(sorted.map((i) => i.name), ["Mount Robson", "Whistler", "Mount Tom", "Unknown Knob"]);
  assert.equal(sorted[0].facts[0], "3,954 m");
  assert.equal(sorted[2].facts[0], "305 m");
  assert.ok(summarize(fs[0].properties, { fields }).rows.some((r) => r[0] === "elevation" && r[1] === "3,954 m"));
  assert.ok(f.classes.length > 1, "ranges to filter and colour by");
  assert.equal(f.colorBy, "colour by elevation");
  // (Before anything's read, a peaks layer has it already.)
  assert.ok(fieldsFor({ tags: { natural: "peak" } }).some((x) => x.key === "numbers.elevation"));
});

test("any layer: a number field once enough of what's drawn has the tag", async () => {
  const towers = (n) => Array.from({ length: 20 }, (_, i) => place({ name: `T${i}`, man_made: "tower", ...(i < n ? { ele: String(300 + i) } : {}) }));
  const has = async (n) => (await panel({ tags: { man_made: "tower" } }, towers(n))).fields.some((x) => x.key === "numbers.elevation");
  assert.equal(await has(3), true);
  assert.equal(await has(2), false, "fewer than three: no field");
  // (Capacity on another kind: its plain words, no total.)
  const { fields } = await panel({ tags: { amenity: "theatre" } }, [1, 2, 3].map((i) => place({ name: `Th${i}`, amenity: "theatre", capacity: String(100 * i) })));
  const c = fields.find((x) => x.key === "numbers.capacity");
  assert.equal(c.sort, "biggest capacity");
  assert.equal(c.total, undefined);
});

test("a saved map's capacity colour and filter: numbers.capacity (mapdoc 3 -> 4)", () => {
  const v3 = { v: 3, layers: [{ id: "L1", tags: { amenity: "parking" }, style: { colorBy: "capacity.capacity" }, where: [{ field: "capacity.capacity", op: ">=", value: 100 }] }] };
  const doc = toDoc(fromDoc(v3));
  assert.equal(doc.layers[0].style.colorBy, "numbers.capacity");
  assert.equal(doc.layers[0].where[0].field, "numbers.capacity");
});
