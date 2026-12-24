// Walking routes in the browser (js/map/core/routing.js) and walking distance
// from pins (js/map/core/distance.js nearestWalk). Issue #58.

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, distancesFrom, walkTo, route, WALK_RULES } from "../js/map/core/routing.js";
import { nearestWalk, distanceTo } from "../js/map/core/distance.js";
import { matchRules } from "../js/map/core/rules.js";

const near = (a, b, tol = 3) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`);
// About 111 m per 0.001° of latitude; at 43.45° N, about 80.7 m per 0.001° of longitude.
const way = (...pts) => ({ type: "Feature", geometry: { type: "LineString", coordinates: pts }, properties: { highway: "footway" } });
const X = (i) => -80.5 + i * 0.001, Y = (j) => 43.45 + j * 0.001;
// A river along y = 0.5, with one bridge at x = 4: two streets, one each side, joined by it.
const town = buildGraph([
  way([X(0), Y(0)], [X(4), Y(0)], [X(8), Y(0)]), // south street
  way([X(0), Y(1)], [X(4), Y(1)], [X(8), Y(1)]), // north street
  way([X(4), Y(0)], [X(4), Y(1)]), // the bridge
]);

test("which ways people walk on", () => {
  const walkable = matchRules(WALK_RULES);
  assert.ok(walkable({ highway: "footway" }));
  assert.ok(walkable({ highway: "residential" }));
  assert.ok(!walkable({ highway: "motorway" }));
  assert.ok(walkable({ highway: "trunk", foot: "yes" }));
  assert.ok(!walkable({ highway: "service", access: "private" }));
  assert.ok(!walkable({ highway: "path", foot: "no" }));
  assert.ok(!walkable({ building: "yes" }));
});

test("across a river: by the bridge, not straight over", () => {
  const run = distancesFrom(town, [X(0), Y(0)]);
  const there = walkTo(town, run, { type: "Point", coordinates: [X(0), Y(1)] });
  // 4 blocks east (323 m), over the bridge (111 m), 4 back (323 m); straight over: 111 m.
  near(there.metres, 757, 4);
  near(distanceTo([X(0), Y(0)], { type: "Point", coordinates: [X(0), Y(1)] }), 111);
});

test("the last stretch off the paths is straight", () => {
  const run = distancesFrom(town, [X(0), Y(0)]);
  // 50 m south of the south street, 2 blocks along.
  const shop = walkTo(town, run, { type: "Point", coordinates: [X(2), Y(-0.45)] });
  near(shop.metres, 161 + 50, 3);
  // A pin 30 m off the street: the walk starts with those 30 m.
  const off = distancesFrom(town, [X(0), Y(-0.27)]);
  near(walkTo(town, off, { type: "Point", coordinates: [X(2), Y(0)] }).metres, 30 + 161, 3);
  assert.equal(walkTo(town, run, { type: "Point", coordinates: [X(2), Y(-20)] }), null, "over a kilometre from any path: not reached");
});

test("on the same stretch: straight along it", () => {
  const run = distancesFrom(town, [X(1), Y(0)]);
  near(walkTo(town, run, { type: "Point", coordinates: [X(2), Y(0)] }).metres, 81, 2);
});

test("a park: to its nearest edge", () => {
  const run = distancesFrom(town, [X(0), Y(1)]);
  const park = { type: "Polygon", coordinates: [[[X(6), Y(1)], [X(7), Y(1)], [X(7), Y(1.5)], [X(6), Y(1.5)], [X(6), Y(1)]]] };
  near(walkTo(town, run, park).metres, 484, 3);
});

test("beyond the limit: not reached", () => {
  const run = distancesFrom(town, [X(0), Y(0)], { max: 300 });
  assert.equal(walkTo(town, run, { type: "Point", coordinates: [X(8), Y(1)] }), null);
});

test("the way there, for drawing a route", () => {
  const r = route(town, [X(0), Y(0)], [X(0), Y(1)]);
  near(r.metres, 757, 4);
  assert.ok(r.line.some(([x, y]) => Math.abs(x - X(4)) < 1e-9 && Math.abs(y - Y(1)) < 1e-9), "over the bridge's north end");
  assert.deepEqual(r.line[0], [X(0), Y(0)]);
  assert.deepEqual(r.line.at(-1), [X(0), Y(1)]);
});

test("the panel's distance: walking, as the crow flies while it's worked out or where no walk is found", async () => {
  const pins = [{ lng: X(0), lat: Y(0) }];
  const f = (g) => [{ type: "Feature", geometry: g, properties: {} }];
  const across = f({ type: "Point", coordinates: [X(0), Y(1)] });
  const walk = { graph: town, run: distancesFrom(town, [X(0), Y(0)]) };
  assert.equal(nearestWalk(across, pins, [null], walkTo).how, "pending");
  near(nearestWalk(across, pins, [null], walkTo).metres, 111);
  const w = nearestWalk(across, pins, [walk], walkTo);
  assert.equal(w.how, "walk");
  near(w.metres, 757, 4);
  const { walkLine } = await import("../js/map/core/distance.js");
  const line = walkLine(pins, w);
  assert.deepEqual(line[0], [X(0), Y(0)], "from the pin");
  assert.deepEqual(line.at(-1), [X(0), Y(1)], "to the thing");
  assert.ok(line.some(([x, y]) => Math.abs(x - X(4)) < 1e-9 && Math.abs(y - Y(1)) < 1e-9), "over the bridge");
  assert.equal(walkLine(pins, nearestWalk(across, pins, [null], walkTo)), null, "no walk: no line");
  assert.equal(nearestWalk(f({ type: "Point", coordinates: [X(2), Y(-20)] }), pins, [walk], walkTo).how, "crow");
  assert.equal(nearestWalk(across, pins, [{ failed: true }], walkTo).how, "crow");
  const around = f({ type: "Polygon", coordinates: [[[X(-1), Y(-1)], [X(1), Y(-1)], [X(1), Y(1)], [X(-1), Y(1)], [X(-1), Y(-1)]]] });
  assert.deepEqual(nearestWalk(around, pins, [walk], walkTo), { pin: 0, metres: 0, how: "walk" }, "the pin inside it");
});
