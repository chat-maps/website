// Tests for phrase -> OSM tag resolution and how it is reported. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog, resolveFeature, parseTagGuess, formatTags, spotThings } from "../js/map/core/catalog.js";
import { applyActions, emptySpec, featureToLayer, isUnsure, describeLayer, alternativesFor, applyAlternative, setConcept } from "../js/map/core/spec.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("parseTagGuess splits key=value pieces hidden behind |", () => {
  assert.deepEqual(parseTagGuess("route=waypoint|type=waypoint"), { route: "waypoint", type: "waypoint" });
  assert.deepEqual(parseTagGuess("type=route route=bus|tram"), { type: "route", route: ["bus", "tram"] });
  assert.deepEqual(parseTagGuess("amenity=school|amenity=college"), { amenity: ["school", "college"] });
  assert.deepEqual(parseTagGuess('"leisure=park"'), { leisure: "park" });
  assert.deepEqual(parseTagGuess("nonsense"), {});
});

test("spotThings finds the things a message names, without stop words or stray single words", () => {
  const spot = (text) => spotThings(catalog, text).map((h) => `${h.words}: ${formatTags(h.concept.tags)}`);
  assert.deepEqual(spot("show me bus routes and bus stops"), ["bus routes: type=route route=bus", "bus stops: highway=bus_stop"]);
  assert.deepEqual(spot("where are the parks?"), ["parks: leisure=park"]);
  // Synonyms count only for several words; colours and verbs aren't things.
  assert.deepEqual(spot("where can i put the green dots"), []);
  assert.deepEqual(spot("plot the grocery stores"), ["grocery stores: shop=supermarket|greengrocer|health_food"]);
  // Groceries are supermarkets, greengrocers and health food stores (#7); each on its own is just that.
  assert.deepEqual(spot("groceries"), ["groceries: shop=supermarket|greengrocer|health_food"]);
  assert.deepEqual(spot("supermarkets"), ["supermarkets: shop=supermarket"]);
  assert.deepEqual(spot("greengrocers"), ["greengrocers: shop=greengrocer"]);
  assert.deepEqual(spot("thanks!"), []);
});

test("formatTags abbreviates long value lists", () => {
  assert.equal(formatTags({ highway: ["motorway", "trunk", "primary", "secondary"], name: "*" }), "highway=motorway|trunk|primary|… name");
  assert.equal(formatTags({ amenity: "school" }), "amenity=school");
});

// Common phrases must resolve correctly with no help from the model's tag guess.
const EXPECTED = {
  schools: { amenity: "school" },
  "high schools": { amenity: "school" },
  universities: { amenity: "university" },
  colleges: { amenity: "college" },
  churches: { amenity: "place_of_worship", religion: "christian" },
  mosques: { amenity: "place_of_worship", religion: "muslim" },
  synagogues: { amenity: "place_of_worship", religion: "jewish" },
  "places of worship": { amenity: "place_of_worship" },
  "police stations": { amenity: "police" },
  pharmacies: { amenity: "pharmacy" },
  "community centres": { amenity: "community_centre" },
  "community centers": { amenity: "community_centre" },
  shops: { shop: "*" },
  parks: { leisure: "park" },
  hospitals: { amenity: "hospital" },
  libraries: { amenity: "library" },
  "civic boundaries": { boundary: "administrative", admin_level: "8" },
  "bus stops": { highway: "bus_stop" },
  "electoral boundaries": { boundary: "political" },
  ridings: { boundary: "political" },
};

for (const [phrase, tags] of Object.entries(EXPECTED)) {
  test(`"${phrase}" resolves without a tag guess`, () => {
    assert.deepEqual(resolveFeature(catalog, phrase, "")?.tags, tags);
  });
}

test("a nonsense tag guess doesn't derail a clear phrase", () => {
  const r = resolveFeature(catalog, "roads", "route=waypoint|type=waypoint");
  assert.equal(r.conceptName, "All roads");
});

test("electoral districts beat the model's administrative-boundary guess", () => {
  const r = resolveFeature(catalog, "Electoral Districts", "boundary=administrative district type=electoral");
  assert.deepEqual(r.tags, { boundary: "political" });
});

// An action as the model sends it.
const act = (op, fields = {}) => ({ op, ...fields });

test("added layers are reported as resolved concepts, not the model's guess", () => {
  const spec = emptySpec();
  const ch = applyActions(catalog, spec, {
    area: ["Kitchener, Ontario, Canada"],
    actions: [
      act("add", { what: "roads", osm: "route=waypoint|type=waypoint", color: "#008000" }),
      act("add", { what: "zzqx frobnicators" }),
    ],
  });
  assert.equal(spec.layers.length, 1);
  const notes = ch.notes.join("\n");
  assert.match(notes, /"roads" → All roads \(highway=motorway\|trunk\|primary\|…\)/);
  assert.doesNotMatch(notes, /waypoint/);
  assert.match(notes, /couldn't match "zzqx frobnicators"/);
  assert.match(notes, /area → Kitchener, Ontario, Canada/);
  assert.ok(ch.placesChanged);
  assert.equal(spec.title, "roads", "a new map gets a title from its layers");
});

// ---- match confidence ----

test("the original electoral mix-up is flagged as unsure, with reasons", () => {
  const raw = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8"));
  const without = prepareCatalog(raw.filter((c) => c.id !== "x/political"));
  const r = resolveFeature(without, "Electoral Districts", "boundary=administrative district type=electoral");
  assert.equal(r.match.sure, false);
  assert.match(r.match.reasons.join("\n"), /"electoral"[^\n]* didn.t match/);
  assert.match(r.match.reasons.join("\n"), /type=electoral/);
});

const SURE = {
  parks: "leisure=park",
  "transit routes": "type=route route=bus|tram",
  "civic boundaries": "boundary=administrative admin_level=8",
  "coffee shops": "amenity=cafe", // "shop" unmatched, but the guess agrees
  "cycling routes": "type=route route=bicycle",
  "electoral boundaries": "boundary=political",
  churches: "amenity=place_of_worship religion=christian",
  libraries: "",
};
for (const [phrase, guess] of Object.entries(SURE)) {
  test(`"${phrase}" is a confident match`, () => {
    assert.deepEqual(resolveFeature(catalog, phrase, guess).match, { sure: true, reasons: [] });
  });
}

test("unmatched words with a disagreeing guess are unsure", () => {
  const r = resolveFeature(catalog, "LRT stations", "railway=station station=light_rail");
  assert.equal(r.match.sure, false);
  assert.match(r.match.reasons[0], /"lrt"/);
});

test("custom tags from the model's guess are always unsure", () => {
  const r = resolveFeature(catalog, "flood plains", "natural=floodplain");
  assert.equal(r.conceptName, "Custom tags");
  assert.equal(r.match.sure, false);
});

test("alternatives, and picking one or a concept clears the warning", () => {
  const raw = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8"));
  const without = prepareCatalog(raw.filter((c) => c.id !== "x/political"));
  const l = featureToLayer(without, { phrase: "Electoral Districts", osm: "boundary=administrative type=electoral" }, 0);
  assert.ok(isUnsure(l));
  assert.match(describeLayer(l), /^⚠ .*\n  not sure: /);
  const alts = alternativesFor(without, l);
  assert.ok(alts.length >= 2);
  assert.ok(alts.every((a) => JSON.stringify(a.tags) !== JSON.stringify(l.tags)));
  assert.deepEqual(alts.at(-1), { conceptId: null, name: "Custom tags", tags: { boundary: "administrative", type: "electoral" } });

  applyAlternative(without, l, alts.at(-1));
  assert.equal(isUnsure(l), false);
  assert.deepEqual(l.tags, { boundary: "administrative", type: "electoral" });
  assert.equal(l.conceptName, "Custom tags");

  const l2 = featureToLayer(without, { phrase: "Electoral Districts", osm: "boundary=administrative type=electoral" }, 0);
  setConcept(without, l2, "x/admin/8");
  assert.equal(isUnsure(l2), false);
});

test("non-English words are kept, so they count as unmatched", () => {
  // Japanese for "electoral districts": these words used to vanish entirely.
  const r = resolveFeature(catalog, "選挙区", "boundary=administrative type=electoral");
  assert.equal(r?.match?.sure ?? false, false);
});

// A two-layer map in Kitchener and Waterloo, for the action tests.
function kwMap() {
  const spec = emptySpec();
  spec.places = [{ osm: "r1", name: "Kitchener", context: "Ontario, Canada", bbox: [0, 0, 1, 1] }, { osm: "r2", name: "Waterloo", context: "Ontario, Canada", bbox: [0, 0, 1, 1] }];
  spec.bbox = [0, 0, 1, 1];
  applyActions(catalog, spec, { area: [], actions: [
    act("add", { what: "regional boundaries", osm: "boundary=administrative admin_level=6", color: "#4a90e2" }),
    act("add", { what: "parks", osm: "leisure=park" }),
  ] });
  return spec;
}

test("replace keeps id and style; a repeated area isn't a change", () => {
  const spec = kwMap();
  const [l1] = spec.layers;
  const ch = applyActions(catalog, spec, {
    area: ["Kitchener-Waterloo, Ontario, Canada"],
    actions: [act("replace", { layer: l1.id, what: "electoral boundaries", osm: "boundary=political" }), act("remove", { layer: l1.id })],
  }, "replace the regional boundaries with electoral boundaries");
  assert.equal(ch.placesChanged, false);
  assert.deepEqual(spec.bbox, [0, 0, 1, 1]);
  assert.equal(spec.layers.length, 2);
  assert.equal(spec.layers[0], l1);
  assert.deepEqual(l1.tags, { boundary: "political" });
  assert.equal(l1.label, "electoral boundaries");
  assert.equal(l1.style.color, "#4a90e2");
  assert.ok(ch.refetch.has(l1.id));
  assert.match(ch.notes.join("\n"), /replaced L\d+ with "electoral boundaries" → Electoral districts/);
});

test("replace X with Y, when the model names X again: Y comes from the message", () => {
  const spec = kwMap();
  const [l1] = spec.layers;
  applyActions(catalog, spec, { area: [], actions: [act("replace", { layer: l1.id, what: "regional boundaries" })] },
    "replace the regional boundaries with electoral boundaries pls");
  assert.deepEqual(l1.tags, { boundary: "political" });
});

test("a replace sent for an add request adds instead", () => {
  const spec = kwMap();
  applyActions(catalog, spec, { area: [], actions: [act("replace", { layer: spec.layers[0].id, what: "schools", osm: "amenity=school" })] }, "add the schools too");
  assert.equal(spec.layers.length, 3);
  assert.deepEqual(spec.layers[0].tags, { boundary: "administrative", admin_level: "6" });
});

test("unknown layer ids are reported, not guessed", () => {
  const spec = kwMap();
  const ch = applyActions(catalog, spec, { area: [], actions: [act("remove", { layer: "L99" })] });
  assert.equal(spec.layers.length, 2);
  assert.match(ch.notes[0], /layer "L99", which doesn't exist/);
});

test("style: colour, relative width and labels", () => {
  const spec = kwMap();
  const [, parks] = spec.layers;
  const ch = applyActions(catalog, spec, { area: [], actions: [act("color", { layer: parks.id, color: "dark green" }), act("width", { layer: parks.id, width: "thicker" }), act("labels", { layer: parks.id, on: true })] }, "thicker dark green parks with labels");
  assert.equal(parks.style.color, "#166534");
  assert.ok(parks.style.width > 2);
  assert.equal(parks.style.labels, true);
  assert.equal(ch.refetch.size, 0);
  assert.match(ch.notes.join("; "), /colour dark green; L\d+: width \d+(\.5)?; L\d+: labels on/);
  applyActions(catalog, spec, { area: [], actions: [act("width", { layer: parks.id, width: "thin" }), act("labels", { layer: parks.id, on: false })] }, "thin parks, no names");
  assert.equal(parks.style.width, 1);
  assert.equal(parks.style.labels, false);
});

test("labels are off unless asked for, whatever the model says", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, { area: [], actions: [act("add", { what: "parks", osm: "leisure=park" }), act("add", { what: "ridings", osm: "boundary=political", labels: true })] }, "parks, and ridings with their names");
  assert.deepEqual(spec.layers.map((l) => l.style.labels), [false, true]);
  // Labels the model turned on unasked are ignored.
  applyActions(catalog, spec, { area: [], actions: [act("add", { what: "schools", osm: "amenity=school", labels: true }), act("labels", { layer: spec.layers[0].id, on: true })] }, "add schools");
  assert.deepEqual(spec.layers.map((l) => l.style.labels), [false, true, false]);
});

test("area: new places replace the old", () => {
  const spec = kwMap();
  const ch = applyActions(catalog, spec, { area: ["Hamilton, Ontario, Canada", "Burlington, Ontario, Canada"], actions: [] });
  assert.ok(ch.placesChanged);
  assert.deepEqual(spec.places, ["Hamilton, Ontario, Canada", "Burlington, Ontario, Canada"]);
  assert.equal(spec.bbox, null);
});

test("colour names the app doesn't know are reported and ignored", () => {
  const spec = kwMap();
  const [, parks] = spec.layers;
  const before = parks.style.color;
  const ch = applyActions(catalog, spec, { area: [], actions: [act("color", { layer: parks.id, color: "burgundy" })] });
  assert.equal(parks.style.color, before);
  assert.match(ch.notes.join("\n"), /didn't recognise the colour "burgundy"/);
});

test("an add for what the map already shows is skipped", () => {
  const spec = kwMap();
  const ch = applyActions(catalog, spec, { area: ["Cambridge, Ontario, Canada"], actions: [act("add", { what: "parks", osm: "leisure=park" })] }, "now do Cambridge");
  assert.equal(spec.layers.length, 2);
  assert.ok(ch.placesChanged);
  assert.match(ch.notes.join("\n"), /L\d+ already shows Parks/);
});

test("a concept's colour hint: parks in green, unless a layer is green already or a colour is said", async () => {
  const { resolveColor, DEFAULT_COLORS } = await import("../js/map/core/colors.js");
  const green = resolveColor("green");
  const parks = (used, color) => featureToLayer(catalog, { phrase: "parks", osm: "leisure=park", color }, used).style.color;
  assert.equal(parks([]), green);
  assert.equal(parks([DEFAULT_COLORS[0]]), green);
  assert.equal(parks([green]), DEFAULT_COLORS[0]);
  assert.equal(parks([], "purple"), resolveColor("purple"));
  // Without a hint: the next default colour, as before.
  assert.equal(featureToLayer(catalog, { phrase: "schools", osm: "amenity=school" }, []).style.color, DEFAULT_COLORS[0]);
});

test("lakes: natural=water with water=lake, or with no water= (most lakes in OSM), not ponds or rivers", async () => {
  const { layerFilter } = await import("../js/shared/filters.js");
  const cat = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
  const spec = emptySpec();
  applyActions(cat, spec, { actions: [{ op: "add", what: "lakes" }] });
  const [l] = spec.layers;
  assert.equal(l.conceptId, "x/lakes");
  const f = layerFilter(l);
  assert.deepEqual([{ natural: "water" }, { natural: "water", water: "lake" }, { natural: "water", water: "pond" }, { natural: "water", water: "river" }].map((t) => f(t, "way")), [true, true, false, false]);
  assert.equal(formatTags(l.tags, 3, l.not, l.also), "natural=water water=lake|none");
});
