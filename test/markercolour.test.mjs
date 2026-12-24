// A small area drawn as a dot takes the area's colour when the layer is
// coloured by a field (a restaurant's building, by chain or independent),
// not the layer's own colour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { smallAreaMarkers } from "../js/map/core/markers.js";

test("a small area's dot has its class's colour", () => {
  const square = [[0.1, 0.1], [0.1001, 0.1], [0.1001, 0.1001], [0.1, 0.1001], [0.1, 0.1]];
  const area = (props) => ({ type: "Feature", properties: { "@type": "way", "@id": 1, name: "x", ...props }, geometry: { type: "Polygon", coordinates: [square] } });
  const px = ([x, y]) => [x * 1000, y * 1000];
  const dots = (props) => smallAreaMarkers({ type: "FeatureCollection", features: [area(props)] }, px, 20).features.map((d) => d.properties._c);
  assert.deepEqual(dots({ _c: "#16a34a" }), ["#16a34a"]);
  assert.deepEqual(dots({}), [undefined]);
});

test("dots worked out before the layer was coloured take its colours", async () => {
  const { withAreaColours } = await import("../js/map/core/markers.js");
  const square = [[0.1, 0.1], [0.1001, 0.1], [0.1001, 0.1001], [0.1, 0.1001], [0.1, 0.1]];
  const area = { type: "Feature", properties: { "@type": "way", "@id": 2 }, geometry: { type: "Polygon", coordinates: [square] } };
  const dots = smallAreaMarkers({ type: "FeatureCollection", features: [area] }, ([x, y]) => [x * 1000, y * 1000], 20);
  assert.equal(dots.features[0].properties._c, undefined);
  area.properties._c = "#7c3aed"; // coloured since (applyStyleFields)
  assert.equal(withAreaColours(dots).features[0].properties._c, "#7c3aed");
  delete area.properties._c; // and not any more
  assert.equal(withAreaColours(dots).features[0].properties._c, undefined);
  assert.equal(JSON.parse(JSON.stringify(withAreaColours(dots))).features[0].properties._ref, "way/2"); // (as sent to the map)
});
