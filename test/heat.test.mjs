// Heatmaps (js/map/core/heat.js): a point layer drawn as a density of a field,
// so many per km² at every zoom; its legend, saved maps and PNG half.
import { test } from "node:test";
import assert from "node:assert/strict";
import { heatRadius, heatIntensity, heatTop, niceCeil, groundRadius, HEAT_RADIUS_M, MIN_PX } from "../js/map/core/heat.js";
import { legendSubRows, drawOrder, buildSVG, swatchSVG } from "../js/map/core/svg.js";
import { fitFields, applyStyleFields } from "../js/map/plugins/index.js";
import { fromDoc, toDoc } from "../js/map/core/mapdoc.js";
import { pluginLayer } from "../js/map/core/spec.js";

// A MapLibre interpolate expression's value at an integer zoom stop.
const at = (expr, z) => expr[expr.indexOf(z, 3) + 1];

test("the radius is the same on the ground when zoomed in (twice the pixels a zoom in); never under MIN_PX zoomed out", () => {
  const r = heatRadius(48.4);
  assert.ok(Math.abs(at(r, 15) / at(r, 14) - 2) < 1e-9);
  // At zoom 14, 48.4° N: 400 m is 400 / (40075016.686 × cos 48.4° / (512 × 2^14)) px.
  assert.ok(Math.abs(at(r, 14) - 400 / ((40075016.686 * Math.cos((48.4 * Math.PI) / 180)) / (512 * 2 ** 14))) < 1e-6);
  // A whole city at zoom 10: 400 m would be ~7 px, specks; it's MIN_PX, wider on the ground.
  assert.equal(at(r, 10), MIN_PX);
  assert.ok(groundRadius(48.4, 10) > HEAT_RADIUS_M);
  assert.equal(groundRadius(48.4, 15), HEAT_RADIUS_M);
});

test("the intensity makes the top density 1 (the top colour) at every zoom, the kernel wider or not", () => {
  // One even sheet of `d` people per km² adds up to d × the kernel's area (km²); times
  // MapLibre's GAUSS × intensity, it's d / top.
  for (const z of [8, 10, 12, 15, 18]) {
    const rKm = groundRadius(43.7, z) / 1000, area = (Math.PI * rKm * rKm) / 4.5;
    assert.ok(Math.abs(0.3989422804014327 * area * 5000 * at(heatIntensity(5000, 43.7), z) - 1) < 1e-9);
  }
});

test("the top: nice numbers; a sheet of people reads at about its density", () => {
  assert.deepEqual([0.7, 1, 1.3, 2.2, 3, 7, 10265, 4100].map(niceCeil), [0.8, 1, 1.5, 2.5, 3, 8, 12000, 5000]);
  // 100 m grid, 30 people at each point: 3,000 per km².
  const pts = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) pts.push([-123.4 + (i * 0.1) / 73.9, 48.4 + (j * 0.1) / 110.57, 30]);
  // About 3,000 inside (a point's own spot a little over), rounded up to the next round number.
  assert.ok([3000, 4000].includes(heatTop(pts)));
  assert.equal(heatTop(pts.map(([x, y]) => [x, y, 0])), 1);
});

const points = { type: "FeatureCollection", features: [
  { type: "Feature", geometry: { type: "Point", coordinates: [-123.36, 48.43] }, properties: { "_census.pop": 120 } },
  { type: "Feature", geometry: { type: "Point", coordinates: [-123.361, 48.431] }, properties: { "_census.pop": null } },
] };
const popField = { key: "census.pop", prop: "_census.pop", type: "number", label: "population", heat: { label: "people per km²" } };

test("weights from the field (none for no data); the legend says what the top colour is", () => {
  const style = { heat: "census.pop", color: "#123456", width: 2, visible: true };
  const fields = fitFields([popField], points.features);
  assert.ok(fields[0].top > 0);
  applyStyleFields(points, style, fields);
  assert.deepEqual(points.features.map((f) => f.properties._w), [120, 0]);
  const [row] = legendSubRows(style, points, [{ ...fields[0], top: 8000 }]);
  assert.equal(row.label, "0 – 8,000+ people per km²");
  assert.match(swatchSVG("point", style), /<rect/);
});

test("drawn under the rest, like shaded areas; left to the map's canvas in the picture", () => {
  const a = { id: "L1", style: {} }, h = { id: "L2", style: { heat: "census.pop" } };
  assert.deepEqual(drawOrder([a, h]).map((l) => l.id), ["L2", "L1"]);
  const svg = buildSVG({ title: "t", bounds: [-123.37, 48.42, -123.35, 48.44], width: 200, height: 200, legend: false,
    layers: [{ id: "L2", label: "people", style: { heat: "census.pop", visible: true, color: "#000", width: 2 }, geojson: points }] });
  assert.doesNotMatch(svg, /<circle/);
});

test("saved maps keep the heatmap; a census blocks layer starts as one", () => {
  const l = pluginLayer({ plugin: "census", level: "points", year: 2021 }, { label: "where people live" });
  assert.equal(l.style.heat, "census.pop");
  assert.equal(l.style.shade, false);
  const spec = { layers: [l], places: [], pins: [] };
  const back = fromDoc(JSON.parse(JSON.stringify(toDoc(spec)))).layers[0];
  assert.equal(back.style.heat, "census.pop");
});

test("a block's people spread over its points (a MultiPoint): each point weighs its share, and the top is as for the same points apart", () => {
  const style = { heat: "census.pop", color: "#123456", width: 2, visible: true };
  const coords = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) coords.push([-123.4 + (i * 0.1) / 73.9, 48.4 + (j * 0.1) / 110.57]);
  const block = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "MultiPoint", coordinates: coords }, properties: { "_census.pop": 30 * coords.length } }] };
  const apart = coords.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: { "_census.pop": 30 } }));
  const fields = fitFields([popField], block.features);
  assert.equal(fields[0].top, fitFields([popField], apart)[0].top);
  applyStyleFields(block, style, fields);
  assert.equal(block.features[0].properties._w, 30, "MapLibre adds each point at the feature's weight: its share");
});
