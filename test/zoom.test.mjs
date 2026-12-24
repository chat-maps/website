import { test } from "node:test";
import assert from "node:assert/strict";
import { zoomFactor, byZoom, ZOOM_REF } from "../js/map/core/zoom.js";
import { buildSVG } from "../js/map/core/svg.js";

test("sizes by zoom: as set at neighbourhood zoom, half at 10, double at 16, within limits", () => {
  assert.equal(zoomFactor(ZOOM_REF), 1);
  assert.ok(Math.abs(zoomFactor(10) - 0.5) < 1e-9);
  assert.ok(Math.abs(zoomFactor(16) - 2) < 1e-9);
  assert.equal(zoomFactor(3), 0.35);
  assert.equal(zoomFactor(20), 2.5);
});

test("a MapLibre value by zoom: a stop at each whole zoom, expressions kept", () => {
  const v = byZoom((f) => 2 * f);
  assert.deepEqual(v.slice(0, 3), ["interpolate", ["linear"], ["zoom"]]);
  assert.equal(v[v.indexOf(13) + 1], 2);
  assert.equal(v[v.indexOf(10) + 1], 1);
  assert.deepEqual(byZoom((f) => ["*", ["get", "w"], f])[v.indexOf(13) + 1], ["*", ["get", "w"], 1]);
});

test("the picture's lines are as wide as on screen at its zoom, and arrows only from zoom 12", () => {
  const lift = { type: "Feature", properties: { _dir: 1 }, geometry: { type: "LineString", coordinates: [[0, 0], [0.01, 0.01]] } };
  const layer = { id: "L1", label: "lifts", style: { color: "#9333ea", width: 2, visible: true, arrows: true, fill: true }, geojson: { type: "FeatureCollection", features: [lift] } };
  const svg = (zoom) => buildSVG({ bounds: [-0.001, -0.001, 0.011, 0.011], width: 400, height: 400, layers: [layer], legend: false, zoom });
  const stroke = (s) => Number(/<path d="[^"]*" stroke="#9333ea" stroke-width="([\d.]+)"/.exec(s)[1]);
  assert.equal(stroke(svg(13)), 2);
  assert.equal(stroke(svg(10)), 1);
  assert.equal(stroke(svg(null)), 2); // no zoom given: as the layer says
  assert.ok(svg(13).includes("<polygon"), "arrows at 13");
  assert.ok(!svg(11).includes("<polygon"), "no arrows at 11");
});
