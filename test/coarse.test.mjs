// The map's huge areas as coarse outlines (js/map/core/coarse.js, #905): which want their shapes
// at a zoom, and their shapes put in; measured from their "@size" meanwhile.
import test from "node:test";
import assert from "node:assert/strict";
import { coarseIn, withShapes, metresPerPixel } from "../js/map/core/coarse.js";
import { measure } from "../js/shared/measure.js";
import { coarseFor } from "../js/map/core/data.js";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const lake = () => ({ type: "Feature", properties: { "@type": "way", "@id": 9, "@coarse": 299, "@size": "123456789" }, geometry: square(-81, 43, 1) });
const pond = () => ({ type: "Feature", properties: { "@type": "way", "@id": 11 }, geometry: square(-80.4, 43.4, 0.01) });

test("coarse: a pixel's metres at a zoom", () => {
  assert.ok(Math.abs(metresPerPixel(0, 0) - 78271.5) < 1);
  assert.ok(metresPerPixel(8, 45) < 299 && metresPerPixel(7, 45) > 299, "a 299 m outline: past a pixel at zoom 8, at 45°");
});

test("coarse: the coarse ones in a box, coarser than a pixel", () => {
  const fs = [lake(), pond(), lake()];
  assert.deepEqual(coarseIn(fs, null), ["way/9"], "each once; not a shape that's whole");
  assert.deepEqual(coarseIn(fs, [-80.5, 43.5, -80, 44], 200), ["way/9"]);
  assert.deepEqual(coarseIn(fs, [-79, 43, -78, 44], 200), [], "not out of the box");
  assert.deepEqual(coarseIn(fs, null, 400), [], "not finer than a pixel");
});

test("coarse: not one small enough to be a dot", () => {
  const small = { ...lake(), properties: { ...lake().properties, "@size": "10000" } }; // (100 m across)
  assert.deepEqual(coarseIn([small], null, 200), []);
  assert.deepEqual(coarseIn([small], null, 10), ["way/9"]);
});

test("coarse: measured from @size, then its shape's", () => {
  const fc = { features: [lake(), pond()] };
  measure(fc);
  assert.equal(fc.features[0].properties._area, 123456789);
  const whole = square(-81, 43, 0.5);
  assert.equal(withShapes(fc, { "way/9": whole, "way/11": square(0, 0, 1) }), 1, "only a coarse one");
  assert.equal(fc.features[0].geometry, whole);
  assert.equal(fc.features[0].properties["@coarse"], undefined);
  measure(fc);
  assert.ok(Math.abs(fc.features[0].properties._area - 2.25e9) < 0.1e9, "its shape's");
});

test("coarse: the layers that take outlines, by what their plugins need of a shape (#949)", () => {
  const takes = (tags, more) => coarseFor({ id: "L1", tags, ...more });
  // Tags alone, or a point: transit, capacity, poi, chain.
  for (const tags of [{ type: "route", route: "train" }, { type: "route", route: "hiking" }, { amenity: "parking" }, { leisure: "pitch" }, { shop: "supermarket" }]) assert.ok(takes(tags), JSON.stringify(tags));
  // What's inside them, or their ends.
  for (const tags of [{ leisure: "park" }, { leisure: "golf_course" }, { landuse: "winter_sports" }, { "piste:type": "downhill" }, { aerialway: "gondola" }]) assert.ok(!takes(tags), JSON.stringify(tags));
  assert.ok(!takes({}, { source: { plugin: "census" } }));
});
