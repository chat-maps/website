import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchRoute, annotateRoutes, freqClass, freqClassesIn } from "../js/transit.js";
import { layerFilter, bestInterval } from "../js/data.js";
import { splitCSV, wait } from "../tools/build-transit.mjs";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec, applyActions } from "../js/spec.js";
import { parseRequest } from "../js/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

const waits = (midday) => ({ peak: midday, midday, evening: 30, saturday: 30, sunday: 30 });
const grt = { id: "grt", name: "GRT", networks: ["GRT", "Grand River Transit", "Ion"], routes: { 7: { ref: "7", waits: waits(15) }, 30: { ref: "30", waits: waits(33) }, 14: { ref: "14", waits: waits(null) } } };
const ion = { id: "grt-ion", name: "ION", networks: ["GRT", "Grand River Transit", "Ion"], routes: { 301: { ref: "301", waits: waits(10) } } };
const vic = { id: "vic", name: "Victoria", networks: ["Victoria Regional Transit System"], routes: { "4-VIC": { ref: "4", waits: waits(13) } } };
const feeds = [grt, ion, vic];
const route = (ref, network, more = {}) => ({ type: "route", route: "bus", ref, network, ...more });

test("routes match by number within their network", () => {
  assert.equal(matchRoute(feeds, route("7", "Grand River Transit")).id, "7");
  assert.equal(matchRoute(feeds, route("301", "Ion")).feed.id, "grt-ion");
  assert.equal(matchRoute(feeds, route("4", "victoria regional transit system")).id, "4-VIC");
  // GO Transit's bus 30 is not GRT's 30.
  assert.equal(matchRoute(feeds, route("30", "GO Transit")), null);
  // No network: the operator says; neither: any feed, if only one has the number.
  assert.equal(matchRoute(feeds, route("7", undefined, { operator: "Grand River Transit" })).id, "7");
  assert.equal(matchRoute(feeds, route("4", undefined)).id, "4-VIC");
  assert.equal(matchRoute(feeds, route("99", "Grand River Transit")), null);
  assert.equal(matchRoute(feeds, { ...route("x", "GRT"), "gtfs:route_id": "7" }).id, "7");
});

test("frequent: GTFS midday wait where a feed has the route, else OSM's interval", () => {
  const f = layerFilter({ tags: { type: "route", route: "bus", interval: "<=15" }, types: "rel" }, feeds);
  assert.ok(f(route("7", "GRT", { interval: "30" }), "relation")); // GTFS says 15
  assert.ok(!f(route("30", "GRT", { interval: "10" }), "relation")); // GTFS says 33
  assert.ok(!f(route("14", "GRT", { interval: "15" }), "relation")); // no midday service
  assert.ok(f(route("8", "Other", { interval: "15" }), "relation")); // no feed: OSM
});

test("routes get a frequency class for shading", () => {
  const fs = [route("301", "Ion"), route("30", "GRT"), route("14", "GRT"), route("8", "Other", { interval: "45" }), route("9", "Other")].map((properties) => ({ properties }));
  annotateRoutes(fs, feeds, bestInterval);
  assert.deepEqual(fs.map((f) => f.properties._freq), ["10", "60", "none", "60", "?"]);
  assert.match(fs[0].properties["timetable: every"], /midday 10 min/);
  assert.deepEqual(freqClassesIn({ features: fs }).map((c) => c.id), ["10", "60", "none", "?"]);
  assert.equal(freqClass(61), "60+");
});

test("'bus routes by frequency' shades them; 'shade them by frequency' restyles", () => {
  const spec = emptySpec();
  let text = "show bus routes by frequency";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers.length, 1);
  assert.equal(spec.layers[0].style.byFrequency, true);
  assert.equal(spec.layers[0].style.routeColors, false);
  spec.layers[0].style.byFrequency = false;
  text = "shade them by how often they run";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers[0].style.byFrequency, true);
  text = "make them red";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers[0].style.byFrequency, false);
});

test("GTFS build helpers", () => {
  assert.deepEqual(splitCSV('1,"Queen, River",,3'), ["1", "Queen, River", "", "3"]);
  assert.deepEqual(splitCSV('a,"say ""hi""",b'), ["a", 'say "hi"', "b"]);
  // Busier direction, average wait in the band.
  assert.equal(wait({ 0: [600, 615, 630, 645], 1: [600, 630] }, 600, 660), 15);
  assert.equal(wait({ 0: [500] }, 600, 660), null);
});
