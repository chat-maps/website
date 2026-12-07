// Tests for phrase -> OSM tag resolution and how it is reported. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog, resolveFeature, parseTagGuess, formatTags } from "../js/catalog.js";
import { specFromParse, describeInterpretation, applyEdits, emptySpec, featureToLayer, isUnsure, describeLayer, alternativesFor, applyAlternative, setConcept } from "../js/spec.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("parseTagGuess splits key=value pieces hidden behind |", () => {
  assert.deepEqual(parseTagGuess("route=waypoint|type=waypoint"), { route: "waypoint", type: "waypoint" });
  assert.deepEqual(parseTagGuess("type=route route=bus|tram"), { type: "route", route: ["bus", "tram"] });
  assert.deepEqual(parseTagGuess("amenity=school|amenity=college"), { amenity: ["school", "college"] });
  assert.deepEqual(parseTagGuess('"leisure=park"'), { leisure: "park" });
  assert.deepEqual(parseTagGuess("nonsense"), {});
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

test("describeInterpretation reports resolved concepts, not the model's guess", () => {
  const parsed = {
    title: "Kitchener",
    places: ["Kitchener, Ontario, Canada"],
    features: [
      { phrase: "roads", osm: "route=waypoint|type=waypoint", color: "#008000", emphasis: "normal" },
      { phrase: "zzqx frobnicators", osm: "", color: "#000000", emphasis: "normal" },
    ],
  };
  const spec = specFromParse(catalog, parsed);
  const text = describeInterpretation(parsed, spec);
  assert.match(text, /"roads" → All roads \(highway=motorway\|trunk\|primary\|…\)/);
  assert.doesNotMatch(text, /waypoint/);
  assert.match(text, /no OSM concept found for "zzqx frobnicators"/);
  assert.match(text, /Area: Kitchener, Ontario, Canada/);
});

test("applyEdits notes describe added layers and unmatched phrases", () => {
  const spec = emptySpec();
  const ch = applyEdits(catalog, spec, {
    add: [
      { phrase: "schools", osm: "", color: "#ff0000", emphasis: "normal" },
      { phrase: "zzqx frobnicators", osm: "", color: "#000000", emphasis: "normal" },
    ],
  });
  assert.equal(spec.layers.length, 1);
  assert.match(ch.notes[0], /"schools" → Schools \(amenity=school\)/);
  assert.match(ch.notes[1], /couldn't match "zzqx frobnicators"/);
});

// ---- match confidence ----

test("the original electoral mix-up is flagged as unsure, with reasons", () => {
  const raw = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8"));
  const without = prepareCatalog(raw.filter((c) => c.id !== "x/political"));
  const r = resolveFeature(without, "Electoral Districts", "boundary=administrative district type=electoral");
  assert.equal(r.match.sure, false);
  assert.match(r.match.reasons.join("\n"), /"electoral" didn't match/);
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

test("applyEdits: replace keeps id and style; repeated places aren't a change", () => {
  const spec = specFromParse(catalog, {
    title: "KW",
    places: ["Kitchener, Ontario, Canada; Waterloo, Ontario, Canada"],
    features: [{ phrase: "regional boundaries", osm: "boundary=administrative admin_level=6", color: "#4a90e2", emphasis: "normal" }],
  });
  assert.deepEqual(spec.places, ["Kitchener, Ontario, Canada", "Waterloo, Ontario, Canada"]);
  spec.bbox = [0, 0, 1, 1];
  const ch = applyEdits(catalog, spec, {
    title: "",
    places: ["Kitchener, Ontario, Canada; Waterloo, Ontario, Canada"],
    add: [],
    replace: [{ layer: "L1", phrase: "electoral boundaries", osm: "boundary=political" }].map((r) => ({ ...r, layer: spec.layers[0].id })),
    remove: [spec.layers[0].id],
    restyle: [],
  });
  assert.equal(ch.placesChanged, false);
  assert.deepEqual(spec.bbox, [0, 0, 1, 1]);
  assert.equal(spec.layers.length, 1);
  const l = spec.layers[0];
  assert.deepEqual(l.tags, { boundary: "political" });
  assert.equal(l.label, "electoral boundaries");
  assert.equal(l.style.color, "#4a90e2");
  assert.ok(ch.refetch.has(l.id));
  assert.match(ch.notes.join("\n"), /replaced L\d+ with "electoral boundaries" → Electoral districts/);
});

test("labels: off unless asked for, and toggled by restyle", () => {
  const spec = specFromParse(catalog, { title: "t", places: [], features: [
    { phrase: "parks", osm: "leisure=park", color: "#3c896d", emphasis: "normal", labels: false },
    { phrase: "ridings", osm: "boundary=political", color: "#888888", emphasis: "normal", labels: true },
  ] });
  assert.deepEqual(spec.layers.map((l) => l.style.labels), [false, true]);
  const none = { title: "", places: [], add: [], replace: [], remove: [] };
  applyEdits(catalog, spec, { ...none, restyle: [{ layer: spec.layers[0].id, color: "", width: 0, dash: "unchanged", visible: "unchanged", labels: "show" }] });
  applyEdits(catalog, spec, { ...none, restyle: [{ layer: spec.layers[1].id, color: "", width: 0, dash: "unchanged", visible: "unchanged", labels: "hide" }] });
  assert.deepEqual(spec.layers.map((l) => l.style.labels), [true, false]);
});
