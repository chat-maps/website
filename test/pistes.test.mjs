import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pisteColor, annotatePistes, difficultiesIn } from "../js/pistes.js";
import { labelText, ownColor, labelGeoJSON, labelColor } from "../js/labels.js";
import { smallAreaMarkers } from "../js/markers.js";
import { titleOf } from "../js/featureinfo.js";
import { buildSVG, legendSize } from "../js/svg.js";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec, applyActions } from "../js/spec.js";
import { parseRequest } from "../js/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const CHATEL = [6.84, 46.27];
const WHISTLER = [-122.95, 50.11];

test("difficulty colours follow the region: blue/red/black in Europe, green/blue/black elsewhere", () => {
  assert.equal(pisteColor("easy", CHATEL), "#2563eb");
  assert.equal(pisteColor("intermediate", CHATEL), "#dc2626");
  assert.equal(pisteColor("easy", WHISTLER), "#16a34a");
  assert.equal(pisteColor("intermediate", WHISTLER), "#2563eb");
  assert.equal(pisteColor("advanced", WHISTLER), pisteColor("advanced", CHATEL));
  assert.equal(pisteColor("nonsense", CHATEL), "");
});

const run = (props, coords = [[6.83, 46.26], [6.85, 46.28]]) => ({ type: "Feature", properties: { "piste:type": "downhill", ...props }, geometry: { type: "LineString", coordinates: coords } });

test("runs get their difficulty's colour, drawn and on the legend; a run's own OSM colour wins", () => {
  const fc = { type: "FeatureCollection", features: [run({ "piste:difficulty": "advanced" }), run({ "piste:difficulty": "easy" }), run({}), run({ "piste:difficulty": "easy", colour: "#ff00ff" })] };
  annotatePistes(fc.features, [6.8, 46.2, 6.9, 46.3]);
  assert.equal(ownColor(fc.features[1].properties), "#2563eb");
  assert.equal(ownColor(fc.features[2].properties), "");
  assert.equal(ownColor(fc.features[3].properties), "#ff00ff");
  assert.deepEqual(difficultiesIn(fc).map((d) => d.label), ["Easy", "Advanced"]);
  const layer = { id: "L1", label: "Ski runs", geojson: fc, style: { color: "#999999", width: 2, dash: false, fill: true, visible: true, labels: false, routeColors: true } };
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500, layers: [layer], legend: true });
  assert.ok(svg.includes('stroke="#2563eb"') && svg.includes('stroke="#111111"'));
  assert.ok(svg.includes(">Easy<") && svg.includes(">Advanced<"));
  const plain = { ...layer, style: { ...layer.style, routeColors: false } };
  assert.ok(legendSize({ title: "t", layers: [layer] }).h > legendSize({ title: "t", layers: [plain] }).h);
});

test("a run area is drawn in its difficulty's colour", () => {
  const area = run({ "piste:difficulty": "intermediate" }, undefined);
  area.geometry = { type: "Polygon", coordinates: [[[6.83, 46.26], [6.85, 46.26], [6.85, 46.28], [6.83, 46.26]]] };
  annotatePistes([area], [6.8, 46.2, 6.9, 46.3]);
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500,
    layers: [{ id: "L1", label: "Ski runs", geojson: { type: "FeatureCollection", features: [area] }, style: { color: "#999999", width: 2, dash: false, fill: true, visible: true, labels: false, routeColors: true } }] });
  assert.ok(svg.includes('fill="#dc2626"'));
});

test("runs named only by piste:name are labelled and titled with it", () => {
  assert.equal(labelText({ "piste:name": "Le Lac" }), "Le Lac");
  assert.equal(labelText({ name: "Real", "piste:name": "Other" }), "Real");
  assert.equal(titleOf({ "piste:name": "Le Lac", "piste:type": "downhill" }), "Le Lac");
});

test("a ski runs layer starts in difficulty colours, like routes in theirs", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "ski runs"), "ski runs");
  assert.equal(spec.layers[0].style.routeColors, true);
  const red = emptySpec();
  applyActions(catalog, red, parseRequest(catalog, red, "ski runs in red"), "ski runs in red");
  assert.equal(red.layers[0].style.routeColors, false);
});

test("a run's area label and its dot when small are in the run's colour, not the layer's", () => {
  const area = run({ name: "La Belette", "piste:difficulty": "novice" });
  area.geometry = { type: "Polygon", coordinates: [[[6.83, 46.26], [6.8301, 46.26], [6.8301, 46.2601], [6.83, 46.26]]] };
  annotatePistes([area], [6.8, 46.2, 6.9, 46.3]);
  const fc = { type: "FeatureCollection", features: [area] };
  assert.equal(labelGeoJSON(fc).features[0].properties._lcolor, labelColor("#16a34a"));
  assert.equal(smallAreaMarkers(fc, ([x, y]) => [x * 1000, y * 1000], 20).features[0].properties._colour, "#16a34a");
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500,
    layers: [{ id: "L1", label: "Ski runs", geojson: fc, style: { color: "#dc2626", width: 2, dash: false, fill: true, visible: true, labels: true, routeColors: true } }] });
  assert.match(svg.match(/<circle[^>]*>/)[0], /fill="#16a34a"/); // the dot (the legend's swatch comes after)
});
