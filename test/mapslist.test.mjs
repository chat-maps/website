// Tests for the maps list and the recent maps offered on a new map (js/core/mapslist.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapRows, RECENT_MAPS, regionOf, byPlace } from "../js/core/mapslist.js";

const now = Date.UTC(2026, 11, 17, 12);
const meta = (id, title, area, ago) => ({ id, title, area, created: 0, updated: now - ago, rev: 1 });

test("recent maps: the first few, newest first, with their area and when they changed", () => {
  const list = [
    meta("a", "Parks", "Guelph", 5 * 60e3),
    meta("b", "", "", 3 * 3600e3),
    meta("c", "Trails", "Banff", 30 * 3600e3),
    meta("d", "Lifts", "Whistler", 3 * 86400e3),
    meta("e", "Old", "Paris", 20 * 86400e3),
  ];
  assert.deepEqual(mapRows(list, { now, max: RECENT_MAPS }), [
    { id: "a", title: "Parks", sub: "Guelph · changed 5 min ago" },
    { id: "b", title: "Untitled map", sub: "changed 3 h ago" },
    { id: "c", title: "Trails", sub: "Banff · changed yesterday" },
    { id: "d", title: "Lifts", sub: "Whistler · changed 3 days ago" },
  ]);
  assert.equal(mapRows(list, { now }).length, 5);
  assert.deepEqual(mapRows([], { now, max: RECENT_MAPS }), []);
});

test("maps list by place: a map's region is the last two of its first place's name and context", () => {
  assert.equal(regionOf([{ name: "Waterloo", context: "Ontario, Canada" }, { name: "Paris", context: "Île-de-France, France" }]).label, "Ontario, Canada");
  assert.equal(regionOf([{ name: "British Columbia", context: "Canada" }]).label, "British Columbia, Canada");
  assert.equal(regionOf([{ name: "France" }]).label, "France");
  assert.equal(regionOf([]), null);
});

test("maps list by place: regions by country then name, places A to Z, newest first, no place last", () => {
  const m = (id, ...where) => ({ id, title: id, area: "", created: 0, updated: 0, rev: 1, where });
  const list = [ // newest first, as store.list() gives them
    m("hotels", { name: "Waterloo", context: "Ontario, Canada" }),
    m("view"),
    m("lifts", { name: "Whistler", context: "British Columbia, Canada" }),
    m("driveways", { name: "Ottawa", context: "Ontario, Canada" }),
    m("fountains", { name: "Waterloo", context: "Ontario, Canada" }),
    m("louvre", { name: "Paris", context: "Île-de-France, France" }),
    m("bc", { name: "British Columbia", context: "Canada" }, { name: "Banff", context: "Alberta, Canada" }),
  ];
  assert.deepEqual(byPlace(list).map((g) => [g.label, g.maps.map((x) => x.id)]), [
    ["British Columbia, Canada", ["bc", "lifts"]],
    ["Ontario, Canada", ["driveways", "hotels", "fountains"]],
    ["Île-de-France, France", ["louvre"]],
    ["No place named", ["view"]],
  ]);
});
