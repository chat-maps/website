import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchRoute, freqClass } from "../js/plugins/transit/gtfs.js";
import { layerFilter } from "../js/core/data.js";
import { enrichLayer, fieldByKey, classesPresent, pluginCredits, virtualKeys } from "../js/plugins/index.js";
import { splitCSV, wait, parseCSV, feedList } from "../tools/build-transit.mjs";
import { prepareCatalog } from "../js/core/catalog.js";
import { emptySpec, applyActions, withoutExcluded, routeStops, isStopLayer } from "../js/core/spec.js";
import { parseRequest } from "../js/core/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

const waits = (midday) => ({ peak: midday, midday, evening: 30, saturday: 30, sunday: 30 });
const grt = { id: "grt", name: "GRT", networks: ["GRT", "Grand River Transit", "Ion"], routes: { 7: { ref: "7", waits: waits(15) }, 30: { ref: "30", waits: waits(33) }, 14: { ref: "14", waits: waits(null) } } };
const ion = { id: "grt-ion", name: "ION", networks: ["GRT", "Grand River Transit", "Ion"], routes: { 301: { ref: "301", waits: waits(10) } } };
const vic = { id: "vic", name: "Victoria", networks: ["Victoria Regional Transit System"], routes: { "4-VIC": { ref: "4", waits: waits(13) } } };
const feeds = [grt, ion, vic];
const route = (ref, network, more = {}) => ({ type: "route", route: "bus", ref, network, ...more });

// The feeds served as the app fetches them (js/plugins/transit/gtfs.js loadTransit), for the transit plugin.
let served = feeds;
globalThis.fetch = async (url) => {
  const u = String(url);
  const json = (x) => ({ ok: true, json: async () => x });
  if (u.endsWith("index.json")) return json({ feeds: Object.fromEntries(served.map((f) => [f.id, { bbox: [-180, -90, 180, 90] }])) });
  const f = served.find((x) => u.endsWith(`/${x.id}.json`));
  return f ? json(f) : { ok: false, status: 404 };
};
const routesLayer = (tags = {}) => ({ tags: { type: "route", route: "bus", ...tags }, types: "rel" });
const enrich = (props, layer = routesLayer()) => enrichLayer(props.map((properties) => ({ type: "Feature", properties })), layer, { bbox: [-1, -1, 1, 1] });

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

test("frequent: GTFS midday wait, tested by the transit plugin, not the worker; OSM's interval tags don't count", async () => {
  const layer = routesLayer({ interval: "<=15" });
  assert.deepEqual(virtualKeys(layer), ["interval"]);
  const f = layerFilter(layer, virtualKeys(layer)); // the worker's test: every bus route
  const all = [route("7", "GRT", { interval: "30" }), route("30", "GRT", { interval: "10" }), route("14", "GRT", { interval: "15" }), route("8", "Other", { interval: "15" })];
  assert.ok(all.every((p) => f(p, "relation")));
  // GTFS says 15; 33; no midday service; no feed (not known to be frequent).
  const { features } = await enrich(all, layer);
  assert.deepEqual(features.map((x) => x.properties.ref), ["7"]);
});

test("routes get a frequency class for shading", async () => {
  const fc = { type: "FeatureCollection", ...(await enrich([route("301", "Ion"), route("30", "GRT"), route("14", "GRT"), route("8", "Other", { interval: "45" }), route("9", "Other")])) };
  assert.deepEqual(fc.features.map((f) => f.properties["_transit.freq"]), ["10", "60", "none", "?", "?"]);
  assert.match(fc.features[0].properties["_transit.every"], /midday 10 min/);
  assert.deepEqual(classesPresent(fc, fieldByKey("transit.freq", fc.fields)).map((c) => c.value), ["10", "60", "none", "?"]);
  assert.equal(freqClass(61), "60+");
});

test("'bus routes by frequency' shades them; 'shade them by frequency' restyles", () => {
  const spec = emptySpec();
  let text = "show bus routes by frequency";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers.length, 1);
  assert.equal(spec.layers[0].style.colorBy, "transit.freq");
  assert.equal(spec.layers[0].style.routeColors, false);
  spec.layers[0].style.colorBy = "";
  text = "shade them by how often they run";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers[0].style.colorBy, "transit.freq");
  text = "make them red";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.equal(spec.layers[0].style.colorBy, "");
});

test("'add bus frequencies', 'transit frequency': routes shaded by frequency; 'high frequency buses' are the frequent ones", () => {
  for (const [text, route] of [["add bus frequencies", "bus"], ["bus frequency in the area", "bus"], ["transit frequencies", "light_rail"]]) {
    const [a] = parseRequest(catalog, emptySpec(), text).actions;
    assert.equal(a.byFrequency, true, text);
    assert.match(a.osm, new RegExp(`type=route route=.*${route}`), text);
  }
  const [a] = parseRequest(catalog, emptySpec(), "high frequency buses").actions;
  assert.ok(!a.byFrequency && /interval=<=15/.test(a.osm));
});

test("bus stops: only the stops of the routes on the map", () => {
  // Phrases, for a map with routes and stops already, or stops still to add.
  const withStops = () => { const s = emptySpec(); for (const t of ["frequent bus routes", "bus stops"]) applyActions(catalog, s, parseRequest(catalog, s, t), t); return s; };
  for (const text of ["only show stops on these routes", "only the bus stops on the routes", "just stops for the frequent routes", "stops served by the routes", "bus stops along the routes shown"]) {
    const spec = withStops();
    const stops = spec.layers[1];
    applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
    assert.equal(spec.layers.length, 2, text);
    assert.equal(stops.style.onRoutes, true, text);
  }
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "bus routes"), "bus routes");
  const text = "add bus stops on these routes";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.deepEqual(spec.layers.map((l) => [l.tags.highway, !!l.style.onRoutes]), [[undefined, false], ["bus_stop", true]]);
  // "route 7" is still one route.
  assert.ok(!parseRequest(catalog, emptySpec(), "bus stops on route 7").actions.some((a) => a.onRoutes));
  // The filter: a route's @stops (js/gob) say which stops to keep.
  const route = { properties: { type: "route", "@stops": ["node/1", "node/3"] } };
  const stop = (id) => ({ properties: { highway: "bus_stop", "@type": "node", "@id": id } });
  const fc = { type: "FeatureCollection", features: [stop(1), stop(2), stop(3)] };
  const shown = withoutExcluded(fc, [{ ref: "node/3" }], routeStops([{ features: [route] }]));
  assert.deepEqual(shown.features.map((f) => f.properties["@id"]), [1]);
  assert.equal(withoutExcluded(shown, []).features.length, 3); // all of them back
  assert.ok(isStopLayer({ tags: { highway: "bus_stop" } }) && isStopLayer({ tags: { public_transport: ["platform", "station"] } }) && !isStopLayer({ tags: { leisure: "park" } }));
});

test("GTFS build helpers", () => {
  assert.deepEqual(splitCSV('1,"Queen, River",,3'), ["1", "Queen, River", "", "3"]);
  assert.deepEqual(splitCSV('a,"say ""hi""",b'), ["a", 'say "hi"', "b"]);
  // Busier direction, average wait in the band.
  assert.equal(wait({ 0: [600, 615, 630, 645], 1: [600, 630] }, 600, 660), 15);
  assert.equal(wait({ 0: [500] }, 600, 660), null);
});

test("routes match feeds found in the catalogue, by their agencies' names", () => {
  const stl = { id: "mdb-3190", name: "Société de transport de Laval", agencies: [{ name: "Société de transport de Laval" }], routes: { 12: { ref: "12", waits: waits(15) }, "942": { ref: "942", waits: waits(30) } } };
  const stm = { id: "mdb-2126", name: "Société de transport de Montréal (STM)", agencies: [{ name: "Société de transport de Montréal" }], routes: { 51: { ref: "51", waits: waits(10) }, 12: { ref: "12", waits: waits(20) } } };
  const translink = { id: "mdb-696", name: "TransLink Vancouver", agencies: [{ name: "TransLink" }], routes: { 2: { ref: "002", waits: waits(15) }, EXPO: { ref: "", name: "Expo Line", waits: waits(5) } } };
  const calgary = { id: "mdb-712", name: "Calgary Transit", agencies: [{ name: "Calgary Transit" }], routes: { "1-a": { ref: "1", waits: { ...waits(null), peak: null, evening: null } }, "1-b": { ref: "1", waits: waits(15) } } };
  const cowichan = { id: "mdb-2528", name: "BC Transit (Cowichan Valley Regional Transit System)", agencies: [{ name: "BC Transit" }], routes: { "8-COW": { ref: "8", waits: waits(60) } } };
  const victoria = { id: "mdb-2571", name: "BC Transit (Victoria Regional Transit System)", agencies: [{ name: "BC Transit" }], routes: { "8-VIC": { ref: "8", waits: waits(15) } } };
  const all = [stl, stm, translink, calgary, cowichan, victoria];
  assert.equal(matchRoute(all, route("12", "STM")).feed.id, "mdb-2126"); // inside the feed's name
  assert.equal(matchRoute(all, route("12", "STL")).feed.id, "mdb-3190"); // the agency's initials
  assert.equal(matchRoute(all, route("12", "Societe de Transport de Laval")).feed.id, "mdb-3190"); // accents, case
  assert.equal(matchRoute(all, route("2", "TransLink")).id, "2"); // "002"
  assert.equal(matchRoute(all, route("Expo Line", "TransLink")).id, "EXPO"); // a line by its name
  assert.equal(matchRoute(all, route("51-O", "STM")).id, "51"); // a direction, and a branch:
  assert.equal(matchRoute(all, route("942O", "STL")).id, "942");
  assert.equal(matchRoute(all, route("1", "Calgary Transit")).id, "1-b"); // listed twice: the one that runs
  // The network says which BC Transit system; the operator (BC Transit) would say both.
  assert.equal(matchRoute(all, route("8", "Victoria Regional Transit System", { operator: "BC Transit" })).feed.id, "mdb-2571");
  assert.equal(matchRoute(all, route("8", undefined, { operator: "BC Transit" })), null); // can't tell
  assert.equal(matchRoute(all, route("12", "Flixbus")), null);
});

test("US feeds: copies of one feed, lines named by colour or branch", () => {
  const route = (ref, network) => ({ type: "route", route: "bus", ref, network });
  // King County Metro is in the catalogue twice, with the same route ids.
  const kcm = (id) => ({ id, name: "King County Metro", agencies: [{ name: "King County Metro" }], routes: { 100: { ref: "8", waits: waits(id === "mdb-1330" ? 12 : 15) }, 200: { ref: "40", waits: waits(10) } } });
  const cta = { id: "mdb-389", name: "Chicago Transit Authority", agencies: [{ name: "Chicago Transit Authority" }], routes: { Brn: { ref: "", name: "Brown Line", waits: waits(8) }, Red: { ref: "", name: "Red Line", waits: waits(5) }, 9: { ref: "9", waits: waits(10) } } };
  const lirr = { id: "mdb-507", name: "MTA Long Island Rail Road", agencies: [{ name: "Long Island Rail Road" }], routes: { 4: { name: "Far Rockaway Branch", waits: waits(30) }, 5: { name: "Long Beach Branch", waits: waits(60) } } };
  const bus = { id: "mdb-9", name: "Some Bus", agencies: [{ name: "Some Bus" }], routes: { 1: { ref: "8", waits: waits(20) } } };
  const all = [kcm("mdb-267"), kcm("mdb-1330"), cta, lirr];
  const m = matchRoute(all, route("8", "King County Metro"));
  assert.equal(m.feed.id, "mdb-1330"); // the copy that runs more
  assert.equal(matchRoute(all, route("Brown", "CTA")).id, "Brn");
  assert.equal(matchRoute(all, route("Red", "Chicago Transit Authority")).id, "Red");
  assert.equal(matchRoute(all, route("Far Rockaway", "Long Island Rail Road")).id, "4");
  // Different feeds with the same route number still can't be told apart.
  assert.equal(matchRoute([kcm("mdb-267"), { ...bus, agencies: [{ name: "King County Metro" }] }], route("8", "King County Metro")), null);
});

test("the feeds to build: the catalogue's active ones in the countries asked for", () => {
  const csv = [
    "id,data_type,location.country_code,provider,name,status,redirect.id,urls.authentication_type,urls.latest,urls.license,note",
    'mdb-1,gtfs,CA,Grand River Transit,,active,,0,https://x/1.zip,https://lic,"a note, with a comma\nand a line break"',
    "mdb-2,gtfs,CA,Old Transit,,deprecated,,0,https://x/2.zip,,",
    "mdb-3,gtfs,CA,Keyed Transit,,active,,2,https://x/3.zip,,",
    "mdb-4,gtfs,US,US Transit,,active,,0,https://x/4.zip,,",
    "mdb-5,gtfs,CA,Moved Transit,,active,mdb-9,0,https://x/5.zip,,",
    "gbfs-6,gbfs,CA,Bikes,,active,,0,https://x/6.json,,",
  ].join("\r\n");
  assert.equal(parseCSV(csv)[0].note, "a note, with a comma\nand a line break");
  const list = feedList({ catalog: { countries: ["CA"] }, networks: { "mdb-1": ["GRT"] }, feeds: [{ id: "extra", name: "Extra", url: "https://y" }] }, csv);
  assert.deepEqual(list.map((f) => f.id), ["mdb-1", "extra"]);
  assert.deepEqual(list[0], { id: "mdb-1", name: "Grand River Transit", url: "https://x/1.zip", country: "CA", license: "https://lic", networks: ["GRT"] });
});

test("the feeds behind the routes shown are credited, on the map and in SVG exports", async () => {
  const { buildSVG } = await import("../js/core/svg.js");
  const route = (from, licence) => ({ type: "Feature", properties: { type: "route", ...(from && { "_transit.from": from, "_transit.source": licence }) }, geometry: { type: "LineString", coordinates: [[0, 0], [0.5, 0.5]] } });
  const layer = (visible, features) => ({ id: "L", label: "routes", style: { color: "#dc2626", width: 2, visible, labels: false }, geojson: { type: "FeatureCollection", features } });
  const layers = [
    layer(true, [route("Grand River Transit", "https://example.org/grt"), route("Grand River Transit", "https://example.org/grt"), route(null), route("GO Transit")]),
    layer(false, [route("Hidden Feed")]),
  ];
  // One per feed, by name, from visible layers only; routes with no timetable add nothing.
  assert.deepEqual(pluginCredits(layers), [{ group: "Timetables", names: [{ name: "GO Transit", url: null }, { name: "Grand River Transit", url: "https://example.org/grt" }] }]);
  const svg = buildSVG({ title: "", bounds: [-1, -1, 1, 1], width: 400, height: 400, legend: false, layers });
  assert.match(svg, />Timetables: GO Transit, Grand River Transit</);
  assert.match(svg, />© OpenStreetMap contributors</);
  assert.doesNotMatch(svg, /Hidden Feed/);
  // No timetables: no credit line.
  assert.doesNotMatch(buildSVG({ title: "", bounds: [-1, -1, 1, 1], width: 400, height: 400, legend: false, layers: [layer(true, [route(null)])] }), /Timetables/);
});

test("a route's timetable links its feed's Mobility Database page, not the agency's licence URL (which breaks)", async () => {
  const { feedPage } = await import("../js/plugins/transit/gtfs.js");
  const feed = { id: "mdb-3150", name: "Grand River Transit", networks: ["GRT"], license: "https://www.regionofwaterloo.ca/en/regionalGovernment/GRT_GTFSdata.asp", routes: [{ ref: "7", waits: { peak: 10, midday: 10, evening: 15, saturday: 15, sunday: 15 } }] };
  assert.equal(feedPage(feed), "https://mobilitydatabase.org/feeds/gtfs/mdb-3150");
  assert.equal(feedPage({ ...feed, id: "hand" }), feed.license);
});
