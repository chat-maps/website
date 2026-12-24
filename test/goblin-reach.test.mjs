// Whether a shape reaches a box (js/goblin/reach.js: a region's cut, #592/#905).
import test from "node:test";
import assert from "node:assert/strict";
import { reaches, widened } from "../js/goblin/reach.js";

const ring = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const box = [0, 0, 1, 1];

test("reach: a point in it, a line across it, an area round it; not one past it, nor a hole round it", () => {
  assert.ok(reaches({ type: "LineString", coordinates: [[0.5, 0.5], [5, 5]] }, box), "a point in it");
  assert.ok(reaches({ type: "LineString", coordinates: [[-1, 0.5], [2, 0.5]] }, box), "across it, no point in it");
  assert.ok(!reaches({ type: "LineString", coordinates: [[-1, 2], [2, 3]] }, box));
  assert.ok(reaches({ type: "Polygon", coordinates: [ring(-5, -5, 5, 5)] }, box), "round it");
  assert.ok(!reaches({ type: "Polygon", coordinates: [ring(-5, -5, 5, 5), ring(-2, -2, 3, 3)] }, box), "in its hole");
  assert.ok(reaches({ type: "MultiPolygon", coordinates: [[ring(10, 10, 11, 11)], [ring(-5, -5, 5, 5)]] }, box));
  assert.ok(!reaches({ type: "Polygon", coordinates: [ring(2, 2, 3, 3)] }, box));
});

test("reach: a box widened by metres", () => {
  const [w, s, e, n] = widened([0, 0, 1, 1], 111195);
  assert.ok(Math.abs(s + 1) < 1e-9 && Math.abs(n - 2) < 1e-9 && w < -1 && e > 2, "a degree of latitude; more of longitude off the equator");
});
