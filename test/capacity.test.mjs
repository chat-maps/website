// How many each holds (js/map/plugins/capacity): sorting by a number field and
// its total in the layer's panel. Issue #6.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields, fieldsFor } from "../js/map/plugins/index.js";
import { layerSummary, sortItems } from "../js/map/core/layerbar.js";
import { summarize } from "../js/map/core/featureinfo.js";
import { capacityOf, kindFor } from "../js/map/plugins/capacity/index.js";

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
  assert.equal(kindFor({ tags: { amenity: "bicycle_parking", capacity: "*" } }), null);
  assert.equal(kindFor({ tags: { amenity: ["parking", "bicycle_parking"] } }), null);
  assert.deepEqual(fieldsFor({ tags: { amenity: "restaurant" } }).filter((f) => f.plugin === "capacity"), []);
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
  const f = fields.find((x) => x.key === "capacity.capacity");
  assert.equal(f.sort, "most spaces");
  const sorted = sortItems(s.items, "field:capacity.capacity", { fields });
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
