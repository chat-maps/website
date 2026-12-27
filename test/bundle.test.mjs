import { test } from "node:test";
import assert from "node:assert/strict";
import { corridors, sideBySide, gathered, nearLines, steady } from "../js/map/core/bundle.js";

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

test("steady: worked out again as a shape changed, each piece keeps its place, the same if it is (#1220)", () => {
  const route = (id, ref, coordinates) => ({ type: "Feature", properties: { "@type": "relation", "@id": id, ref }, geometry: { type: "LineString", coordinates } });
  const [a, b, c, d, e] = [[0, 0], [1, 0], [2, 0], [2, 1], [3, 3]];
  const fc = { type: "FeatureCollection", features: [route(1, "1", [a, c]), route(2, "2", [a, c]), route(3, "3", [d, e])] };
  const was = gathered(sideBySide(fc));
  // Its pieces of a slot are one feature: every line of sideBySide's, once.
  assert.deepEqual(was.features.flatMap((f) => f.geometry.coordinates), sideBySide(fc).features.map((f) => f.geometry.coordinates));
  // Route 1's whole shape comes: it shares no street now, so route 2's alone on its own.
  fc.features[0].geometry = { type: "LineString", coordinates: [a, b, d] };
  const fresh = gathered(sideBySide(fc)), { fc: now, gone } = steady(fresh, was);
  const real = (fc) => fc.features.filter((f) => f.properties["@id"]).map((f) => JSON.stringify([f.properties, f.geometry])).sort();
  assert.deepEqual(real(now), real(fresh));
  was.features.forEach((f, i) => assert.ok(gone.includes(i) ? !now.features[i].geometry.coordinates.length : now.features[i].properties["@id"] === f.properties["@id"] && now.features[i].properties._slot === f.properties._slot));
  assert.ok(gone.length && now.features.length > was.features.length);
  const third = was.features.findIndex((f) => f.properties["@id"] === 3);
  assert.equal(now.features[third], was.features[third], "not touched: the same object");
  // Back again: those gone stay so, their places not taken.
  fc.features[0].geometry = { type: "LineString", coordinates: [a, c] };
  const back = steady(gathered(sideBySide(fc)), now);
  assert.deepEqual(real(back.fc), real(was));
  assert.ok(gone.every((i) => !back.fc.features[i].geometry.coordinates.length) && !back.gone.some((i) => gone.includes(i)));
});

test("gathered: the streets of a number of routes and a colour one feature, each line once (#1220)", () => {
  const route = (id, ref, colour, coordinates) => ({ type: "Feature", properties: { "@type": "relation", "@id": id, ref, colour }, geometry: { type: "LineString", coordinates } });
  const streets = corridors({ type: "FeatureCollection", features: [route(1, "1", "red", [[0, 0], [1, 0], [2, 0]]), route(2, "2", "red", [[1, 0], [2, 0], [2, 1]]), route(3, "3", "blue", [[5, 5], [6, 6]])] });
  const lines = (fc) => fc.features.flatMap((f) => (f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates).map((l) => JSON.stringify([f.properties, l]))).sort();
  const got = gathered(streets);
  assert.deepEqual(lines(got), lines(streets));
  assert.deepEqual(got.features.map((f) => [f.properties._n, f.properties._colour]), [[1, "red"], [2, "red"], [1, "blue"]]);
});

test("the routes near a box are side by side as they are when all of them are laid out", () => {
  const at = (ref, coordinates) => ({ type: "Feature", properties: { "@type": "relation", "@id": ref, type: "route", ref }, geometry: { type: "MultiLineString", coordinates } });
  const street = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]];
  const fc = { type: "FeatureCollection", features: [at("1", [street]), at("2", [street.slice(2), [[9, 9], [8, 8]]]), at("3", [[...street].reverse()]), at("4", [[[9, 9], [9, 8]]])] };
  const box = [2.2, -0.5, 3.5, 0.5], near = nearLines(fc, box);
  assert.deepEqual(near.features.map((f) => f.properties.ref), ["1", "2", "3"]);
  // Each segment there, with its slot: the same ones, and none far off.
  const segments = (c) => c.features.flatMap((f) => f.geometry.coordinates.slice(1).map((b, i) => [f.properties.ref, f.geometry.coordinates[i], b, f.properties._slot])).filter(([, a, b]) => Math.max(a[0], b[0]) >= 2.2 && Math.min(a[0], b[0]) <= 3.5).map(String).sort();
  assert.deepEqual(segments(sideBySide(near)), segments(sideBySide(fc)));
  assert.equal(segments(sideBySide(near)).length, 6);
  // A line across the box with no corner in it, and one that isn't a line.
  const dot = { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [50, 50] } };
  assert.equal(nearLines({ features: [at("5", [[[-10, 0], [10, 0]]]), dot] }, box).features.length, 2);
});

test("streets are gathered a square at a time, each keeping its place as shapes change", () => {
  const run = (coordinates, n = 1) => ({ type: "Feature", properties: { _n: n }, geometry: { type: "LineString", coordinates } });
  const a = run([[0.1, 0.1], [0.2, 0.1]]), b = run([[0.5, 0.5], [0.6, 0.5]]), c = run([[7, 7], [7.1, 7]]);
  const was = gathered({ features: [a, b, c] }, 2);
  assert.deepEqual(was.features.map((f) => [f.properties._cell, f.geometry.coordinates.length]), [["0,0", 2], ["3,3", 1]]);
  const { fc, gone } = steady(gathered({ features: [run([[7, 7], [7.05, 7.01], [7.1, 7]]), a, b] }, 2), was);
  assert.equal(fc.features[0], was.features[0]);
  assert.equal(fc.features[1].geometry.coordinates[0].length, 3);
  assert.deepEqual(gone, []);
});
