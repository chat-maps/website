// Distance from pins (js/map/core/distance.js), as the crow flies. Issue #6.

import { test } from "node:test";
import assert from "node:assert/strict";
import { distanceTo, nearestPin } from "../js/map/core/distance.js";

const near = (a, b, tol = 2) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`);
// About 111 m per 0.001° of latitude; at 43.45° N, about 80.7 m per 0.001° of longitude.
const o = [-80.5, 43.45];

test("to points, lines and areas", () => {
  near(distanceTo(o, { type: "Point", coordinates: [-80.5, 43.451] }), 111.2);
  near(distanceTo(o, { type: "Point", coordinates: [-80.499, 43.45] }), 80.7);
  // A line passing 111 m north: to its nearest stretch, not a vertex.
  near(distanceTo(o, { type: "LineString", coordinates: [[-80.51, 43.451], [-80.49, 43.451]] }), 111.2);
  const sq = { type: "Polygon", coordinates: [[[-80.501, 43.449], [-80.499, 43.449], [-80.499, 43.451], [-80.501, 43.451], [-80.501, 43.449]]] };
  assert.equal(distanceTo(o, sq), 0, "inside a park: 0");
  near(distanceTo([-80.5, 43.453], sq), 222.4, 2);
  const holed = { type: "Polygon", coordinates: [sq.coordinates[0], [[-80.5005, 43.4495], [-80.4995, 43.4495], [-80.4995, 43.4505], [-80.5005, 43.4505], [-80.5005, 43.4495]]] };
  near(distanceTo(o, holed), 40.4, 1, "in a hole: to the hole's edge");
  near(distanceTo(o, { type: "MultiPoint", coordinates: [[-80.5, 43.46], [-80.5, 43.451]] }), 111.2);
});

test("the nearest pin, from the parts in the area", () => {
  const pins = [{ lng: -80.5, lat: 43.45 }, { lng: -80.5, lat: 43.46 }];
  const f = (lat, extra = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-80.5, lat] }, properties: extra });
  assert.equal(nearestPin([f(43.452)], []), null);
  const a = nearestPin([f(43.452)], pins);
  assert.equal(a.pin, 0);
  near(a.metres, 222.4);
  assert.equal(nearestPin([f(43.459)], pins).pin, 1);
  assert.equal(nearestPin([f(43.4501, { _outside: true }), f(43.459)], pins).pin, 1, "a part outside the area doesn't count");
});

test("the panel's sort: nearest first, those it can't place last", async () => {
  const { sortItems } = await import("../js/map/core/layerbar.js");
  const items = [{ name: "Far", d: 900 }, { name: "Near", d: 50 }, { name: "Unplaced", d: null }, { name: "Also near", d: 50 }];
  assert.deepEqual(sortItems(items, "pin", { nearOf: (i) => i.d }).map((i) => i.name), ["Also near", "Near", "Far", "Unplaced"]);
});
