import { test } from "node:test";
import assert from "node:assert/strict";
import { corridors, sideBySide } from "../js/map/core/bundle.js";

const route = (ref, coords, extra = {}) => ({ type: "Feature", properties: { type: "route", ref, "@id": ref, ...extra }, geometry: { type: "LineString", coordinates: coords } });
const slots = (fc, ref) => fc.features.filter((f) => f.properties.ref === ref).map((f) => [f.properties._slot, f.geometry.coordinates.length]);

test("routes on the same street get slots side by side; alone, slot 0", () => {
  const fc = { type: "FeatureCollection", features: [
    route("7", [[0, 0], [1, 0], [2, 0], [3, 0]]),
    route("8", [[1, 0], [2, 0], [2, 1]]),
  ] };
  const out = sideBySide(fc);
  assert.deepEqual(slots(out, "7"), [[0, 2], [-0.5, 2], [0, 2]]);
  assert.deepEqual(slots(out, "8"), [[0.5, 2], [0, 2]]);
});

test("slots are signed for the direction a piece is drawn in", () => {
  // 8 sits on the other side of the street from 7; drawn the other way, its sign flips.
  const out = sideBySide({ type: "FeatureCollection", features: [
    route("7", [[0, 0], [1, 0]]),
    route("8", [[1, 0], [0, 0]]),
  ] });
  assert.deepEqual(slots(out, "7"), [[-0.5, 2]]);
  assert.deepEqual(slots(out, "8"), [[-0.5, 2]]);
});

test("both directions of one route count once; parts outside the area are left alone", () => {
  const out = sideBySide({ type: "FeatureCollection", features: [
    route("7", [[0, 0], [1, 0]], { "@id": "a" }),
    route("7", [[1, 0], [0, 0]], { "@id": "b" }),
    route("7", [[5, 5], [6, 6]], { _outside: true }),
  ] });
  assert.deepEqual(out.features.map((f) => f.properties._slot), [0, 0, undefined]);
});

test("lettered variants of a route share its place", () => {
  const out = sideBySide({ type: "FeatureCollection", features: [
    route("30", [[0, 0], [1, 0]], { network: "GO" }),
    route("30A", [[0, 0], [1, 0]], { network: "GO" }),
    route("8", [[0, 0], [1, 0]]),
  ] });
  assert.deepEqual(out.features.map((f) => f.properties._slot), [0.5, 0.5, -0.5]);
});

test("corridors: each street once, with how many routes run on it", () => {
  const out = corridors({ type: "FeatureCollection", features: [
    route("7", [[0, 0], [1, 0], [2, 0], [3, 0]]),
    route("8", [[1, 0], [2, 0], [2, 1]]),
    route("8", [[2, 1], [2, 0], [1, 0]], { "@id": "8b" }), // the other direction
    route("9", [[5, 5], [6, 6]], { _outside: true }),
  ] });
  assert.deepEqual(out.features.map((f) => [f.properties._n, f.geometry.coordinates]), [
    [1, [[0, 0], [1, 0]]],
    [2, [[1, 0], [2, 0]]],
    [1, [[2, 0], [3, 0]]],
    [1, [[2, 0], [2, 1]]],
  ]);
});

test("corridors: a street is drawn in the colour most of its routes have", () => {
  const out = corridors({ type: "FeatureCollection", features: [
    route("A", [[0, 0], [1, 0], [2, 0]], { colour: "#333399" }),
    route("B", [[1, 0], [2, 0]], { colour: "#333399" }),
    route("C", [[1, 0], [2, 0], [3, 0]], { colour: "#333366" }),
    route("D", [[2, 0], [3, 0]]), // none: the layer's
    route("E", [[2, 0], [3, 0]]),
  ] });
  assert.deepEqual(out.features.map((f) => [f.properties._n, f.properties._colour]), [[1, "#333399"], [3, "#333399"], [3, undefined]]);
});
