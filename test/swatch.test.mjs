// A layer coloured by a field shows that field's colours in its swatch, not
// its own colour, which nothing on the map is drawn in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { swatchSVG, swatchColors } from "../js/map/core/svg.js";

const field = { key: "chain.kind", prop: "_chain.kind", classes: [{ value: "chain", color: "#7c3aed" }, { value: "local", color: "#f59e0b" }, { value: "independent", color: "#16a34a" }], missing: "unknown" };
const at = (kind) => ({ type: "Feature", properties: { "_chain.kind": kind }, geometry: { type: "Point", coordinates: [0, 0] } });
const style = { color: "#dc2626", width: 2, fill: true, colorBy: "chain.kind" };

test("points coloured by a field: a dot of each class drawn", () => {
  const fc = { type: "FeatureCollection", features: [at("chain"), at("independent"), at("independent")] };
  const colors = swatchColors(style, fc, [field]);
  assert.deepEqual(colors.sort(), ["#16a34a", "#7c3aed"]);
  const sw = swatchSVG("point", style, colors);
  assert.doesNotMatch(sw, /#dc2626/);
  assert.equal((sw.match(/<circle/g) || []).length, 2);
});

test("areas coloured by a field: its colours side by side; one class, its colour", () => {
  assert.doesNotMatch(swatchSVG("area", style, ["#7c3aed", "#16a34a"]), /#dc2626/);
  const one = swatchSVG("point", style, ["#16a34a"]);
  assert.match(one, /#16a34a/);
  assert.doesNotMatch(one, /#dc2626/);
});

test("a layer in its own colour keeps it", () => {
  assert.match(swatchSVG("point", { color: "#dc2626", width: 2 }), /#dc2626/);
});
