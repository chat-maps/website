// Tests for phrase -> OSM tag resolution and how it is reported. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog, resolveFeature, parseTagGuess, formatTags } from "../js/catalog.js";
import { specFromParse, describeInterpretation, applyEdits, emptySpec } from "../js/spec.js";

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
