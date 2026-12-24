// Tests for filling gaps in a layer's named lines (js/map/core/gaps.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { looseEnds, gapFillers } from "../js/map/core/gaps.js";
import { makeFilter } from "../js/map/core/filters.js";

const way = (id, name, coords, tags = {}) => ({ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: { "@type": "way", "@id": id, name, ...tags } });

// Camas Trail, as OSM has it: paths, and between them an asphalt stretch
// tagged highway=service; at its end another, out to Beach Drive.
const path1 = way(1, "Camas Trail", [[0, 0], [1, 0]], { highway: "path" });
const path2 = way(2, "Camas Trail", [[2, 0], [3, 0]], { highway: "path" });
const service = way(3, "Camas Trail", [[1, 0], [1.5, 0.1], [2, 0]], { highway: "service" });
const toBeach = way(4, "Camas Trail", [[3, 0], [3.5, 0]], { highway: "service" });

test("gaps: a trail's loose ends, by name; pieces that meet aren't", () => {
  assert.deepEqual([...looseEnds([path1, path2]).get("Camas Trail")].sort(), ["0,0", "1,0", "2,0", "3,0"]);
  // Joined: just its two ends; one piece alone: none to fill.
  assert.equal(looseEnds([path1, way(5, "Camas Trail", [[1, 0], [2, 0]])]).get("Camas Trail").size, 2);
  assert.equal(looseEnds([path1]).get("Camas Trail").size, 2);
  assert.equal(looseEnds([way(6, null, [[0, 0], [1, 0]])]).size, 0, "unnamed lines have no gaps to fill");
});

test("gaps: a stretch of the same name joining two loose ends fills the gap; a minor one going on from one end, its tail, too", () => {
  assert.deepEqual(gapFillers([path1, path2], [path1, path2, service, toBeach]).map((f) => f.properties["@id"]), [3, 4]);
});

test("gaps: a street going on past a trail's end isn't its tail; a street between two of its ends is a gap", () => {
  const street = way(10, "Camas Trail", [[3, 0], [9, 0]], { highway: "residential" });
  assert.deepEqual(gapFillers([path1, path2], [street]), []);
  assert.deepEqual(gapFillers([path1, path2], [way(11, "Camas Trail", [[1, 0], [2, 0]], { highway: "residential" })]).map((f) => f.properties["@id"]), [11]);
});

test("gaps: a gap of several ways is filled whole; another name, or a way already there, isn't", () => {
  const a = way(7, "Camas Trail", [[1, 0], [1.5, 0]]), b = way(8, "Camas Trail", [[1.5, 0], [2, 0]]);
  assert.deepEqual(gapFillers([path1, path2], [a, b]).map((f) => f.properties["@id"]), [7, 8]);
  assert.deepEqual(gapFillers([path1, path2], [way(9, "Oak Street", [[1, 0], [2, 0]])]), []);
  assert.deepEqual(gapFillers([path1, path2, service], [service]), []);
});

test("gaps: the query's filter: ways with one of the names", () => {
  const keep = makeFilter(["names", ["Camas Trail"]]);
  assert.ok(keep({ name: "Camas Trail", highway: "service" }, "way"));
  assert.ok(!keep({ name: "Camas Trail" }, "relation"));
  assert.ok(!keep({ name: "Oak Street" }, "way"));
});
