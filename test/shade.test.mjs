// Shaded areas (style.shade): choropleths, filled strongly, under the other layers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSVG, drawOrder, swatchSVG, swatchColors, SHADE_OPACITY, AREA_OPACITY, subRowKind } from "../js/map/core/svg.js";

const square = (x, y, d = 0.2) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const style = (extra = {}) => ({ color: "#2563eb", width: 2, dash: false, fill: true, labels: false, visible: true, outline: true, ...extra });
const layer = (id, s, geometry) => ({ id, label: id, style: s, geojson: { type: "FeatureCollection", features: [{ type: "Feature", properties: { "@type": "way", "@id": 1 }, geometry }] } });

test("shaded layers are drawn first, the rest in their order", () => {
  const ls = [{ id: "a", style: {} }, { id: "b", style: { shade: true } }, { id: "c", style: {} }, { id: "d", style: { shade: true } }];
  assert.deepEqual(drawOrder(ls).map((l) => l.id), ["b", "d", "a", "c"]);
});

test("the picture: a shaded layer under a layer above it in the list, filled strongly with white borders", () => {
  const parks = layer("parks", style(), square(0.1, 0.1));
  const shaded = layer("renters", style({ shade: true, color: "#7c3aed" }), square(0.4, 0.4));
  const svg = buildSVG({ title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500, layers: [parks, shaded] });
  assert.ok(svg.indexOf('id="renters"') < svg.indexOf('id="parks"'), "shaded drawn first");
  const group = (id) => svg.slice(svg.indexOf(`id="${id}"`), svg.indexOf("</g>", svg.indexOf(`id="${id}"`)));
  assert.match(group("renters"), new RegExp(`fill-opacity="${SHADE_OPACITY}"[^>]*stroke="#fff"`));
  assert.match(group("parks"), new RegExp(`fill-opacity="${AREA_OPACITY}"[^>]*stroke="#2563eb"`));
});

test("legend: a shaded swatch is filled strongly; an area layer's classes get area swatches", () => {
  assert.match(swatchSVG("area", style({ shade: true })), new RegExp(`<rect[^>]*fill-opacity="${SHADE_OPACITY}"`));
  assert.equal(subRowKind("area"), "area");
  assert.equal(subRowKind("line"), "line");
  assert.equal(subRowKind("point"), "point", "a point layer's classes as dots, as it's drawn");
});

test("shaded areas too small to see get no dot: they're part of the patchwork, in their figure's colour", () => {
  const tiny = (id, x) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[x, 0.5], [x + 0.001, 0.5], [x + 0.001, 0.501], [x, 0.501], [x, 0.5]]] }, properties: { "@id": id } });
  const layer = (shade) => ({ id: "L1", label: "areas", style: { color: "#dc2626", width: 2, fill: true, visible: true, shade }, geojson: { type: "FeatureCollection", features: [tiny("a", 0.2), tiny("b", 0.6)] } });
  const dots = (svg) => (svg.match(/<circle/g) || []).length;
  const opts = { title: "t", bounds: [0, 0, 1, 1], width: 500, height: 500, legend: false };
  assert.ok(dots(buildSVG({ ...opts, layers: [layer(false)] })) >= 2); // parks, buildings: a dot each
  assert.equal(dots(buildSVG({ ...opts, layers: [layer(true)] })), 0);
});

test("a shaded layer's swatch is its figure's colours, low to high; not its own colour", () => {
  const field = { key: "census.x", type: "number", classes: [{ value: 0, color: "#fde725" }, { value: 1, color: "#21918c" }, { value: 2, color: "#440154" }, { value: "none", color: "#c8c8c8" }] };
  const style = { color: "#dc2626", width: 2, shade: true, colorBy: "census.x" };
  const colors = swatchColors(style, { type: "FeatureCollection", features: [] }, [field]);
  assert.deepEqual(colors, ["#fde725", "#21918c", "#440154"]);
  const sw = swatchSVG("area", style, colors);
  assert.doesNotMatch(sw, /#dc2626/);
  assert.equal((sw.match(/<rect/g) || []).length, 3);
});
