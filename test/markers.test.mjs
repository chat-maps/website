import { test } from "node:test";
import assert from "node:assert/strict";
import { smallAreaMarkers, markerSize } from "../js/map/core/markers.js";
import { buildSVG } from "../js/map/core/svg.js";

const sq = (x, y, d, id) => ({ type: "Feature", properties: { "@type": "way", "@id": id }, geometry: { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } });

test("areas smaller than the dot size on screen get a dot; bigger ones don't", () => {
  const fc = { type: "FeatureCollection", features: [sq(0, 0, 5, 1), sq(100, 100, 50, 2), { ...sq(0, 0, 1, 3), properties: { _outside: true } }, { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [1, 1] } }] };
  const m = smallAreaMarkers(fc, (c) => c, 20);
  assert.equal(m.features.length, 1);
  assert.deepEqual(m.features[0].geometry.coordinates, [2.5, 2.5]);
  assert.equal(m.features[0].properties._ref, "way/1");
  assert.equal(markerSize(2), 20);
  assert.equal(markerSize(12), 27);
});

test("the SVG draws a dot for a small area, as for a point", () => {
  const layer = (features) => ({ id: "L1", label: "x", style: { color: "#dc2626", width: 2, visible: true, fill: true, labels: false }, geojson: { type: "FeatureCollection", features } });
  const opts = { title: "", bounds: [-1, -1, 1, 1], width: 400, height: 400, legend: false };
  const tiny = buildSVG({ ...opts, layers: [layer([sq(0, 0, 0.0001, 1)])] });
  const big = buildSVG({ ...opts, layers: [layer([sq(-0.5, -0.5, 1, 2)])] });
  assert.match(tiny, /<circle/);
  assert.doesNotMatch(big, /<circle/);
});

test("the SVG can be drawn in two halves, the features and the overlay (for the PNG export's basemap labels between them)", () => {
  const layer = { id: "L1", label: "parks", style: { color: "#16a34a", width: 2, visible: true, fill: true, labels: false }, geojson: { type: "FeatureCollection", features: [sq(-0.5, -0.5, 1, 1)] } };
  const opts = { title: "T", bounds: [-1, -1, 1, 1], width: 400, height: 400, layers: [layer], pins: [{ lng: 0, lat: 0, label: "Here" }], credit: "© Basemap © OpenStreetMap contributors" };
  const features = buildSVG({ ...opts, only: "features" });
  const overlay = buildSVG({ ...opts, only: "overlay" });
  assert.match(features, /clip-path="url\(#view\)"[^]*stroke="#16a34a"/);
  assert.doesNotMatch(features, /© Basemap|>parks</);
  assert.match(overlay, />© Basemap © OpenStreetMap contributors</);
  assert.match(overlay, />parks</); // the legend
  assert.doesNotMatch(overlay, /clip-path="url\(#view\)"/); // no features
  for (const svg of [features, overlay]) assert.match(svg, /^<svg[^]*<\/svg>$/);
});

test("the legend goes in the corner asked for; at bottom right, above the credits", () => {
  const layer = { id: "L1", label: "parks", style: { color: "#16a34a", width: 2, visible: true, fill: true, labels: false }, geojson: { type: "FeatureCollection", features: [sq(-0.5, -0.5, 1, 1)] } };
  const at = (legendCorner) => buildSVG({ title: "T", bounds: [-1, -1, 1, 1], width: 400, height: 300, layers: [layer], legendCorner }).match(/id="legend"[^>]*translate\(([\d.-]+) ([\d.-]+)\)/).slice(1).map(Number);
  const [x, y] = at("tl");
  assert.deepEqual([x, y], [12, 12]);
  const [xr] = at("tr"), [, yb] = at("bl"), [, ybr] = at("br");
  assert.ok(xr > 200 && yb > 200);
  assert.ok(ybr < yb); // clear of the credits
});
