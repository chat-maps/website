// The SQL page's map colours (js/sqlpage/layers.js) and outline() (js/sql/tables.js): #624.
import test from "node:test";
import assert from "node:assert/strict";
import { layerColors, rowKnobs, shownNames, PALETTE, DEFAULT, REST, MAP_MAX, mapCut } from "../js/sqlpage/layers.js";
import { circleOf, outlineShape } from "../js/sql/tables.js";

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

test("shownNames: a tag with no alias, by its key; not a clash, nor a name the page gives a meaning to", () => {
  assert.deepEqual(shownNames(["name", "tags ->> 'cuisine'", "r.tags->>'colour'", "p.tags ->> 'addr:street'"]), ["name", "cuisine", "colour", "addr:street"]);
  for (const c of [["name", "tags ->> 'name'"], ["a.tags ->> 'ref'", "b.tags ->> 'ref'"], ["tags ->> 'layer'", "tags->>'size'"], ["tags ->> '$.ref'", "lower(tags ->> 'ref')", "tags ->> 'a' || tags ->> 'b'", "tags -> 'ref'"]]) assert.deepEqual(shownNames(c), c);
});

test("outline: a name's shape; a circle's, 64 sides around its point; a line's, null", () => {
  const shape = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  assert.equal(outlineShape({ geometry: shape }, "Kitchener"), JSON.stringify(shape));
  const place = JSON.stringify({ type: "Around", coordinates: [-80.5, 43.45], metres: 500 });
  const c = JSON.parse(outlineShape(circleOf(place), place));
  assert.equal(c.type, "Polygon");
  assert.equal(c.coordinates[0].length, 65);
  assert.deepEqual(c.coordinates[0][0], c.coordinates[0][64]);
  // (Each corner on the circle: within() keeps a point just inside it, not one just past.)
  const o = circleOf(place);
  for (const [x, y] of c.coordinates[0]) {
    assert.ok(o.has([-80.5 + (x + 80.5) * 0.999, 43.45 + (y - 43.45) * 0.999]));
    assert.ok(!o.has([-80.5 + (x + 80.5) * 1.001, 43.45 + (y - 43.45) * 1.001]));
  }
  const line = JSON.stringify({ type: "LineString", coordinates: [[0, 0], [1, 1]] });
  assert.equal(outlineShape(circleOf(line), line), null);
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
  assert.equal(mapCut(MAP_MAX + 1), "map: the first 20,000");
  assert.ok(MAP_MAX >= 15000); // (Waterloo's every home, its example's)
});
