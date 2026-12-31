import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MAP_KEYS, forMap, fullProperties } from "../js/map/core/mapdata.js";

// The app's own scripts, where map styles are made (not js/lib's, nor js/play's: its map draws
// features of its own making, js/play/shapes.js, which don't go through mapdata.js).
const root = new URL("../js/", import.meta.url).pathname;
function scripts(dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return ["lib", "play"].includes(e.name) ? [] : scripts(p);
    return e.name.endsWith(".js") ? [p] : [];
  });
}

test("mapdata: every property a style reads goes to the map", () => {
  for (const file of scripts()) {
    const src = readFileSync(file, "utf8");
    for (const [, op, key] of src.matchAll(/\["(get|has)",\s*"([^"]+)"/g)) {
      assert.ok(MAP_KEYS.has(key), `${file}: ["${op}", "${key}"] reads a property js/map/core/mapdata.js MAP_KEYS leaves out`);
    }
    // A key worked out as the app runs can't be checked: name it, or add it to MAP_KEYS by hand.
    const dynamic = src.match(/\["(get|has)",\s*[^"\s]/);
    assert.equal(dynamic, null, `${file}: ${dynamic?.[0]}… reads a property by a key MAP_KEYS can't be checked against`);
  }
});

test("mapdata: the map gets only those; a hovered one finds the rest", () => {
  const route = { type: "Feature", id: "relation/1", properties: { "@type": "relation", "@id": 1, name: "iXpress", operator: "GRT", _colour: "#f00" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } };
  const outside = { ...route, properties: { ...route.properties, _outside: true, note: "beyond" } };
  const csv = { type: "Feature", properties: { label: "a", rows: 3 }, geometry: { type: "Point", coordinates: [0, 0] } };
  const fc = { type: "FeatureCollection", features: [route, outside, csv] };
  const drawn = forMap(fc);
  assert.deepEqual(drawn.features[0].properties, { "@type": "relation", "@id": 1, name: "iXpress", _colour: "#f00" });
  assert.equal(drawn.features[0].geometry, route.geometry);
  assert.equal(drawn.features[0].id, "relation/1");
  assert.equal(drawn.features[2], csv); // (no OSM ID: all of it)
  assert.equal(route.properties.operator, "GRT"); // (the layer's data as it was)
  assert.equal(fullProperties(fc, drawn.features[0].properties), route.properties);
  assert.equal(fullProperties(fc, drawn.features[1].properties), outside.properties);
  assert.equal(fullProperties(fc, { "@type": "way", "@id": 9 }).operator, undefined); // (none: the drawn one's)
  assert.equal(fullProperties(null, csv.properties), csv.properties);
});
