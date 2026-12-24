// Tests for ☰ → Export data (GeoJSON) (js/map/core/geojsonexport.js, #400). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { exportGeoJSON, exportProps, OSM_CREDIT } from "../js/map/core/geojsonexport.js";

const pt = (properties) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: [-80.5, 43.45] } });

test("geojson export: the app's working values left out, a plugin's own data kept", () => {
  assert.deepEqual(
    exportProps({ "@type": "way", "@id": 5, name: "Victoria Park", leisure: "park", _c: "#16a34a", _rank: 2, _outside: false, _length: 120, _standin: "Park", "_sheet.c4": "yes", "_transit.freq": 12 }),
    { "@type": "way", "@id": 5, name: "Victoria Park", leisure: "park", "_sheet.c4": "yes", "_transit.freq": 12 },
  );
  // A census dot: what it stands for kept, which zooms show it not.
  assert.deepEqual(
    exportProps({ "@type": "census", "@id": "dot3", level: "dots", set: "tenure", "_census.dot": "renters", da: "35300123", per: 10, _lv: 2, lvs: [10, 50], zf: 12 }),
    { "@type": "census", "@id": "dot3", level: "dots", set: "tenure", "_census.dot": "renters", da: "35300123", per: 10 },
  );
});

test("geojson export: credits for what's in it, OSM's only with OSM features; parts outside the area left out", () => {
  const parks = { id: "L1", label: "parks", style: { visible: true }, geojson: { type: "FeatureCollection", features: [pt({ "@type": "way", "@id": 1, leisure: "park", _c: "#0f0" }), pt({ "@type": "way", "@id": 2, _outside: true })] } };
  const census = { id: "L2", label: "population", style: { visible: false }, geojson: { type: "FeatureCollection", features: [pt({ "@type": "census", "@id": "da1", level: "da", pop: 400 })] } };
  const fc = exportGeoJSON([parks, census], [{ lng: -80.5, lat: 43.45, label: "Home" }]);
  assert.deepEqual(fc.features.map((f) => [f.properties["@id"] ?? f.properties.label, f.properties._layer]), [[1, "L1"], ["da1", "L2"], ["Home", "pins"]]);
  assert.equal(fc.features[0].properties._c, undefined);
  assert.equal(fc.features[0].properties._label, "parks");
  assert.deepEqual(fc.credits[0], OSM_CREDIT);
  assert.ok(fc.credits.some((c) => /^Census: .*Statistics Canada.*Open Government Licence/.test(c.name) && c.url), JSON.stringify(fc.credits));
  // Census alone: no OSM credit.
  assert.ok(!exportGeoJSON([census]).credits.some((c) => c === OSM_CREDIT));
  assert.equal(exportGeoJSON([]).credits, undefined);
});
