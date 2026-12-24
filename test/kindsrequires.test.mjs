// A layer whose first key isn't one the by-kind copy files by (type=route route=bus):
// only its kinds' pieces are read, not every one (js/goblin/kinds.js mayMatch). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeFilter } from "../js/shared/filters.js";
import { kindKeysFor, kindsFor } from "../js/goblin/kinds.js";

const layer = (l) => makeFilter(["layer", l]);
const NAMES = ["boundary=administrative", "boundary=protected_area", "route=bus", "route=hiking", "route=tram", "type=route"];
const kinds = (f) => [...kindsFor(f, NAMES)].map((i) => NAMES[i]);

test("type=route route=bus: only route's kinds, and of them route=bus", () => {
  const f = layer({ tags: { type: "route", route: "bus" }, types: "rel" });
  assert.deepEqual(kindKeysFor(f), new Set(["route"]));
  assert.deepEqual(kinds(f), ["route=bus"]);
});

test("several values, a numeric test, a not: still only their kinds", () => {
  assert.deepEqual(kinds(layer({ tags: { type: "route", route: ["bus", "tram"] }, types: "rel" })), ["route=bus", "route=tram"]);
  assert.deepEqual(kinds(layer({ tags: { type: "route", route: "bus", interval: "<=15" }, types: "rel" })), ["route=bus"]);
  assert.deepEqual(kinds(layer({ tags: { type: "boundary", boundary: "administrative" }, not: [{ admin_level: "2" }] })), ["boundary=administrative"]);
});

test("a layer with also: what also matches is read too", () => {
  // (cuisine is no key the copy files by: every kind.)
  assert.equal(kindKeysFor(layer({ tags: { amenity: "cafe" }, also: [{ cuisine: "coffee_shop" }] })), null);
  const f = layer({ tags: { type: "route", route: "bus" }, also: [{ route: "tram" }] });
  assert.deepEqual(kinds(f), ["route=bus", "route=tram"]);
});

test("a key that's any value: every kind of that key", () => {
  assert.deepEqual(kinds(layer({ tags: { type: "route", route: "*" }, types: "rel" })), ["route=bus", "route=hiking", "route=tram"]);
});

// (Rules, as the SQL page's and the map's own queries give them: the same, #961.)
const rules = (r) => makeFilter(["rules", r]);
test("rules: type=route route=hiking reads route=hiking alone; several rules, each's", () => {
  assert.deepEqual(kinds(rules([{ type: "route", route: "hiking" }])), ["route=hiking"]);
  assert.deepEqual(kinds(rules([{ type: "route", route: ["bus", "tram"] }])), ["route=bus", "route=tram"]);
  assert.deepEqual(kinds(rules([{ type: "route", route: "*" }])), ["route=bus", "route=hiking", "route=tram"]);
  assert.deepEqual(kinds(rules([{ type: "route", route: "~tram" }])), ["route=bus", "route=hiking", "route=tram"]);
  assert.deepEqual(kinds(rules([{ type: "route", route: "bus" }, { boundary: "protected_area" }])).sort(), ["boundary=protected_area", "route=bus"]);
});

test("rules: a not needs nothing, so can't narrow it", () => {
  assert.equal(kindsFor(rules([{ type: "route", route: { not: ["bus"] } }]), NAMES), null);
});
