import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { direction, directedLayer, markDirections, arrowsAlong } from "../js/map/core/direction.js";
import { buildSVG } from "../js/map/core/svg.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec, applyActions } from "../js/map/core/spec.js";
import { parseRequest } from "../js/map/core/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("which way a line goes, where OSM says", () => {
  assert.equal(direction({ waterway: "river" }), 1);
  assert.equal(direction({ highway: "primary", oneway: "yes" }), 1);
  assert.equal(direction({ highway: "primary", oneway: "-1" }), -1);
  assert.equal(direction({ highway: "primary", oneway: "no" }), 0);
  assert.equal(direction({ highway: "primary" }), 0);
  assert.equal(direction({ type: "route", route: "bus" }), 0);
  // Lifts and runs: their plugins' slope, on their layers; they're drawn the way they go.
  assert.equal(direction({ aerialway: "chair_lift" }), 0);
  const one = (props, tags) => markDirections({ features: [{ properties: { ...props } }] }, { tags }).features[0].properties._dir;
  assert.equal(one({ aerialway: "chair_lift" }, { aerialway: "*" }), 1); // drawn bottom to top
  assert.equal(one({ "piste:type": "downhill" }, { "piste:type": "downhill" }), 1); // drawn downhill
  assert.equal(one({ aerialway: "chair_lift" }, { highway: "*" }), undefined);
});

test("lift, run and waterway layers start with arrows; parks and bus routes don't", () => {
  const spec = emptySpec();
  for (const t of ["ski lifts", "ski runs", "rivers", "parks", "bus routes"]) applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
  assert.deepEqual(spec.layers.map((l) => [l.label, l.style.arrows]), [["ski lifts", true], ["ski runs", true], ["rivers", true], ["parks", false], ["bus routes", false]]);
  assert.equal(directedLayer({ highway: "*", oneway: "yes" }), true);
});

test("arrows every spacing along a line, pointing the way it goes", () => {
  const a = arrowsAlong([[0, 0], [100, 0], [100, 100]], 70);
  assert.deepEqual(a.map((x) => [x.x, x.y, x.angle]), [[35, 0, 0], [100, 5, 90], [100, 75, 90]]);
  assert.equal(arrowsAlong([[0, 0], [100, 0]], 70, -1)[0].angle, 180);
  assert.deepEqual(arrowsAlong([[0, 0], [10, 0]], 70), []);
});

test("the picture has the arrows, only on lines that go one way, only when on", () => {
  // A lift on a lifts layer; a road (no oneway) on a roads layer.
  const lift = markDirections({ features: [{ type: "Feature", properties: { aerialway: "chair_lift" }, geometry: { type: "LineString", coordinates: [[0.1, 0.5], [0.9, 0.5]] } }] }, { tags: { aerialway: "*" } });
  const road = markDirections({ features: [{ type: "Feature", properties: { highway: "primary" }, geometry: { type: "LineString", coordinates: [[0.1, 0.2], [0.9, 0.2]] } }] }, { tags: { highway: "*" } });
  const fc = { type: "FeatureCollection", features: [...lift.features, ...road.features] };
  const layer = (arrows) => ({ id: "L1", label: "x", geojson: fc, style: { color: "#dc2626", width: 2, dash: false, fill: false, visible: true, labels: false, arrows } });
  const args = { title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500 };
  const svg = buildSVG({ ...args, layers: [layer(true)] });
  const arrows = svg.match(/<polygon[^>]*rotate\((-?\d+)\)/g) || [];
  assert.equal(arrows.length, 6); // 400px of lift / 70
  assert.ok(arrows.every((s) => s.includes("rotate(0)")));
  assert.equal((buildSVG({ ...args, layers: [layer(false)] }).match(/<polygon/g) || []).length, 0);
});
