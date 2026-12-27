import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fieldsFor } from "../js/map/plugins/index.js";
import { summarize, titleOf, kindOf, hitTest } from "../js/map/core/featureinfo.js";
import { interesting } from "../js/shared/filters.js";
import { prepareCatalog } from "../js/map/core/catalog.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("titles: ref and name for routes and roads, name for places", () => {
  assert.equal(titleOf({ type: "route", ref: "7", name: "King" }), "7 · King");
  assert.equal(titleOf({ type: "route", ref: "7", name: "Bus 7: King" }), "Bus 7: King");
  // An airport: its code first, IATA's, else ICAO's (#1314).
  assert.equal(titleOf({ aeroway: "aerodrome", iata: "YYZ", icao: "CYYZ", name: "Toronto Pearson International Airport" }), "YYZ · Toronto Pearson International Airport");
  assert.equal(titleOf({ aeroway: "aerodrome", icao: "CNC3", name: "Brampton Airport" }), "CNC3 · Brampton Airport");
  assert.equal(titleOf({ aeroway: "aerodrome", iata: "YKF", name: "Region of Waterloo International Airport (YKF)" }), "Region of Waterloo International Airport (YKF)");
  assert.equal(titleOf({ aeroway: "aerodrome", name: "Former RCAF Mount Pleasant Airport" }), "Former RCAF Mount Pleasant Airport");
  assert.equal(titleOf({ aeroway: "helipad", iata: "XXX", name: "Pad" }), "Pad", "airports only");
  assert.equal(titleOf({ type: "route", ref: "70", name: "Bus 7: King" }), "70 · Bus 7: King");
  assert.equal(titleOf({ amenity: "school", ref: "123", name: "Elm School" }), "Elm School");
  assert.equal(titleOf({ shop: "supermarket", brand: "Zehrs" }), "Zehrs");
  assert.equal(titleOf({ building: "yes", "addr:housenumber": "12", "addr:street": "King St" }), "12 King St");
  assert.equal(titleOf({ highway: "residential" }), null);
});

test("kinds come from the catalog, most specific first", () => {
  assert.equal(kindOf(catalog, { shop: "supermarket", name: "X" }), "Supermarket");
  assert.equal(kindOf(catalog, { amenity: "fast_food", cuisine: "burger" }), "Burger Fast Food");
  assert.equal(summarize({ type: "route", route: "bus", ref: "7" }, { catalog }).kind, "Bus route");
  assert.equal(summarize({ boundary: "administrative", admin_level: "9" }, { catalog }).kind, "Ward boundary");
  assert.equal(summarize({ boundary: "administrative", admin_level: "6" }, { catalog }).kind, "Regional / county boundary");
});

test("summary rows: the useful tags first; all tags kept", () => {
  const s = summarize({ "@type": "node", "@id": 5, amenity: "cafe", name: "Bean", "addr:housenumber": "12", "addr:street": "King St", opening_hours: "Mo-Fr 07:00-17:00", website: "https://www.bean.ca/", _freq: "10" }, { catalog });
  assert.equal(s.title, "Bean");
  assert.deepEqual(s.rows.map((r) => r[0]), ["address", "hours", "website"]);
  assert.match(s.rows[2][1], /href="https:\/\/www.bean.ca\/".*>bean.ca</);
  assert.equal(s.tags.length, 6); // no _freq, no @type/@id
  assert.deepEqual(s.osm, { type: "node", id: 5 });
  // Timetable rows come from the transit plugin's facts (js/map/plugins/transit/index.js).
  const fields = fieldsFor({ tags: { type: "route" } });
  // A night bus: no waits to show; times past midnight as clock times.
  const night = summarize({ type: "route", "_transit.every": "peak – · midday – · evening –", "_transit.weekdays": "24:00–26:10" }, { fields });
  assert.deepEqual(night.rows.map((r) => r.slice(0, 2)), [["weekdays", "00:00–02:10"]]);
  // Rows that aren't a tag of that name say where they come from.
  assert.match(night.rows[0][2], /GTFS/);
  // Whose timetable, linked to the feed's page.
  const grt = summarize({ type: "route", from: "A", to: "B", "_transit.every": "peak 10 min", "_transit.from": "Grand River Transit", "_transit.source": "https://mobilitydatabase.org/feeds/gtfs/mdb-3150" }, { fields });
  assert.deepEqual(grt.rows.map((r) => r[0]), ["route", "every", "timetable"]); // after the route row
  assert.deepEqual(grt.rows.find((r) => r[0] === "timetable").slice(0, 2), ["timetable", '<a href="https://mobilitydatabase.org/feeds/gtfs/mdb-3150" target="_blank" rel="noopener">Grand River Transit</a>']);
  assert.equal(summarize({ type: "route", "_transit.from": "X" }, { fields }).rows.find((r) => r[0] === "timetable")[1], "X");
  // Without its layer's fields, a plugin's facts aren't shown, nor listed as tags.
  assert.deepEqual(summarize({ type: "route", "_transit.from": "X" }).rows, []);
  assert.equal(summarize({ type: "route", "_transit.from": "X" }).tags.length, 1);
  assert.equal(s.rows[0].length, 3); // address
  assert.equal(summarize({ surface: "asphalt" }).rows[0].length, 2);
  assert.equal(summarize({ website: "https://a.ca" }).rows[0].length, 2);
  assert.equal(summarize({ "contact:website": "https://a.ca" }).rows[0][2], "contact:website");
  // Script in a website isn't a link.
  assert.doesNotMatch(summarize({ website: "javascript:alert(1)" }).rows[0][1], /href/);
});

test("what's under a click: points, then lines, then the smallest area", () => {
  const sq = (x0, y0, x1, y1) => ({ type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
  const fs = [
    { id: "city", geometry: sq(-100, -100, 100, 100) },
    { id: "park", geometry: sq(-10, -10, 10, 10) },
    { id: "road", geometry: { type: "LineString", coordinates: [[-50, 3], [50, 3]] } },
    { id: "far road", geometry: { type: "LineString", coordinates: [[-50, 30], [50, 30]] } },
    { id: "cafe", geometry: { type: "Point", coordinates: [4, 4] } },
    { id: "elsewhere", geometry: sq(200, 200, 300, 300) },
  ];
  assert.deepEqual(hitTest(fs, (c) => c, [0, 0]).map((f) => f.id), ["cafe", "road", "park", "city"]);
  // A line only near enough as its shape may be off comes after the areas it's in.
  assert.deepEqual(hitTest(fs, (c) => c, [0, 0], { farTol: 40 }).map((f) => f.id), ["cafe", "road", "park", "city", "far road"]);
  // And an area whose edge is that near.
  const plaza = { id: "plaza", geometry: sq(20, -5, 60, 5) };
  assert.deepEqual(hitTest([...fs, plaza], (c) => c, [0, 0], { farTol: 25 }).map((f) => f.id), ["cafe", "road", "park", "city", "plaza"]);
  assert.deepEqual(hitTest([...fs, plaza], (c) => c, [0, 0]).map((f) => f.id), ["cafe", "road", "park", "city"]);
  assert.ok(interesting({ name: "x" }) && !interesting({ source: "survey", type: "multipolygon" }));
});

import { withoutExcluded } from "../js/map/core/spec.js";
test("layers leave out the features they exclude, and can bring them back", () => {
  const fc = { type: "FeatureCollection", features: [1, 2, 3].map((id) => ({ properties: { "@type": "way", "@id": id } })) };
  const less = withoutExcluded(fc, [{ ref: "way/2", name: "BC Ale Trail" }]);
  assert.deepEqual(less.features.map((f) => f.properties["@id"]), [1, 3]);
  assert.equal(withoutExcluded(less, []).features.length, 3);
  assert.equal(withoutExcluded(less, [{ ref: "way/1" }]).features.length, 2);
});

import { namedLayer } from "../js/map/core/spec.js";
test("layers found by name are labelled as OSM spells them", () => {
  assert.equal(namedLayer("mcdonalds", { tags: { amenity: "fast_food", brand: "McDonald's" }, types: "nwr" }, "", []).label, "McDonald's");
  assert.equal(namedLayer("victoria park", { tags: { leisure: "park", name: "Victoria Park" }, types: "nwr" }, "", []).label, "Victoria Park");
  assert.equal(namedLayer("ixpress", { tags: { route: "bus", name: ["iXpress A", "iXpress B"] }, types: "rel" }, "", []).label, "ixpress");
});

test("what's here: municipalities and neighbourhoods, not regions or counties (their outlines cost too much)", async () => {
  const { makeFilter } = await import("../js/shared/filters.js");
  const bounds = makeFilter(["hereBounds"]);
  const b = (level, name = "X") => ({ type: "boundary", boundary: "administrative", admin_level: String(level), name });
  assert.ok(bounds(b(8, "Victoria"), "relation"));
  assert.ok(bounds(b(10, "Downtown"), "relation"));
  assert.ok(!bounds(b(6, "Capital Regional District"), "relation"));
  assert.ok(!bounds(b(4, "British Columbia"), "relation"));
});

test("what's here: a building, not the pieces it's drawn in 3D with", async () => {
  const { makeFilter } = await import("../js/shared/filters.js");
  const rest = makeFilter(["hereRest"]);
  assert.ok(rest({ building: "yes", name: "British Columbia Parliament Buildings", office: "government" }, "relation"));
  assert.ok(!rest({ "building:part": "yes", height: "21", "roof:shape": "flat" }, "way"));
  assert.ok(!rest({ "building:part": "tower", name: "Clock tower" }, "way"));
  assert.ok(rest({ building: "yes", "building:part": "no" }, "way"));
});

test("what's here: not a country's land, a treaty or a country's defaults, whose boxes span the world", async () => {
  const { makeFilter } = await import("../js/shared/filters.js");
  const rest = makeFilter(["hereRest"]);
  assert.ok(!rest({ type: "land_area", name: "France (terres)", admin_level: "2", land_area: "administrative" }, "relation"));
  assert.ok(!rest({ type: "treaty", name: "Organization of the Black Sea Economic Cooperation" }, "relation"));
  assert.ok(!rest({ type: "defaults", name: "France, jours fériés" }, "relation"));
  assert.ok(rest({ type: "route", route: "hiking", name: "North Country National Scenic Trail" }, "relation"));
});

import { headingOf } from "../js/map/core/featureinfo.js";
test("an unnamed feature's heading says it's unnamed, not its kind as if a name", () => {
  assert.equal(headingOf({ title: "Hall's Pond", kind: "Pond" }), "Hall's Pond");
  assert.equal(headingOf({ title: null, kind: "Lake" }), "Unnamed lake");
  assert.equal(headingOf({ title: null, kind: "ATM" }), "Unnamed ATM");
  assert.equal(headingOf({ title: null, kind: "" }), "Unnamed feature");
});
