// Saved maps (js/core/mapdoc.js): every document version in test/fixtures/maps/
// must keep opening. When DOC_VERSION goes up, keep the old fixtures and add
// one for the new version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { toDoc, fromDoc, DOC_VERSION } from "../js/core/mapdoc.js";

const dir = new URL("./fixtures/maps/", import.meta.url);
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => [f, JSON.parse(readFileSync(new URL(f, dir), "utf8"))]);

test("there is a fixture for the current version", () => {
  assert.ok(fixtures.some(([, d]) => d.v === DOC_VERSION), `add test/fixtures/maps/v${DOC_VERSION}-*.json`);
});

for (const [name, doc] of fixtures) {
  test(`${name} opens, with its layers, styles and area`, () => {
    const spec = fromDoc(doc);
    assert.equal(spec.layers.length, doc.layers.length);
    assert.deepEqual(spec.layers.map((l) => l.id), doc.layers.map((l) => l.id));
    for (const [i, l] of spec.layers.entries()) {
      assert.deepEqual(l.tags, doc.layers[i].tags);
      assert.equal(l.label, doc.layers[i].label);
      assert.equal(typeof l.style.color, "string");
      assert.equal(typeof l.style.visible, "boolean");
    }
    assert.equal(spec.places.length, doc.places.length);
  });
}

test("the current version round-trips unchanged", () => {
  for (const [, doc] of fixtures.filter(([, d]) => d.v === DOC_VERSION)) assert.deepEqual(toDoc(fromDoc(doc)), doc);
});

test("v1: what the Victoria map keeps", () => {
  const spec = fromDoc(fixtures.find(([f]) => f === "v1-victoria.json")[1]);
  assert.equal(spec.title, "Moving to Victoria");
  assert.equal(spec.titleSet, true);
  const [buses, groceries, mcd] = spec.layers;
  assert.equal(buses.types, "rel");
  assert.equal(buses.style.colorBy, ""); // (v1's byFrequency isn't carried over)
  assert.equal(buses.style.byFrequency, undefined);
  assert.deepEqual(groceries.tags.shop, ["supermarket", "greengrocer"]);
  assert.equal(groceries.style.labelSize, 17);
  assert.deepEqual(groceries.exclude, [{ ref: "relation/123456", name: "BC Ale Trail" }]);
  assert.equal(mcd.conceptId, null);
  assert.equal(mcd.style.visible, false);
  assert.equal(mcd.style.width, 12);
  assert.deepEqual(spec.pins.map((p) => [p.label, p.note.split("\n")[0]]), [["1234 Fort Street", "$899k, 3 bed"], ["", ""]]);
});

test("v1 → v2: maps open; v1's frequency shading and difficulty colours aren't carried over", () => {
  const spec = fromDoc({ v: 1, layers: [
    { id: "L1", tags: { type: "route", route: "bus" }, style: { byFrequency: true } },
    { id: "L2", tags: { "piste:type": "downhill" }, style: { routeColors: true } },
    { id: "L3", tags: { type: "route", route: "bus" }, style: { routeColors: true } }, // OSM's route colours stay
  ] });
  assert.deepEqual(spec.layers.map((l) => [l.style.colorBy, l.style.routeColors]), [["", false], ["", true], ["", true]]);
  assert.equal(toDoc(spec).v, 2);
  // A field no plugin has (from a later app, or a typo) isn't kept.
  assert.equal(fromDoc({ v: 2, layers: [{ id: "L1", tags: { amenity: "cafe" }, style: { colorBy: "nope.nothing" } }] }).layers[0].style.colorBy, "");
});

test("pins: kept in order; broken ones dropped", () => {
  const spec = fromDoc({ v: 1, layers: [], pins: [{ lng: 10, lat: 20, label: "a" }, { lng: 200, lat: 0 }, { lat: 5 }, "x", { lng: -1, lat: -2, note: 7 }] });
  assert.deepEqual(spec.pins, [{ lng: 10, lat: 20, label: "a", note: "" }, { lng: -1, lat: -2, label: "", note: "" }]);
  assert.equal(toDoc(fromDoc({ v: 1, layers: [] })).pins, undefined); // no pins: no field
});

test("a layer's left-out tags (trails: not the sidewalks) are kept; broken values dropped", () => {
  const not = [{ highway: "footway", name: null }, { footway: ["sidewalk", "crossing"] }, { cycleway: "crossing" }];
  const spec = fromDoc({ v: 1, layers: [{ id: "L1", tags: { highway: ["path", "footway"] }, not: [...not, { footway: ["sidewalk", 3] }, { path: 7 }, {}, "x"] }] });
  assert.deepEqual(spec.layers[0].not, not);
  assert.deepEqual(toDoc(spec).layers[0].not, not);
  assert.equal(toDoc(fromDoc({ v: 1, layers: [{ id: "L1", tags: { shop: "bakery" } }] })).layers[0].not, undefined);
});

test("a stops layer showing only the routes' stops is saved as such; off isn't written", () => {
  const spec = fromDoc({ v: 1, layers: [{ id: "L1", tags: { highway: "bus_stop" }, style: { onRoutes: true } }, { id: "L2", tags: { highway: "bus_stop" }, style: { onRoutes: "yes" } }] });
  assert.equal(spec.layers[0].style.onRoutes, true);
  assert.equal(spec.layers[1].style.onRoutes, undefined);
  assert.equal(toDoc(spec).layers[0].style.onRoutes, true);
  spec.layers[0].style.onRoutes = false;
  assert.equal(toDoc(spec).layers[0].style.onRoutes, undefined);
});

test("a map from a newer app is refused with a reason; not a map is refused", () => {
  assert.throws(() => fromDoc({ v: DOC_VERSION + 1, layers: [] }), /newer version/);
  assert.throws(() => fromDoc({ layers: [] }), /not a saved map/);
  assert.throws(() => fromDoc(null), /not a saved map/);
});

test("unknown fields are ignored, missing or broken ones get defaults, undrawable layers are dropped", () => {
  const spec = fromDoc({
    v: 1, someday: "a field from later", places: ["Kitchener", 7, { name: "Waterloo", bbox: "nope" }],
    layers: [
      { id: "L1", label: "parks", tags: { leisure: "park" }, style: { color: "red", width: 99, fill: "yes", sparkle: true } },
      { id: "L1", label: "same id", tags: { amenity: "school" } },
      { label: "no tags" },
      { label: "bad tags", tags: { amenity: 5 } },
      "not a layer",
    ],
  });
  assert.deepEqual(spec.layers.map((l) => [l.id, l.label]), [["L1", "parks"], ["L2", "same id"]]);
  assert.deepEqual(spec.layers[0].style, { color: "#2563eb", width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: false, colorBy: "", arrows: false, outline: true });
  assert.deepEqual(spec.places, ["Kitchener", { name: "Waterloo" }]);
  assert.equal(spec.title, "parks, same id"); // no title set: follows the layers
  assert.equal(spec.titleSet, undefined);
});

test("hillshading is saved only when chosen: on, off, or left to the area", () => {
  const base = { title: "x", places: [], bbox: null, layers: [], pins: [] };
  assert.equal(toDoc(base).hillshade, undefined);
  assert.equal(fromDoc(toDoc(base)).hillshade, undefined);
  for (const v of [true, false]) assert.equal(fromDoc(toDoc({ ...base, hillshade: v })).hillshade, v);
  assert.equal(fromDoc({ ...toDoc(base), hillshade: "yes" }).hillshade, undefined);
});

test("a place's own shape (an approximate neighbourhood) is kept; a broken one is dropped", () => {
  const shape = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const spec = fromDoc({ v: 2, layers: [], places: [
    { osm: "n123", name: "Fremont", context: "Seattle", bbox: [0, 0, 1, 1], shape },
    { osm: "n124", name: "Ballard", bbox: [0, 0, 1, 1], shape: { type: "Polygon", coordinates: [[[0, 0], [1]]] } },
  ] });
  assert.deepEqual(spec.places.map((p) => p.shape), [shape, undefined]);
  assert.deepEqual(toDoc(spec).places[0].shape, shape);
  assert.equal("shape" in toDoc(spec).places[1], false);
});
