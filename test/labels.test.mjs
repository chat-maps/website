import { test } from "node:test";
import assert from "node:assert/strict";
import { labelPoints, labelGeoJSON, polygonLabelPoint, labelColor } from "../js/map/core/labels.js";
import { buildSVG } from "../js/map/core/svg.js";

const f = (name, geometry) => ({ type: "Feature", properties: name ? { name } : {}, geometry });
const box = ([w, s, e, n]) => [[w, s], [e, s], [e, n], [w, n], [w, s]];

test("polygon label points sit well inside, away from holes and notches", () => {
  // An L shape: the label must not land in the missing corner.
  const L = [[[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10], [0, 0]]];
  const [x, y] = polygonLabelPoint(L);
  assert.ok(x < 2 || y < 2, `(${x}, ${y}) is in the notch`);
  // A square with a big hole in the middle.
  const [hx, hy] = polygonLabelPoint([box([0, 0, 10, 10]), box([2, 2, 8, 8])]);
  assert.ok(!(hx > 2 && hx < 8 && hy > 2 && hy < 8), "in the hole");
});

test("polygon label points are the point farthest from the edges", () => {
  const near = ([x, y], [ex, ey], tol) => assert.ok(Math.abs(x - ex) < tol && Math.abs(y - ey) < tol, `(${x}, ${y}) should be near (${ex}, ${ey})`);
  near(polygonLabelPoint([box([0, 0, 10, 10])]), [5, 5], 0.05);
  // Long and thin: the middle, on the centre line.
  near(polygonLabelPoint([box([0, 0, 20, 1])]), [10, 0.5], 1);
  assert.ok(Math.abs(polygonLabelPoint([box([0, 0, 20, 1])])[1] - 0.5) < 0.01);
  // A big square joined to a small one: in the big one's middle.
  near(polygonLabelPoint([[[0, 0], [10, 0], [10, 4], [14, 4], [14, 6], [10, 6], [10, 10], [0, 10], [0, 0]]]), [5, 5], 0.1);
  // Fast on a detailed outline (a 5,000-point circle).
  const circle = [...Array(5001).keys()].map((i) => [Math.cos((i / 5000) * 2 * Math.PI), Math.sin((i / 5000) * 2 * Math.PI)]);
  const t0 = performance.now();
  near(polygonLabelPoint([circle]), [0, 0], 0.01);
  assert.ok(performance.now() - t0 < 500, "took too long");
});

test("one label per named feature; unnamed ones are skipped", () => {
  const fc = { type: "FeatureCollection", features: [
    f("Kitchener Centre", { type: "MultiPolygon", coordinates: [[box([0, 0, 1, 1])], [box([5, 5, 9, 9])]] }),
    f("Library", { type: "Point", coordinates: [3, 3] }),
    f(null, { type: "Point", coordinates: [4, 4] }),
  ] };
  const pts = labelPoints(fc);
  assert.deepEqual(pts.map((p) => [p.name, p.kind]), [["Kitchener Centre", "area"], ["Library", "point"]]);
  assert.ok(pts[0].coordinates[0] > 5, "labels the bigger part of a multipolygon");
  const river = { type: "FeatureCollection", features: [f("Grand River", { type: "LineString", coordinates: [[0, 0], [1, 1], [2, 2]] })] };
  assert.deepEqual(labelPoints(river)[0].coordinates, [1, 1]);
  assert.equal(labelGeoJSON(river).features[0].geometry.type, "LineString", "lines stay lines, for labels along them");
});

test("in a layer of lines with areas (ski runs), the areas are a backdrop: no label, dot or outline", async () => {
  const { backdropAreas } = await import("../js/map/core/labels.js");
  const { smallAreaMarkers } = await import("../js/map/core/markers.js");
  const { buildSVG } = await import("../js/map/core/svg.js");
  const run = f("L'Aity", { type: "LineString", coordinates: [[0.1, 0.1], [0.2, 0.2]] });
  const area = f("L'Aity", { type: "Polygon", coordinates: [box([0.1, 0.1, 0.1001, 0.1001])] });
  const runs = { type: "FeatureCollection", features: [run, area] };
  const parks = { type: "FeatureCollection", features: [area] };
  assert.equal(backdropAreas(runs), true);
  assert.equal(backdropAreas(parks), false);
  // A few parks mapped as open ways: still a layer of areas (issue #355).
  const open = f("Egan Chutes", { type: "LineString", coordinates: [[0.3, 0.3], [0.4, 0.4]] });
  const areas = [1, 2, 3].map((i) => f(`Park ${i}`, { type: "Polygon", coordinates: [box([i, i, i + 0.1, i + 0.1])] }));
  assert.equal(backdropAreas({ type: "FeatureCollection", features: [open, ...areas] }), false);
  assert.deepEqual(labelPoints(runs).map((p) => p.kind), ["line"]);
  assert.equal(labelPoints(parks)[0].kind, "area");
  const px = ([x, y]) => [x * 1000, y * 1000];
  assert.equal(smallAreaMarkers(runs, px, 20).features.length, 0);
  assert.equal(smallAreaMarkers(parks, px, 20).features.length, 1);
  const big = f("x", { type: "Polygon", coordinates: [box([0.3, 0.3, 0.6, 0.6])] });
  const style = { color: "#dc2626", width: 2, dash: false, fill: true, visible: true, labels: false };
  const svg = (features, s = style) => buildSVG({ title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500, layers: [{ id: "L1", label: "x", style: s, geojson: { type: "FeatureCollection", features } }] });
  assert.match(svg([run, big]), /fill-opacity="0.18" fill-rule="evenodd" stroke="none"/);
  assert.match(svg([big]), /fill-opacity="0.18" fill-rule="evenodd" stroke="#dc2626"/);
  assert.doesNotMatch(svg([run, big], { ...style, fill: false }), /fill-opacity="0.18"/); // "areas" off: not drawn
});

test("label colour is the layer colour, darker", () => {
  assert.equal(labelColor("#ffffff"), "#8c8c8c");
  assert.equal(labelColor("nonsense"), "#333333");
});

test("SVG export draws labels only when on, and drops overlapping ones", () => {
  const geojson = { type: "FeatureCollection", features: [
    f("Alpha", { type: "Point", coordinates: [0.5, 0.5] }),
    f("Alpha again", { type: "Point", coordinates: [0.5001, 0.5] }),
    f("Beta", { type: "Point", coordinates: [0.2, 0.2] }),
  ] };
  const layer = (labels) => ({ id: "L1", label: "x", geojson, style: { color: "#3366cc", width: 2, dash: false, fill: false, visible: true, labels } });
  const args = { title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500 };
  assert.ok(!buildSVG({ ...args, layers: [layer(false)] }).includes(">Alpha<"));
  const svg = buildSVG({ ...args, layers: [layer(true)] });
  assert.ok(svg.includes(">Alpha<") && svg.includes(">Beta<"));
  assert.ok(!svg.includes(">Alpha again<"), "overlaps Alpha");
});

test("SVG: where labels collide, the layer with fewer labels wins", () => {
  const style = { color: "#3366cc", width: 2, dash: false, fill: false, visible: true, labels: true };
  const many = { id: "L1", label: "parks", style, geojson: { type: "FeatureCollection", features: [
    f("Park A", { type: "Point", coordinates: [0.5, 0.5] }), f("Park B", { type: "Point", coordinates: [0.1, 0.1] }) ] } };
  const few = { id: "L2", label: "ridings", style, geojson: { type: "FeatureCollection", features: [
    f("Riding", { type: "Polygon", coordinates: [box([0.48, 0.48, 0.56, 0.52])] }) ] } };
  const svg = buildSVG({ title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500, layers: [many, few] });
  assert.ok(svg.includes(">Riding<") && !svg.includes(">Park A<") && svg.includes(">Park B<"));
});

test("line parts that meet end to end are joined for labels; routes go by number", () => {
  const route = { type: "Feature", properties: { type: "route", ref: "7", name: "7 - King" }, geometry: { type: "MultiLineString", coordinates: [
    [[1, 0], [2, 0]], [[3, 0], [2, 0]], [[0, 0], [1, 0]], [[9, 9], [10, 10]],
  ] } };
  const [l] = labelPoints({ type: "FeatureCollection", features: [route] });
  assert.equal(l.name, "7");
  assert.deepEqual(l.line.coordinates, [[[0, 0], [1, 0], [2, 0], [3, 0]], [[9, 9], [10, 10]]]);
});
