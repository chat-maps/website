// The SQL page's map colours (js/sqlpage/layers.js): #624.
import test from "node:test";
import assert from "node:assert/strict";
import { isBare, layerColors, rowKnobs, PALETTE, DEFAULT, REST, MAP_MAX, mapCut } from "../js/sqlpage/layers.js";

test("layers: each layer a palette colour, in the order first seen; a row's color over its layer's", () => {
  const { colors, legend } = layerColors(["name", "layer", "shape"], [["a", "parks", "{}"], ["b", "stops", "{}"], ["c", "parks", "{}"], ["d", null, "{}"]]);
  assert.deepEqual(colors, [PALETTE[0], PALETTE[1], PALETTE[0], DEFAULT]);
  assert.deepEqual(legend, [{ name: "parks", color: PALETTE[0] }, { name: "stops", color: PALETTE[1] }]);
  const given = layerColors(["layer", "color"], [["parks", "green"], ["stops", null], ["parks", null], ["stops", "#00f"], ["x", " "]]);
  assert.deepEqual(given.colors, ["green", "#00f", "green", "#00f", PALETTE[2]]);
  assert.deepEqual(given.legend.map((l) => l.color), ["green", "#00f", PALETTE[2]]);
});

test("layers: none, the default and no legend; a color alone, each row's; past the palette, grey", () => {
  assert.deepEqual(layerColors(["shape"], [["{}"]]), { colors: [DEFAULT], legend: [] });
  assert.deepEqual(layerColors(["color"], [["red"], [null]]), { colors: ["red", DEFAULT], legend: [] });
  const many = layerColors(["layer"], Array.from({ length: PALETTE.length + 2 }, (_, i) => [`l${i}`]));
  assert.deepEqual(many.colors.slice(-3), [PALETTE.at(-1), REST, REST]);
});

test("layers: colour as color; with both, color", () => {
  assert.deepEqual(layerColors(["colour"], [["red"], [null]]).colors, ["red", DEFAULT]);
  assert.deepEqual(layerColors(["colour", "color"], [["red", "blue"]]).colors, ["blue"]);
});

test("opacity, size and label: a row's own; outside the bounds, the nearest; not a number, none", () => {
  const k = rowKnobs(["opacity", "size", "label"], [[0.6, 12, "Alpine"], [3, -1, ""], ["x", null, 7], [null, "8", null]]);
  assert.deepEqual(k.opacity, [0.6, 1, null, null]);
  assert.deepEqual(k.size, [12, 0, null, 8]);
  assert.deepEqual(k.label, ["Alpine", null, "7", null]);
  assert.deepEqual(rowKnobs(["shape"], [["{}"]]), { opacity: [null], size: [null], label: [null] });
});

test("past what the map draws, the status says so", () => {
  assert.equal(mapCut(MAP_MAX), null);
  assert.equal(mapCut(MAP_MAX + 1), "map: the first 250,000");
  assert.ok(MAP_MAX >= 15000); // (Waterloo's every home, its example's)
});

test("a layer's row with only its shape and how it looks: nothing to show in the drawer", () => {
  assert.ok(isBare(["shape"], ["{}"], 0));
  assert.ok(isBare(["shape", "color", "opacity", "name"], ["{}", "red", 0.5, null], 0));
  assert.ok(isBare(["lon", "lat"], [1, 2], -1));
  assert.ok(!isBare(["shape", "name"], ["{}", "Grand River"], 0));
  assert.ok(!isBare(["shape", "label"], ["{}", "home"], 0));
});
