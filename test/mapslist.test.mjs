// Tests for the maps list and the recent maps offered on a new map (js/map/core/mapslist.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapRows, RECENT_MAPS, regionOf, byPlace, filterMaps } from "../js/map/core/mapslist.js";

const now = Date.UTC(2026, 11, 17, 12);
const meta = (id, title, area, ago) => ({ id, title, area, created: 0, updated: now - ago, rev: 1 });

test("recent maps: the first few, newest first, with their area and when they changed", () => {
  const list = [
    { ...meta("a", "Parks", "Guelph", 5 * 60e3), thumb: "data:image/webp;base64,AAAA" },
    meta("b", "", "", 3 * 3600e3),
    meta("c", "Trails", "Banff", 30 * 3600e3),
    meta("d", "Lifts", "Whistler", 3 * 86400e3),
    meta("e", "Old", "Paris", 20 * 86400e3),
  ];
  assert.deepEqual(mapRows(list, { now, max: RECENT_MAPS }), [
    { id: "a", title: "Parks", sub: "Guelph · changed 5 min ago", thumb: "data:image/webp;base64,AAAA" },
    { id: "b", title: "Untitled map", sub: "changed 3 h ago", thumb: null },
    { id: "c", title: "Trails", sub: "Banff · changed yesterday", thumb: null },
    { id: "d", title: "Lifts", sub: "Whistler · changed 3 days ago", thumb: null },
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

test("maps list search: generous, every word somewhere in the title, area or places", () => {
  const m = (id, title, area, ...where) => ({ id, title, area, created: 0, updated: 0, rev: 1, where });
  const list = [
    m("a", "ski lifts", "Waterloo", { name: "Waterloo", context: "Ontario, Canada" }),
    m("b", "museums", "Paris", { name: "Paris", context: "Île-de-France, France" }),
    m("c", "bus routes, hotels", "Kitchener + Waterloo", { name: "Kitchener", context: "Ontario, Canada" }, { name: "Waterloo", context: "Ontario, Canada" }),
    m("d", "", "the map view"),
  ];
  const ids = (q) => filterMaps(list, q).map((x) => x.id);
  assert.deepEqual(ids(""), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("  "), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("ontario"), ["a", "c"]);
  assert.deepEqual(ids("ILE"), ["b"]); // accents aside
  assert.deepEqual(ids("water ski"), ["a"]); // any order, parts of words
  assert.deepEqual(ids("hotel kitch"), ["c"]);
  assert.deepEqual(ids("map view"), ["d"]);
  assert.deepEqual(ids("ski paris"), []); // every word
});
