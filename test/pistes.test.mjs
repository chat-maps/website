import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pisteColor } from "../js/map/plugins/pistes/runs.js";
import { middleOf, isBackcountry } from "../js/map/plugins/pistes/index.js";
import { enrichLayer, applyStyleFields, classesPresent, fieldByKey } from "../js/map/plugins/index.js";
import { labelText, ownColor, labelGeoJSON, labelColor } from "../js/map/core/labels.js";
import { smallAreaMarkers } from "../js/map/core/markers.js";
import { titleOf } from "../js/map/core/featureinfo.js";
import { buildSVG, legendSize } from "../js/map/core/svg.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec, applyActions } from "../js/map/core/spec.js";
import { parseRequest } from "../js/map/core/parse.js";
import { throughPlugins, SKI_RUNS } from "./plugins.helper.mjs";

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
const STYLE = { color: "#999999", width: 2, dash: false, fill: true, visible: true, labels: false, colorBy: "pistes.difficulty" };
// The pistes plugin's facts (js/map/plugins/pistes/index.js), and the colours drawn from them.
async function annotatePistes(features, bbox, style = STYLE) {
  const r = await enrichLayer(features, { tags: { "piste:type": "downhill" } }, { bbox });
  applyStyleFields({ features }, style, r.fields);
  return r.fields;
}

test("runs get their difficulty's colour, drawn and on the legend; a run's own OSM colour wins", async () => {
  const fc = { type: "FeatureCollection", features: [run({ "piste:difficulty": "advanced" }), run({ "piste:difficulty": "easy" }), run({}), run({ "piste:difficulty": "easy", colour: "#ff00ff" })] };
  const fields = await annotatePistes(fc.features, [6.8, 46.2, 6.9, 46.3]);
  assert.equal(ownColor(fc.features[1].properties), "#2563eb");
  assert.equal(ownColor(fc.features[2].properties), "#78716c"); // no difficulty: grey, not the layer's colour
  assert.equal(ownColor(fc.features[3].properties), "#ff00ff");
  assert.deepEqual(classesPresent(fc, fieldByKey("pistes.difficulty", fields)).map((d) => d.label), ["Easy", "Advanced", "Not given"]);
  const layer = { id: "L1", label: "Ski runs", geojson: fc, fields, style: STYLE };
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500, layers: [layer], legend: true });
  assert.ok(svg.includes('stroke="#2563eb"') && svg.includes('stroke="#111111"'));
  assert.ok(svg.includes(">Easy<") && svg.includes(">Advanced<"));
  const plain = { ...layer, style: { ...layer.style, colorBy: "" } };
  assert.ok(legendSize({ title: "t", layers: [layer] }).h > legendSize({ title: "t", layers: [plain] }).h);
});

test("a run area is drawn in its difficulty's colour", async () => {
  const area = run({ "piste:difficulty": "intermediate" }, undefined);
  area.geometry = { type: "Polygon", coordinates: [[[6.83, 46.26], [6.85, 46.26], [6.85, 46.28], [6.83, 46.26]]] };
  await annotatePistes([area], [6.8, 46.2, 6.9, 46.3]);
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500,
    layers: [{ id: "L1", label: "Ski runs", geojson: { type: "FeatureCollection", features: [area] }, style: STYLE }] });
  assert.ok(svg.includes('fill="#dc2626"'));
});

test("runs named only by piste:name are labelled and titled with it", async () => {
  const run = (p) => ({ type: "Feature", properties: { "piste:type": "downhill", ...p }, geometry: null });
  const [lac, real] = (await throughPlugins([run({ "piste:name": "Le Lac" }), run({ name: "Real", "piste:name": "Other" })], SKI_RUNS)).features;
  assert.equal(labelText(lac.properties), "Le Lac");
  assert.equal(labelText(real.properties), "Real");
  assert.equal(titleOf(lac.properties), "Le Lac");
  assert.equal(labelText({ "piste:name": "Le Lac" }), ""); // (not on a ski runs layer: no plugin names it)
});

test("a ski runs layer starts in difficulty colours, like routes in theirs", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "ski runs"), "ski runs");
  assert.equal(spec.layers[0].style.colorBy, "pistes.difficulty");
  assert.equal(spec.layers[0].style.routeColors, false);
  const red = emptySpec();
  applyActions(catalog, red, parseRequest(catalog, red, "ski runs in red"), "ski runs in red");
  assert.equal(red.layers[0].style.colorBy, "");
});

test("a run's area label and its dot when small are in the run's colour, not the layer's", async () => {
  const area = run({ name: "La Belette", "piste:difficulty": "novice" });
  area.geometry = { type: "Polygon", coordinates: [[[6.83, 46.26], [6.8301, 46.26], [6.8301, 46.2601], [6.83, 46.26]]] };
  await annotatePistes([area], [6.8, 46.2, 6.9, 46.3]);
  const fc = { type: "FeatureCollection", features: [area] };
  assert.equal(labelGeoJSON(fc).features[0].properties._lcolor, labelColor("#16a34a"));
  assert.equal(smallAreaMarkers(fc, ([x, y]) => [x * 1000, y * 1000], 20).features[0].properties._colour, "#16a34a");
  const svg = buildSVG({ title: "t", bounds: [6.8, 46.2, 6.9, 46.3], width: 500, height: 500,
    layers: [{ id: "L1", label: "Ski runs", geojson: fc, style: { ...STYLE, color: "#dc2626", labels: true } }] });
  assert.match(svg.match(/<circle[^>]*>/)[0], /fill="#16a34a"/); // the dot (the legend's swatch comes after)
});

test("a run mapped twice, as its pieces and as a route over them, is drawn as the pieces: the route isn't, nor its arrows", async () => {
  const a = [6.83, 46.26], b = [6.84, 46.27], c = [6.85, 46.28], d = [6.86, 46.29];
  const pieces = [run({ "@type": "way", "@id": 1, "piste:difficulty": "novice", _dir: 1 }, [a, b]), run({ "@type": "way", "@id": 2, "piste:difficulty": "easy", _dir: 1 }, [b, c])];
  const route = run({ "@type": "relation", "@id": 9, type: "route", route: "piste", name: "Les Favières", _dir: 1 }, [a, b, c]);
  const alone = run({ "@type": "relation", "@id": 10, type: "route", route: "piste", name: "Seule" }, [c, d]); // its pieces not mapped as runs
  const fc = { type: "FeatureCollection", features: [route, ...pieces, alone] };
  const fields = await annotatePistes(fc.features, [6.8, 46.2, 6.9, 46.3]);
  assert.equal(route.properties._hidden, true);
  assert.equal(alone.properties._hidden, undefined);
  const layer = { id: "L1", label: "Ski runs", geojson: fc, fields, outside: { features: [] }, style: { ...STYLE, color: "#dc2626", arrows: true } };
  const svg = buildSVG({ bounds: [6.82, 46.25, 6.87, 46.3], width: 500, height: 500, layers: [layer], legend: false });
  const strokes = [...svg.matchAll(/<path d="[^"]*" stroke="(#[0-9a-f]+)"/g)].map((m) => m[1]);
  assert.deepEqual(strokes.sort(), ["#16a34a", "#2563eb", "#78716c"]); // the pieces, and the route drawn alone (grey); not the doubled route
  const arrows = new Set([...svg.matchAll(/<polygon [^>]*fill="(#[0-9a-f]+)"/g)].map((m) => m[1]));
  assert.ok(arrows.size > 0);
  assert.deepEqual([...arrows].filter((c) => !["#16a34a", "#2563eb"].includes(c)), [], "arrows only in the pieces' colours");
});

// ---------- the ski area each run is in (#386) ----------
const skiRun = (id, coords, props = {}) => ({ type: "Feature", properties: { "@type": "way", "@id": id, "piste:type": "downhill", "piste:difficulty": "easy", ...props }, geometry: { type: "LineString", coordinates: coords } });
const square = (w, s, e, n) => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });

test("ski runs: the ski area each is in, by its middle; others not in one (#386)", async () => {
  const resort = { type: "Feature", properties: { "@type": "way", "@id": 100, landuse: "winter_sports", name: "Whistler Blackcomb" }, geometry: square(-123.0, 50.0, -122.9, 50.1) };
  const hill = { type: "Feature", properties: { "@type": "way", "@id": 101, landuse: "recreation_ground", sport: "skiing" }, geometry: square(-122.5, 50.0, -122.4, 50.1) };
  const runs = [
    skiRun(1, [[-122.95, 50.05], [-122.94, 50.04], [-122.93, 50.03]], { name: "Peak to Creek" }),
    skiRun(2, [[-122.45, 50.05], [-122.44, 50.04]]),
    skiRun(3, [[-121.5, 50.5], [-121.49, 50.49], [-121.48, 50.48]], { name: "Backcountry line" }),
    // Mostly in the resort, its middle too, though it ends outside.
    skiRun(4, [[-122.95, 50.09], [-122.94, 50.05], [-122.93, 50.02], [-122.85, 49.95]]),
  ];
  const asked = [];
  const osm = async (boxes, rules) => (asked.push({ boxes, rules }), [resort, hill]);
  const layer = { id: "L1", label: "ski runs", tags: { "piste:type": "downhill" }, style: {} };
  await enrichLayer(runs, layer, { bbox: [-124, 49, -120, 51], osm });
  const facts = runs.map((r) => [r.properties["@id"], r.properties["_pistes.inArea"], r.properties["_pistes.area"]]);
  assert.deepEqual(facts, [[1, "yes", "Whistler Blackcomb"], [2, "yes", undefined], [3, "no", undefined], [4, "yes", "Whistler Blackcomb"]]);
  // Looked for round the runs, not across the whole box: the backcountry run's
  // box is apart from the resort's.
  assert.ok(asked[0].boxes.length >= 2, JSON.stringify(asked[0].boxes));
  assert.ok(asked[0].boxes.every(([w, s, e, n]) => e - w < 0.1 && n - s < 0.1));
  assert.ok(asked[0].rules.some((r) => r.landuse === "winter_sports"));
});

test("ski runs: a run's middle is its longest piece's, or a point's or an area's", () => {
  assert.deepEqual(middleOf({ type: "LineString", coordinates: [[0, 0], [1, 1], [2, 2]] }), [1, 1]);
  assert.deepEqual(middleOf({ type: "MultiLineString", coordinates: [[[9, 9], [8, 8]], [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]] }), [2, 2]);
  // Runs mapped as points or areas (a tenth of British Columbia's): theirs.
  assert.deepEqual(middleOf({ type: "Point", coordinates: [5, 6] }), [5, 6]);
  assert.deepEqual(middleOf({ type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] }), [1, 1]);
  assert.deepEqual(middleOf({ type: "GeometryCollection", geometries: [{ type: "LineString", coordinates: [[0, 0], [1, 1], [2, 2]] }] }), [1, 1]);
  assert.equal(middleOf(null), null);
});

test("ski runs: backcountry or freeride by their own tags, in a ski area or not (#386)", async () => {
  assert.ok(isBackcountry({ "piste:grooming": "backcountry", "piste:difficulty": "advanced" }));
  assert.ok(isBackcountry({ "piste:difficulty": "freeride" }));
  assert.ok(isBackcountry({ "piste:difficulty": "extreme" }));
  assert.ok(!isBackcountry({ "piste:grooming": "classic", "piste:difficulty": "expert" }));
  assert.ok(!isBackcountry({ "piste:grooming": "mogul" }));
  // A cat-skiing operation mapped as a ski area: its runs in it, and backcountry.
  const cat = { type: "Feature", properties: { "@type": "way", "@id": 7, landuse: "winter_sports", name: "Island Lake Cat Skiing", access: "private" }, geometry: square(-115.23, 49.48, -115.14, 49.54) };
  const runs = [skiRun(1, [[-115.2, 49.5], [-115.19, 49.49]], { "piste:difficulty": "freeride", "piste:grooming": "backcountry" }), skiRun(2, [[-115.2, 49.52], [-115.19, 49.51]])];
  await enrichLayer(runs, { id: "L1", label: "ski runs", tags: { "piste:type": "downhill" }, style: {} }, { bbox: [-116, 49, -115, 50], osm: async () => [cat] });
  assert.deepEqual(runs.map((r) => [r.properties["_pistes.inArea"], r.properties["_pistes.backcountry"]]), [["yes", "yes"], ["yes", "no"]]);
});
