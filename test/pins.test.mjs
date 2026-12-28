// Tests for pins (js/map/core/pins.js) and pinning by address in the chat. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeFilter } from "../js/shared/filters.js";
import { parseAddress, numberLast, addressPrefix, streetKey, addressMatches, pinNameIn, pinTextIn, namedPins, pinsForName, nameSuggestions, pinRemoval, pinRename, pinAt, pinsSVG, pinsGeoJSON, suggestionLines, withAreaPlaces, crossingIn, crossingPins } from "../js/map/core/pins.js";
import { houseNumbers } from "../js/shared/filters.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec, featureToLayer } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { localPlacesFetch } from "../tools/local-places.mjs";

test("addresses in messages", () => {
  assert.deepEqual(parseAddress("35 Dekay"), { number: "35", street: "Dekay", place: null, explicit: false });
  assert.deepEqual(parseAddress("pin 35 Dekay Street"), { number: "35", street: "Dekay Street", place: null, explicit: true });
  assert.deepEqual(parseAddress("add 1234 Fort St, Victoria, BC"), { number: "1234", street: "Fort St", place: "Victoria, BC", explicit: false });
  assert.deepEqual(parseAddress("drop a pin at 12B King St W."), { number: "12b", street: "King St W", place: null, explicit: true });
  assert.equal(parseAddress("Put a pin on 9 Elm Ave").explicit, true);
  assert.equal(parseAddress("parks and schools"), null);
  assert.equal(parseAddress("buses every 15 minutes"), null);
  assert.equal(parseAddress("make it 3"), null);
  assert.equal(parseAddress("35 7"), null);
});

test("street names match whatever the abbreviations", () => {
  assert.equal(streetKey("Fort Street"), streetKey("fort st."));
  assert.equal(streetKey("St. Clair Avenue West"), " st clair ave w ");
  assert.ok(streetKey("Dekay Street").includes(streetKey("dekay")));
  assert.ok(!streetKey("Dekayview Street").includes(streetKey("dekay")));
  // Numbered streets, spelled out or not.
  assert.equal(streetKey("Fifth Street"), streetKey("5th St"));
  assert.equal(streetKey("Twenty-First Avenue"), " 21st ave ");
  assert.equal(streetKey("Second Ave N"), streetKey("2nd Avenue North"));
  assert.equal(streetKey("Eleventh St"), " 11th st ");
  assert.equal(streetKey("Ninety-Third St"), " 93rd st ");
  assert.equal(streetKey("Thirtieth St"), " 30th st ");
  const fifth = { type: "Feature", properties: { "addr:housenumber": "1234", "addr:street": "Fifth Street" }, geometry: { type: "Point", coordinates: [-123.35, 48.43] } };
  assert.deepEqual(addressMatches([fifth], { number: "1234", street: "5th St" }).map((x) => x.label), ["1234 Fifth Street"]);
  const fifthNum = { ...fifth, properties: { ...fifth.properties, "addr:street": "5th Street" } };
  assert.deepEqual(addressMatches([fifthNum], { number: "1234", street: "Fifth St" }).map((x) => x.label), ["1234 5th Street"]);
  // The street's type missing on one side, or different: only when nothing matches exactly.
  const at = (street, number = "770") => ({ type: "Feature", properties: { "addr:housenumber": number, "addr:street": street }, geometry: { type: "Point", coordinates: [-123.4, 48.4] } });
  const labels = (fs, street, number = "770") => addressMatches(fs, { number, street }).map((x) => x.label);
  assert.deepEqual(labels([at("Central Spur")], "Central Spur Rd"), ["770 Central Spur"]);
  assert.deepEqual(labels([at("Central Spur Road")], "Central Spur"), ["770 Central Spur Road"]);
  assert.deepEqual(labels([at("Fort Street"), at("Fort Avenue")], "Fort St"), ["770 Fort Street"]);
  assert.deepEqual(labels([at("Fort Avenue"), at("Fort Road")], "Fort St"), ["770 Fort Avenue", "770 Fort Road"]);
  assert.deepEqual(labels([at("St Clair Avenue West")], "St Clair Ave W"), ["770 St Clair Avenue West"]);
  assert.deepEqual(labels([at("Clair Road")], "St Clair"), []);
  assert.deepEqual(labels([at("Central Spur")], "Central St"), []);
});

const place = (type, coords, tags) => ({ type: "Feature", properties: { "@type": type === "Point" ? "node" : "way", ...tags }, geometry: { type, coordinates: coords } });
const box = (x, y) => [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y + 0.001], [x, y]]];

test("an address found as a point and a building counts once, at the point", () => {
  const fs = [
    place("Polygon", box(-80.5, 43.4), { "addr:housenumber": "35", "addr:street": "Dekay Street", building: "house" }),
    place("Point", [-80.4995, 43.4005], { "addr:housenumber": "35", "addr:street": "Dekay Street" }),
  ];
  assert.deepEqual(addressMatches(fs, { number: "35", street: "dekay st" }), [{ label: "35 Dekay Street", lng: -80.4995, lat: 43.4005 }]);
  // The point with its town, the building without (as 35 Dekay Street is in OSM).
  fs[1].properties["addr:city"] = "Kitchener";
  assert.deepEqual(addressMatches(fs, { number: "35", street: "dekay" }), [{ label: "35 Dekay Street", lng: -80.4995, lat: 43.4005 }]);
  // A building alone: its middle.
  assert.deepEqual(addressMatches(fs.slice(0, 1), { number: "35", street: "Dekay" }), [{ label: "35 Dekay Street", lng: -80.4995, lat: 43.4005 }]);
});

test("one choice per street; towns named only when they differ; other numbers and streets left out", () => {
  const fs = [
    place("Point", [1, 1], { "addr:housenumber": "10", "addr:street": "King Street East", "addr:city": "Kitchener" }),
    place("Point", [2, 2], { "addr:housenumber": "10", "addr:street": "King Street West", "addr:city": "Kitchener" }),
    place("Point", [3, 3], { "addr:housenumber": "10", "addr:street": "Kingsway Drive" }),
    place("Point", [4, 4], { "addr:housenumber": "100", "addr:street": "King Street East" }),
  ];
  assert.deepEqual(addressMatches(fs, { number: "10", street: "King St" }).map((m) => m.label), ["10 King Street East", "10 King Street West"]);
  const twoTowns = [
    place("Point", [1, 1], { "addr:housenumber": "5", "addr:street": "Main Street", "addr:city": "Elmira" }),
    place("Point", [2, 2], { "addr:housenumber": "5", "addr:street": "Main Street", "addr:city": "Ayr" }),
  ];
  assert.deepEqual(addressMatches(twoTowns, { number: "5", street: "main" }).map((m) => m.label), ["5 Main Street, Ayr", "5 Main Street, Elmira"]);
});

test("a pin dropped on the map: at a point feature, else where clicked; named by address, else name", () => {
  assert.deepEqual(pinAt(place("Point", [1.5, 2.5], { name: "Hotel X", "addr:housenumber": "4", "addr:street": "Bay St" }), [9, 9]), { lng: 1.5, lat: 2.5, label: "4 Bay St", note: "" });
  assert.deepEqual(pinAt(place("Polygon", box(0, 0), { name: "Victoria Park" }), [0.0004, 0.0006]), { lng: 0.0004, lat: 0.0006, label: "Victoria Park", note: "" });
  assert.deepEqual(pinAt(null, [1, 2]), { lng: 1, lat: 2, label: "", note: "" });
});

test("pins are numbered on the map and in the SVG", () => {
  const pins = [{ lng: 0, lat: 0, label: "A & B", note: "" }, { lng: 1, lat: 1, label: "", note: "" }];
  assert.deepEqual(pinsGeoJSON(pins).features.map((f) => f.properties.n), [1, 2]);
  const svg = pinsSVG(pins, ([x, y]) => [x * 10, y * 10]).join("");
  assert.match(svg, />1<\/text>.*A &amp; B.*>2<\/text>/s);
});

// The chat, with a stand-in for the OSM address search.
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const noPlaces = async () => new Response("", { status: 404 });
const STREETS = {
  35: [place("Point", [-80.49, 43.45], { "addr:housenumber": "35", "addr:street": "Dekay Street" })],
  10: [
    place("Point", [1, 1], { "addr:housenumber": "10", "addr:street": "King Street East" }),
    place("Point", [2, 2], { "addr:housenumber": "10", "addr:street": "King Street West" }),
  ],
};
const chat = async (text, spec = emptySpec()) => {
  const asked = [];
  const findAddress = async (n, bbox) => (asked.push([n, bbox]), STREETS[n] || []);
  const out = await interpret({ catalog, spec, text, fetch: noPlaces, findAddress });
  return { ...out, spec, asked };
};

test("chat: an address pins it; with a pin verb or alone", async () => {
  for (const text of ["pin 35 Dekay St", "35 dekay", "add 35 Dekay Street"]) {
    const { spec, changes, by } = await chat(text);
    assert.equal(by, "parser", text);
    assert.deepEqual(spec.pins, [{ lng: -80.49, lat: 43.45, label: "35 Dekay Street", note: "" }], text);
    assert.deepEqual(changes.notes, ["pinned 1: 35 Dekay Street"], text);
  }
});

test("chat: the same place again isn't pinned twice; numbers follow on", async () => {
  const spec = emptySpec();
  await chat("pin 35 Dekay St", spec);
  const { changes } = await chat("pin 35 Dekay St", spec);
  assert.deepEqual(changes.notes, ["pin 1 is already there"]);
  assert.equal(spec.pins.length, 1);
});

test("chat: an address with its number last, unless a place is called that", async () => {
  assert.deepEqual(numberLast("pin Friedrichstraße 43 a"), { number: "43a", street: "Friedrichstraße", place: null, explicit: true, last: true });
  assert.deepEqual(numberLast("pin rue du 8 mai 1945 12, Paris"), { number: "12", street: "rue du 8 mai 1945", place: "Paris", explicit: true, last: true });
  for (const text of ["pin 35 Dekay St", "Dekay St 35", "pin Dekay St", "pin casa loma", "add 5th Ave 3"]) assert.equal(numberLast(text), null, text);
  const said = async (text, lookup = async () => null) => {
    const spec = emptySpec();
    const out = await interpret({ catalog, spec, text, fetch: realPlaces, findAddress: async (n) => STREETS[n] || [], lookup });
    return { pins: spec.pins.map((p) => p.label), notes: out.changes.notes, choices: (out.pinChoices || []).map((c) => c.label) };
  };
  assert.deepEqual((await said("pin dekay st 35")).pins, ["Dekay Street 35"]);
  assert.deepEqual((await said("pin dekay st 35, kitchener, on")).pins, ["Dekay Street 35"]);
  assert.deepEqual((await said("pin king st 10")).choices, ["King Street East 10", "King Street West 10"]);
  assert.deepEqual((await said("pin nowhere road 99")).notes, ["couldn't find nowhere road 99 in the area"]);
  const pier = place("Point", [-63.57, 44.64], { tourism: "museum", name: "Dekay 35" });
  assert.deepEqual((await said("pin dekay 35", async () => ({ features: [pier], tags: {} }))).pins, ["Dekay 35"]);
});

test("chat: an area too big to look for an address in says so", async () => {
  const { changes } = await interpret({ catalog, spec: emptySpec(), text: "pin 35 dekay st", fetch: realPlaces, findAddress: async () => null, lookup: async () => null });
  assert.deepEqual(changes.notes, ["the area is too big to look for 35 dekay st: zoom in, or add its town after a comma"]);
});

test("chat: several matches are offered; none says so", async () => {
  const two = await chat("pin 10 King St");
  assert.deepEqual(two.pinChoices.map((c) => c.label), ["10 King Street East", "10 King Street West"]);
  assert.deepEqual(two.spec.pins, []);
  const none = await chat("pin 99 Nowhere Road");
  assert.deepEqual(none.changes.notes, ["couldn't find 99 Nowhere Road in the area"]);
  assert.deepEqual(none.spec.pins, []);
});

// With a town after a comma, the real place index, and a name lookup that
// finds nothing called "35 dekay" (as in the app).
const realPlaces = localPlacesFetch();
const inTown = async (text, spec = emptySpec()) => {
  const asked = [];
  const findAddress = async (n, bbox) => (asked.push([n, bbox]), STREETS[n] || []);
  const lookup = async () => null;
  const out = await interpret({ catalog, spec, text, fetch: realPlaces, findAddress, lookup });
  return { ...out, spec, asked };
};

test("chat: an address with a town, on an empty map, sets the area and pins it (#179)", async () => {
  for (const text of ["35 dekay, kitchener, on", "35 dekay st, kitchener, on", "pin 35 dekay st, kitchener, on"]) {
    const { spec, changes, asked } = await inTown(text);
    assert.deepEqual(spec.places.map((p) => `${p.name}, ${p.context}`), ["Kitchener, Ontario, Canada"], text);
    assert.deepEqual(spec.pins, [{ lng: -80.49, lat: 43.45, label: "35 Dekay Street", note: "" }], text);
    assert.deepEqual(changes.notes, ["pinned 1: 35 Dekay Street", "area → Kitchener, Ontario, Canada"], text);
    assert.equal(asked.length, 1, text);
  }
});

test("chat: an address with a town, on a map with an area, looks there and keeps the area (#179)", async () => {
  const spec = emptySpec();
  spec.places = [{ osm: "r1", name: "Waterloo", kind: "city", context: "Ontario, Canada", bbox: [-80.6, 43.4, -80.5, 43.5] }];
  const before = structuredClone(spec.places);
  for (const text of ["35 dekay, kitchener, on", "pin 35 dekay st, kitchener, on"]) {
    spec.pins = [];
    const { changes, asked } = await inTown(text, spec);
    assert.deepEqual(spec.places, before, text);
    assert.deepEqual(changes.notes, ["pinned 1: 35 Dekay Street"], text);
    assert.notDeepEqual(asked[0][1], before[0].bbox, text); // looked in Kitchener
  }
});

test("chat: a name with a town that's found isn't taken for an address (#179)", async () => {
  const shop = place("Point", [-80.5, 43.45], { shop: "convenience", name: "7-Eleven" });
  const asked = [];
  const out = await interpret({ catalog, spec: emptySpec(), text: "7 eleven, kitchener, on", fetch: realPlaces, findAddress: async (n) => (asked.push(n), []), lookup: async () => ({ features: [shop], tags: {} }) });
  assert.deepEqual(asked, []);
  assert.equal(out.reply.actions[0].op, "add");
});

test("chat: messages that aren't addresses don't look for one", async () => {
  const { asked, spec } = await chat("show parks");
  assert.deepEqual(asked, []);
  assert.equal(spec.layers.length, 1);
  assert.deepEqual(spec.pins, []);
});

test("chat: pins don't disturb the layers", async () => {
  const spec = emptySpec();
  spec.layers.push({ ...featureToLayer(catalog, { phrase: "parks", osm: "leisure=park" }, 0), id: "L1" });
  await chat("pin 35 Dekay St", spec);
  assert.equal(spec.layers.length, 1);
  assert.equal(spec.pins.length, 1);
});

test("suggestions: an address being typed", () => {
  assert.deepEqual(addressPrefix("35 "), { number: "35", street: "" });
  assert.deepEqual(addressPrefix("pin 35 De"), { number: "35", street: "De" });
  assert.deepEqual(addressPrefix("add 12B King St E"), { number: "12b", street: "King St E" });
  assert.equal(addressPrefix("35"), null); // the number may go on
  assert.equal(addressPrefix("parks"), null);
  assert.equal(addressPrefix("35 Dekay, Wat"), null); // a town: not suggested
});

test("suggestions: the street typed so far, abbreviated or not", () => {
  const fs = [
    place("Point", [1, 1], { "addr:housenumber": "35", "addr:street": "Dekay Street" }),
    place("Point", [2, 2], { "addr:housenumber": "35", "addr:street": "Devon Street" }),
    place("Point", [3, 3], { "addr:housenumber": "35", "addr:street": "Lodge Street" }),
    place("Point", [4, 4], { "addr:housenumber": "35", "addr:street": "Beasley Drive" }),
  ];
  const sug = (street) => addressMatches(fs, { number: "35", street, prefix: true }).map((m) => m.label);
  assert.deepEqual(sug("De"), ["35 Dekay Street", "35 Devon Street"]);
  assert.deepEqual(sug("dek"), ["35 Dekay Street"]);
  assert.deepEqual(sug("dekay stre"), ["35 Dekay Street"]);
  assert.deepEqual(sug("dekay st"), ["35 Dekay Street"]);
  assert.deepEqual(sug("dge"), []);
  assert.deepEqual(sug("dr"), []); // the name's start, not any word (Beasley Drive)
  // A word typed in full that's shortened ("north" as "n"): that word, not any street starting with its letter.
  const more = [
    place("Point", [5, 5], { "addr:housenumber": "327", "addr:street": "Newport Drive" }),
    place("Point", [6, 6], { "addr:housenumber": "327", "addr:street": "Northfield Drive" }),
    place("Point", [7, 7], { "addr:housenumber": "327", "addr:street": "N Somerset Drive" }),
    place("Point", [8, 8], { "addr:housenumber": "327", "addr:street": "Stanley Avenue" }),
    place("Point", [9, 9], { "addr:housenumber": "327", "addr:street": "St Clair Avenue" }),
  ];
  const at = (street) => addressMatches(more, { number: "327", street, prefix: true }).map((m) => m.label).sort();
  assert.deepEqual(at("north"), ["327 N Somerset Drive", "327 Northfield Drive"]);
  assert.deepEqual(at("saint"), ["327 St Clair Avenue"]);
  assert.deepEqual(at("st"), ["327 St Clair Avenue", "327 Stanley Avenue"]); // a start, still
  // Sent as a message, the street must be whole words.
  assert.deepEqual(addressMatches(fs, { number: "35", street: "dek" }), []);
});

test("removing pins: by number, by name, all", () => {
  const pins = [{ label: "35 Dekay Street" }, { label: "Hotel Grand" }, { label: "" }];
  assert.deepEqual(pinRemoval("remove pin 2", pins).indexes, [1]);
  assert.deepEqual(pinRemoval("delete pins 1 and 3", pins).indexes, [0, 2]);
  assert.deepEqual(pinRemoval("unpin 2", pins).indexes, [1]);
  assert.deepEqual(pinRemoval("remove the pins", pins).indexes, [0, 1, 2]);
  assert.deepEqual(pinRemoval("remove 35 Dekay", pins), { indexes: [0], missing: [], explicit: false });
  assert.deepEqual(pinRemoval("delete the pin at 35 dekay st", pins).indexes, [0]);
  assert.deepEqual(pinRemoval("remove pin 9", pins).missing, [9]);
  assert.equal(pinRemoval("remove parks", pins), null);
  assert.equal(pinRemoval("remove 2", pins), null); // could be anything: not a pin
});

test("chat: remove pins", async () => {
  const spec = emptySpec();
  await chat("pin 35 Dekay St", spec);
  await chat("pin 10 King St", spec); // two choices: nothing pinned
  spec.pins.push({ lng: 5, lat: 5, label: "Hotel Grand", note: "" });
  const byName = await chat("remove 35 dekay", spec);
  assert.deepEqual(byName.changes.notes, ["removed pin 1: 35 Dekay Street", "pin 2 is now pin 1"]);
  assert.deepEqual(spec.pins.map((p) => p.label), ["Hotel Grand"]);
  spec.pins.push({ lng: 6, lat: 6, label: "", note: "" });
  assert.deepEqual((await chat("remove pin 2", spec)).changes.notes, ["removed pin 2"]); // the last: nothing moves
  const missing = await chat("remove pin 4", spec);
  assert.deepEqual(missing.changes.notes, ["there's no pin 4"]);
  await chat("remove pin 1", spec);
  assert.deepEqual(spec.pins, []);
  assert.deepEqual((await chat("remove the pins", spec)).changes.notes, ["there are no pins"]);
});

test("chat: removing a layer still removes the layer, pins or not", async () => {
  const spec = emptySpec();
  spec.layers.push({ ...featureToLayer(catalog, { phrase: "parks", osm: "leisure=park" }, 0), id: "L1" });
  spec.pins.push({ lng: 5, lat: 5, label: "Victoria Park", note: "" });
  await chat("remove the parks", spec);
  assert.equal(spec.layers.length, 0);
  assert.equal(spec.pins.length, 1);
});

test("renaming pins", () => {
  const pins = [{ label: "96 Blucher Street" }, { label: "20 Ellen Street East" }, { label: "" }];
  const r = (t) => { const x = pinRename(t, pins); return x && [x.indexes, x.label, x.missing, x.unknown]; };
  assert.deepEqual(r("rename 96 blucher street to Brenden's house"), [[0], "Brenden's house", [], undefined]);
  assert.deepEqual(r("rename 96 blucher to “Brenden's house”"), [[0], "Brenden's house", [], undefined]);
  assert.deepEqual(r("call pin 3 the blue house"), [[2], "the blue house", [], undefined]);
  assert.deepEqual(r("rename pin 2 to Ellen"), [[1], "Ellen", [], undefined]);
  assert.deepEqual(r("name #3 as Corner lot."), [[2], "Corner lot", [], undefined]);
  assert.deepEqual(r("rename pin 7 to x"), [[], "x", [7], undefined]);
  assert.deepEqual(r("rename the pin at 5 main st to x"), [[], "x", [], "5 main st"]);
  assert.equal(r("rename the parks to green spaces"), null); // no pin is called that: not about pins
});

test("chat: rename a pin", async () => {
  const spec = emptySpec();
  await chat("pin 35 Dekay St", spec);
  const { changes, by } = await chat("rename 35 dekay to Brenden's house", spec);
  assert.equal(by, "parser");
  assert.deepEqual(changes.notes, ["renamed pin 1 (35 Dekay Street) to “Brenden's house”"]);
  assert.equal(spec.pins[0].label, "Brenden's house");
  assert.deepEqual((await chat("remove brendens house", spec)).changes.notes, ["removed pin 1: Brenden's house"]);
});

test("house numbers: one, a list, a range", () => {
  assert.deepEqual(houseNumbers("35"), ["35"]);
  assert.deepEqual(houseNumbers("12B"), ["12b"]);
  assert.deepEqual(houseNumbers("404,406,408"), ["404", "406", "408"]);
  assert.deepEqual(houseNumbers("404; 406"), ["404", "406"]);
  assert.deepEqual(houseNumbers("404-408"), ["404", "408", "404-408"]); // (its ends, not 405-407, #1019)
  assert.deepEqual(houseNumbers("404 - 408; 410"), ["404", "408", "404-408", "410"]);
  assert.deepEqual(houseNumbers("1-9999"), ["1-9999"]); // not a range anyone means
});

test("an address in a list of numbers is found, and named by the number asked", () => {
  const fs = [place("Polygon", box(-80.49, 43.45), { "addr:housenumber": "404,406,408", "addr:street": "King Street East" })];
  assert.deepEqual(addressMatches(fs, { number: "406", street: "king st e" }).map((m) => m.label), ["406 King Street East"]);
});

test("pinning a name", () => {
  assert.equal(pinNameIn("pin kaufman lofts"), "kaufman lofts");
  assert.equal(pinNameIn("drop a pin at the Kaufman Lofts"), "Kaufman Lofts");
  assert.equal(pinNameIn("pin 35 Dekay St"), null); // an address
  assert.equal(pinNameIn("show kaufman lofts"), null); // a layer, not a pin
});

test("named pins: one per place; same name nearby is one place, at its most exact feature", () => {
  const lofts = [
    place("Polygon", [[[-80.50, 43.45], [-80.497, 43.45], [-80.497, 43.453], [-80.50, 43.453], [-80.50, 43.45]]], { landuse: "residential", name: "Kaufman Lofts" }),
    place("Polygon", box(-80.499, 43.451), { building: "industrial", name: "Kaufman Lofts" }),
  ];
  assert.deepEqual(namedPins(lofts), [{ label: "Kaufman Lofts", lng: -80.4985, lat: 43.4515, offer: "Kaufman Lofts" }]);
  const walmarts = [
    place("Point", [-80.45, 43.42], { name: "Walmart", "addr:housenumber": "2960", "addr:street": "Kingsway Drive" }),
    place("Point", [-80.55, 43.48], { name: "Walmart", "addr:housenumber": "335", "addr:street": "Farmers Market Road" }),
  ];
  assert.deepEqual(namedPins(walmarts).map((p) => [p.label, p.offer]), [["Walmart", "Walmart, 2960 Kingsway Drive"], ["Walmart", "Walmart, 335 Farmers Market Road"]]);
  // A store's pharmacy and garden centre (same brand, other names, close by): one place.
  const store = [
    place("Polygon", box(-80.45, 43.42), { shop: "supermarket", brand: "Walmart", name: "Walmart Supercentre", "addr:housenumber": "1400", "addr:street": "Ottawa Street South" }),
    place("Point", [-80.4497, 43.4203], { amenity: "pharmacy", brand: "Walmart", name: "Walmart Pharmacy" }),
    place("Point", [-80.4502, 43.4199], { shop: "garden_centre", brand: "Walmart", name: "Walmart Garden Centre" }),
  ];
  assert.deepEqual(namedPins(store).map((p) => p.offer), ["Walmart Supercentre, 1400 Ottawa Street South"]);
  // A big park mapped twice (a park and a nature reserve), their middles far apart but overlapping: one place.
  const huron = [
    place("Polygon", [[[-80.47, 43.39], [-80.45, 43.39], [-80.45, 43.40], [-80.47, 43.40], [-80.47, 43.39]]], { leisure: "park", name: "Huron Natural Area" }),
    place("Polygon", [[[-80.46, 43.385], [-80.44, 43.385], [-80.44, 43.395], [-80.46, 43.395], [-80.46, 43.385]]], { leisure: "nature_reserve", name: "Huron Natural Area" }),
  ];
  assert.equal(namedPins(huron).length, 1);
  // Alike and apart: told apart by what they are.
  const apart = [
    place("Point", [-80.5, 43.4], { tourism: "museum", name: "Schneider Haus" }),
    place("Point", [-80.3, 43.6], { amenity: "restaurant", name: "Schneider Haus" }),
  ];
  assert.deepEqual(namedPins(apart).map((p) => p.offer), ["Schneider Haus (museum)", "Schneider Haus (restaurant)"]);
  // Other names, one address, close by (a museum and its historic site): one place, the shorter name.
  const haus = [
    place("Point", [-80.4861, 43.4447], { tourism: "museum", name: "Joseph Schneider Haus", "addr:housenumber": "466", "addr:street": "Queen Street South" }),
    place("Polygon", box(-80.4866, 43.4443), { historic: "yes", name: "Joseph Schneider Haus National Historic Site", "addr:housenumber": "466", "addr:street": "Queen Street South" }),
  ];
  assert.deepEqual(namedPins(haus).map((p) => p.offer), ["Joseph Schneider Haus, 466 Queen Street South"]);
  // One address, names that don't say each other (a campus and its rink): two (#351).
  const campus = [
    place("Polygon", box(-75.6972, 45.3857), { amenity: "university", name: "Carleton University", "addr:housenumber": "1125", "addr:street": "Colonel By Drive" }),
    place("Point", [-75.6950, 45.3830], { leisure: "ice_rink", name: "Carleton Ice House", "addr:housenumber": "1125", "addr:street": "Colonel By Drive" }),
  ];
  assert.deepEqual(namedPins(campus).map((p) => p.label), ["Carleton Ice House", "Carleton University"]);
  // A neighbourhood and a bay of its name, close by: two, each pinned on its own (issue #134).
  const jamesBay = [
    place("Polygon", [[[-123.375, 48.42], [-123.367, 48.42], [-123.367, 48.424], [-123.375, 48.424], [-123.375, 48.42]]], { natural: "bay", name: "James Bay" }),
    place("Point", [-123.3782, 48.4182], { place: "neighbourhood", name: "James Bay" }),
  ];
  assert.deepEqual(namedPins(jamesBay).map((p) => [p.offer, p.lng, p.lat]), [["James Bay (bay)", -123.371, 48.422], ["James Bay (neighbourhood)", -123.3782, 48.4182]]);
});

test("chat: pin a place by name", async () => {
  const LOFTS = { tags: { building: "industrial", name: "Kaufman Lofts" }, types: "nwr", count: 1, features: [place("Point", [-80.4985, 43.4515], { building: "industrial", name: "Kaufman Lofts" })] };
  const spec = emptySpec();
  const asked = [];
  const lookup = async (name) => (asked.push(name), /kaufman/i.test(name) ? LOFTS : null);
  const out = await interpret({ catalog, spec, text: "pin kaufman lofts", fetch: noPlaces, lookup });
  assert.deepEqual(spec.pins, [{ lng: -80.4985, lat: 43.4515, label: "Kaufman Lofts", note: "" }]);
  assert.deepEqual(out.changes.notes, ["pinned 1: Kaufman Lofts"]);
  assert.equal(spec.layers.length, 0);
  assert.ok(!JSON.stringify(out.reply).includes("features")); // the log stays small
  const none = await interpret({ catalog, spec, text: "pin zellers", fetch: noPlaces, lookup });
  assert.deepEqual(none.changes.notes, ["couldn't find “zellers” in the area"]);
});

// Victoria, BC, as the map data has it (chat-maps/website#110): a
// neighbourhood's own name among the many that only contain it.
const rel = (type, coords, tags) => ({ ...place(type, coords, tags), properties: { "@type": "relation", ...tags } });
const square = (x, y, d) => [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]];
const route = (name) => rel("LineString", [[-123.37, 48.41], [-123.36, 48.43], [-123.35, 48.45]], { type: "route", route: "bus", name });
const JAMES_BAY = [
  place("Point", [-123.3745, 48.4135], { place: "neighbourhood", name: "James Bay" }),
  rel("Polygon", square(-123.385, 48.405, 0.02), { type: "boundary", boundary: "administrative", admin_level: "10", name: "James Bay" }),
  place("Point", [-123.37, 48.415], { amenity: "library", name: "GVPL: James Bay Branch" }),
  // Also called just "James Bay": its post office, inside it (one place with
  // it, by name and nearness), and the bay itself, offshore.
  place("Point", [-123.3712, 48.4148], { amenity: "post_office", name: "James Bay" }),
  place("Polygon", square(-123.41, 48.37, 0.01), { natural: "bay", name: "James Bay" }),
  place("Polygon", box(-123.372, 48.418), { building: "hotel", name: "James Bay Inn" }),
  place("Polygon", box(-123.368, 48.414), { shop: "supermarket", name: "Thrifty Foods James Bay" }),
  route("2 James Bay"), route("10 James Bay"), route("3 James Bay / Royal Jubilee"),
  rel("LineString", [[-123.37, 48.41], [-123.35, 48.45]], { type: "route_master", name: "Bus 5 James Bay / Willows" }),
];
const DOWNTOWN = [
  rel("Polygon", square(-123.372, 48.42, 0.015), { type: "boundary", boundary: "administrative", admin_level: "10", name: "Downtown" }),
  ...[0, 1, 2].map((i) => place("LineString", [[-123.37 + i * 0.002, 48.425], [-123.369 + i * 0.002, 48.426]], { highway: "footway", name: "Walk Downtown Victoria" })),
  place("Point", [-123.365, 48.428], { amenity: "community_centre", name: "Downtown Community Centre" }),
  route("1 Downtown"), route("21 Interurban/Downtown"),
];
const VIC_WEST = [
  place("Point", [-123.383, 48.432], { place: "neighbourhood", name: "Victoria West", loc_name: "Vic West" }),
  rel("Polygon", square(-123.395, 48.425, 0.02), { type: "boundary", boundary: "administrative", admin_level: "10", name: "Victoria West" }),
  place("Polygon", box(-123.389, 48.428), { amenity: "veterinary", name: "Vic West Pet Hospital" }),
];

test("pinning a name: the place called just that, not the many it's part of the name of (#110)", () => {
  // The neighbourhood, pinned on itself, not on its post office.
  assert.deepEqual(pinsForName(JAMES_BAY, "james bay").pin, { label: "James Bay", lng: -123.3745, lat: 48.4135, offer: "James Bay" });
  assert.deepEqual(pinsForName(JAMES_BAY, "james bay").choices, []);
  assert.equal(pinsForName(DOWNTOWN, "Downtown").pin.label, "Downtown");
  // By another of its names: Victoria West is "Vic West" locally.
  assert.equal(pinsForName(VIC_WEST, "vic west").pin.label, "Victoria West");
  // Nothing called just that: the choices, as before, but no bus routes.
  const shops = JAMES_BAY.filter((f) => f.properties.name !== "James Bay");
  const { pin, choices } = pinsForName(shops, "james bay");
  assert.equal(pin, null);
  assert.deepEqual(choices.map((c) => c.label), ["GVPL: James Bay Branch", "Thrifty Foods James Bay", "James Bay Inn"]); // the likeliest first
  // Called just that, but several places, none a neighbourhood or town: those first, then the rest.
  const two = [...shops, place("Point", [-123.2, 48.6], { amenity: "cafe", name: "James Bay" }), place("Point", [-123.1, 48.7], { amenity: "pub", name: "James Bay" })];
  assert.deepEqual(pinsForName(two, "james bay").choices.map((c) => c.offer), ["James Bay (cafe)", "James Bay (pub)", "GVPL: James Bay Branch", "Thrifty Foods James Bay", "James Bay Inn"]);
  // Two neighbourhoods of that name (other cities in the area): a choice, told apart, the
  // likeliest first (the post office one place with the neighbourhood it's in).
  const twice = [...JAMES_BAY, place("Point", [-123.1, 48.7], { place: "neighbourhood", name: "James Bay" })];
  assert.deepEqual(pinsForName(twice, "james bay").choices.map((c) => c.offer), ["James Bay (neighbourhood)", "James Bay (bay)", "James Bay (neighbourhood)", "GVPL: James Bay Branch", "Thrifty Foods James Bay", "James Bay Inn"]);
  // A brand is a name: every Walmart, as before.
  const walmarts = [
    place("Point", [-80.45, 43.42], { name: "Walmart Supercentre", brand: "Walmart" }),
    place("Point", [-80.55, 43.48], { name: "Walmart Supercentre", brand: "Walmart" }),
  ];
  assert.equal(pinsForName(walmarts, "walmart").choices.length, 2);
});

test("pinning a name over a country: the famous place before minor ones called just that", () => {
  // Over France, "louvre": a taxi stand, a bar, a bookshop and lone houses are called just
  // "Louvre"; none before the Musée du Louvre, whether suggested or asked for.
  const louvre = [
    place("Polygon", square(2.333, 48.859, 0.004), { tourism: "museum", name: "Musée du Louvre", wikidata: "Q19675" }),
    place("Point", [2.337, 48.86], { amenity: "taxi", name: "Louvre" }),
    place("Point", [2.34, 48.861], { shop: "books", name: "Louvre" }),
    place("Point", [5.4, 43.3], { amenity: "bar", name: "Louvre" }),
    place("Point", [1.9, 47.1], { place: "isolated_dwelling", name: "Louvre" }),
    place("Point", [3.1, 45.9], { place: "locality", name: "Louvre" }),
  ];
  const near = [2.2, 46.2];
  assert.equal(nameSuggestions(louvre, "louvre", 8, { near })[0].label, "Musée du Louvre");
  const { pin, choices } = pinsForName(louvre, "louvre");
  assert.equal(pin, null);
  assert.equal(choices[0].label, "Musée du Louvre");
  // Only one called just that, a lone house: still a choice, the museum first.
  const one = louvre.filter((f, i) => i === 0 || f.properties.place === "isolated_dwelling");
  assert.equal(pinsForName(one, "louvre").pin, null);
  assert.equal(pinsForName(one, "louvre").choices[0].label, "Musée du Louvre");
});

test("chat: a name index, where there is one, finds the name to pin and gets the street of an address (#334)", async () => {
  const spec = emptySpec();
  const asked = [];
  const lookup = async () => { throw new Error("not the tiles: the index"); };
  const lookupPin = async (name) => (asked.push(name), /james bay/i.test(name) ? { features: JAMES_BAY } : null);
  await interpret({ catalog, spec, text: "pin james bay", fetch: noPlaces, lookup, lookupPin });
  assert.deepEqual(spec.pins, [{ lng: -123.3745, lat: 48.4135, label: "James Bay", note: "" }]);
  assert.deepEqual(asked, ["james bay"]);
  const streets = [];
  await interpret({ catalog, spec: emptySpec(), text: "pin 35 dekay", fetch: noPlaces, findAddress: async (n, bbox, street) => (streets.push([n, street]), []) });
  assert.deepEqual(streets, [["35", "dekay"]]);
});

test("finding a name reads every name a place goes by (#110)", () => {
  const named = makeFilter(["name", "vic west"]);
  assert.ok(named({ place: "neighbourhood", name: "Victoria West", loc_name: "Vic West" }));
  assert.ok(named({ name: "Victoria West", alt_name: "Westside;Vic West" }));
  assert.ok(named({ name: "Vic West Pet Hospital" }));
  assert.ok(!named({ name: "Victoria West" }));
});

test("chat: pin a neighbourhood by name, among bus routes and shops called after it (#110)", async () => {
  const spec = emptySpec();
  const lookup = async (name) => (/james bay/i.test(name) ? { tags: {}, types: "nwr", count: JAMES_BAY.length, features: JAMES_BAY } : null);
  const out = await interpret({ catalog, spec, text: "pin james bay", fetch: noPlaces, lookup });
  assert.deepEqual(spec.pins, [{ lng: -123.3745, lat: 48.4135, label: "James Bay", note: "" }]);
  assert.deepEqual(out.pinChoices, []);
});

test("pin suggestions by name: as typed, at the start of the name or a word in it, likeliest first", () => {
  const pt = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props });
  const area = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[lng, lat], [lng + 0.01, lat], [lng + 0.01, lat + 0.01], [lng, lat]]] }, properties: props });
  const fs = [
    area(-80.48, 43.39, { leisure: "nature_reserve", name: "Huron Natural Area" }),
    pt(-80.475, 43.395, { amenity: "parking", name: "Huron Natural Area" }), // the same place
    pt(-80.40, 43.45, { amenity: "school", name: "Lake Huron Public School" }),
    pt(-80.49, 43.44, { historic: "museum", name: "Joseph Schneider Haus" }),
    pt(-80.49, 43.45, { amenity: "cafe", name: "Café Huronia" }),
  ];
  // The likeliest place first: a nature reserve, a school, then a café.
  assert.deepEqual(nameSuggestions(fs, "huro").map((c) => c.label), ["Huron Natural Area", "Lake Huron Public School", "Café Huronia"]);
  assert.deepEqual(nameSuggestions(fs, "schn").map((c) => c.label), ["Joseph Schneider Haus"]);
  assert.deepEqual(nameSuggestions(fs, "cafe hu").map((c) => c.label), ["Café Huronia"]); // accents and case don't matter
  assert.deepEqual(nameSuggestions(fs, "h"), []); // too short to say (two letters are enough: js/main.js asks so with the name index)
  assert.deepEqual(nameSuggestions(fs, "aron"), []); // only at the start of a word
  // "the" may be left out ("pin the huron natural area"), but typed, names that start with it come first (#347).
  const great = [
    pt(-79.45, 43.75, { amenity: "university", name: "Great Canadian College" }),
    pt(-79.35, 43.68, { shop: "clothes", name: "The Great Canadian Sox Shop" }),
  ];
  assert.deepEqual(nameSuggestions(great, "great ca").map((c) => c.label), ["Great Canadian College", "The Great Canadian Sox Shop"]);
  assert.deepEqual(nameSuggestions(great, "the great ca").map((c) => c.label), ["The Great Canadian Sox Shop", "Great Canadian College"]);
  assert.deepEqual(nameSuggestions(fs, "the huron").map((c) => c.label), ["Huron Natural Area", "Lake Huron Public School", "Café Huronia"]);
  // With the map's middle given, nearer places likelier: the nearest of a chain first (#351).
  const tims = [-79.30, -79.38, -79.50].map((lng, i) => pt(lng, 43.65, { amenity: "cafe", name: "Tim Hortons", "addr:housenumber": String(i + 1), "addr:street": "Main Street" }));
  assert.deepEqual(nameSuggestions(tims, "tim", 8, { near: [-79.39, 43.65] }).map((c) => c.lng), [-79.38, -79.30, -79.50]);
  // A known place a way off still before a shop next door.
  const far = [pt(-79.39, 43.65, { shop: "gift", name: "Casa Gifts" }), pt(-79.41, 43.78, { historic: "castle", name: "Casa Loma", wikidata: "Q1047045" })];
  assert.deepEqual(nameSuggestions(far, "casa", 8, { near: [-79.39, 43.65] }).map((c) => c.label), ["Casa Loma", "Casa Gifts"]);
  assert.equal(pinTextIn("pin the great ca"), "the great ca");
  assert.equal(pinTextIn("pin 25 York (PATH)"), "25 York (PATH)");
  // Named just as typed, before better-known places called after it (issue #134).
  const jb = [
    pt(-123.3782, 48.4182, { place: "neighbourhood", name: "James Bay" }),
    area(-123.38, 48.41, { shop: "supermarket", name: "Thrifty Foods James Bay", "brand:wikidata": "Q7798118" }),
    area(-123.36, 48.43, { natural: "bay", name: "James Bay", wikidata: "Q22469319" }),
  ];
  assert.deepEqual(nameSuggestions(jb, "james bay").map((c) => c.offer), ["James Bay (bay)", "James Bay (neighbourhood)", "Thrifty Foods James Bay"]);
});

test("pin suggestions by another of a place's names, saying it (#331)", () => {
  const pt = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props });
  const fs = [
    pt(-80.5433, 43.4717, { tourism: "artwork", amenity: "fountain", name: "Break", alt_name: "Egg Fountain" }),
    pt(-80.54, 43.47, { amenity: "fountain", name: "Eggleston Fountain" }),
    pt(-80.53, 43.46, { amenity: "pub", name: "The Grad Club", official_name: "Graduate House;The Grad House" }),
  ];
  const got = nameSuggestions(fs, "egg fou");
  assert.deepEqual(got.map((c) => [c.label, c.also]), [["Break", "Egg Fountain"]]);
  assert.deepEqual(suggestionLines(got).map((l) => l.name), ["Break (Egg Fountain)"]);
  assert.deepEqual(nameSuggestions(fs, "egg").map((c) => [c.label, c.also]), [["Break", "Egg Fountain"], ["Eggleston Fountain", undefined]]);
  assert.deepEqual(nameSuggestions(fs, "gradu").map((c) => [c.label, c.also]), [["The Grad Club", "Graduate House"]]); // one of a ;-list
  assert.deepEqual(nameSuggestions(fs, "grad ho").map((c) => [c.label, c.also]), [["The Grad Club", "The Grad House"]]); // the best match of them
  assert.deepEqual(nameSuggestions(fs, "brea").map((c) => [c.label, c.also]), [["Break", undefined]]); // by its name: as before
});

test("pin suggestions rank places people mean: known to Wikidata, the kind of place, its size", () => {
  const pt = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props });
  const area = (lng, lat, d, props) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat]]] }, properties: props });
  const fs = [
    pt(-80.52, 43.47, { amenity: "pub", name: "University Club" }),
    pt(-80.52, 43.48, { shop: "convenience", name: "University Convenience" }),
    area(-80.55, 43.46, 0.015, { amenity: "university", name: "University of Waterloo", wikidata: "Q1049470" }),
    pt(-80.545, 43.465, { tourism: "information", name: "University of Waterloo" }), // a sign on campus: the same place
    area(-80.53, 43.47, 0.005, { amenity: "university", name: "Wilfrid Laurier University", wikidata: "Q2166701" }),
  ];
  const got = nameSuggestions(fs, "univers");
  assert.deepEqual(got.map((c) => c.label), ["University of Waterloo", "Wilfrid Laurier University", "University Club", "University Convenience"]);
  assert.ok(!("score" in got[0]));
});

test("suggestionLines: the address under the name, else the streets it's near; and the kind namedPins added (issue #129)", () => {
  const items = [
    { label: "Shoppers Drug Mart", offer: "Shoppers Drug Mart, 250 King Street West", lng: -80.49, lat: 43.45 },
    { label: "Shoppers Drug Mart", offer: "Shoppers Drug Mart (pharmacy)", lng: -80.5, lat: 43.45 },
    { label: "Shoppers Drug Mart", offer: "Shoppers Drug Mart (pharmacy)", lng: -80.5, lat: 43.46 },
    { label: "Walmart", offer: "Walmart, 335 Farmers Market Road (supermarket)", lng: -80.55, lat: 43.5 },
    { label: "Huron Natural Area", offer: "Huron Natural Area", lng: -80.47, lat: 43.39 },
    { label: "35 Dekay Street", lng: -80.49, lat: 43.45 },
  ];
  const streets = new Map([["-80.5,43.45", "near King Street West & Weber Street"]]);
  assert.deepEqual(suggestionLines(items, streets), [
    { name: "Shoppers Drug Mart", detail: "250 King Street West", street: false },
    { name: "Shoppers Drug Mart", detail: "near King Street West & Weber Street · pharmacy", street: true },
    { name: "Shoppers Drug Mart", detail: "pharmacy", street: true },
    { name: "Walmart", detail: "335 Farmers Market Road · supermarket", street: false },
    { name: "Huron Natural Area", detail: "", street: true },
    { name: "35 Dekay Street", detail: "", street: false },
  ]);
});

test("withAreaPlaces: neighbourhoods from the place index, one named as typed first (issue #131)", () => {
  const pins = [
    { label: "YMCA-YWCA Downtown", lng: -123.3601, lat: 48.4251, offer: "YMCA-YWCA Downtown, 851 Broughton Street" },
    { label: "Downtown Dental Victoria", lng: -123.36, lat: 48.43, offer: "Downtown Dental Victoria, 1312 Blanshard Street" },
  ];
  const places = [
    { osm: "r3431131", name: "Downtown", kind: "district", context: "Victoria, British Columbia, Canada", bbox: [-123.372, 48.42, -123.354, 48.433] },
    { osm: "n1", name: "Downtown Victoria", kind: "locality", context: "", bbox: [-123.37, 48.42, -123.36, 48.43] }, // not a neighbourhood's kind
    { osm: "r2", name: "Downtown East", kind: "neighbourhood", context: "", bbox: [-123.35, 48.42, -123.34, 48.43] },
  ];
  const out = withAreaPlaces(pins, places, "downtown");
  assert.deepEqual(out.map((x) => x.offer), ["Downtown (district)", "Downtown East (neighbourhood)", "YMCA-YWCA Downtown, 851 Broughton Street", "Downtown Dental Victoria, 1312 Blanshard Street"]);
  // Partly typed, they still come first ("pin downt").
  assert.deepEqual(withAreaPlaces(pins, places, "downt").map((x) => x.offer), ["Downtown (district)", "Downtown East (neighbourhood)", "YMCA-YWCA Downtown, 851 Broughton Street", "Downtown Dental Victoria, 1312 Blanshard Street"]);
  assert.deepEqual(out[0], { label: "Downtown", lng: -123.363, lat: 48.4265, offer: "Downtown (district)", area: true });
  assert.deepEqual(suggestionLines(out.slice(0, 1)), [{ name: "Downtown", detail: "district", street: false }]);
  // A neighbourhood the features already have (a place point of that name) isn't repeated.
  const point = { label: "Downtown", lng: -123.365, lat: 48.427, offer: "Downtown (neighbourhood)" };
  assert.deepEqual(withAreaPlaces([point], places, "downtown").map((x) => x.offer), ["Downtown East (neighbourhood)", "Downtown (neighbourhood)"]);
  // One that only shares the name, inside the box (Downtown, a cafe), doesn't hide it.
  const cafe = { label: "Downtown", lng: -123.365, lat: 48.427, offer: "Downtown (cafe)" };
  assert.deepEqual(withAreaPlaces([cafe], places, "downtown").map((x) => x.offer), ["Downtown (district)", "Downtown East (neighbourhood)", "Downtown (cafe)"]);
  // At most `limit`, the features making room.
  assert.equal(withAreaPlaces(Array.from({ length: 8 }, (_, i) => ({ ...pins[0], label: `Downtown ${i}` })), places, "downtown").length, 8);
});

test("pins: two streets said to meet, by and, &, at or / (#350)", () => {
  assert.deepEqual(crossingIn("king and university"), { a: "king", b: "university" });
  assert.deepEqual(crossingIn("King St N & University Ave"), { a: "King St N", b: "University Ave" });
  assert.deepEqual(crossingIn("erb at westmount"), { a: "erb", b: "westmount" });
  assert.deepEqual(crossingIn("king/university"), { a: "king", b: "university" });
  assert.deepEqual(crossingIn("weber & victoria"), { a: "weber", b: "victoria" });
  assert.equal(crossingIn("casa loma"), null);
  assert.deepEqual(crossingIn("king and"), { a: "king", b: "" }); // (the second not typed yet)
  assert.deepEqual(crossingIn("king &"), { a: "king", b: "" });
  // A crossing's pin, as an index's crossings give it: called as said; the nearest suggested first.
  const at = (name, x, y) => ({ type: "Feature", properties: { name }, geometry: { type: "Point", coordinates: [x, y] } });
  const kq = [at("King Street & Queen Street", -80.49, 43.45), at("King Street & Queen Street", -79.38, 43.65)];
  assert.deepEqual(crossingPins(kq, [-79.4, 43.6]).map((c) => c.lng), [-79.38, -80.49]);
});

test("chat: pin where two streets meet, if they do; else the name, as said (#350)", async () => {
  const asked = [];
  const KU = { features: [{ type: "Feature", properties: { name: "King Street North & University Avenue East" }, geometry: { type: "Point", coordinates: [-80.52253, 43.47617] } }] };
  const lookupPin = async (name) => (asked.push(name), /king and university/i.test(name) ? KU : null);
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "pin king and university", fetch: noPlaces, lookup: async () => null, lookupPin });
  assert.deepEqual(spec.pins, [{ lng: -80.52253, lat: 43.47617, label: "King Street North & University Avenue East", note: "" }]);
  assert.deepEqual(asked, ["king and university"]);
});

test("pin suggestions by an airport's code (#1325): only as all that's typed, and after names", () => {
  const pt = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props });
  // (As the name index gives them: the code that found it as its alt_name, nameFeature.)
  const pearson = pt(-79.63, 43.68, { aeroway: "aerodrome", name: "Toronto Pearson International Airport", alt_name: "YYZ" });
  const pearsonIcao = pt(-79.63, 43.68, { aeroway: "aerodrome", name: "Toronto Pearson International Airport", alt_name: "CYYZ" });
  const yes = pt(-79.40, 43.65, { aeroway: "aerodrome", name: "Somewhere Field", alt_name: "YES" });
  const shop = pt(-79.39, 43.65, { shop: "clothes", name: "Yes Boutique" });
  assert.deepEqual(nameSuggestions([pearson], "yyz").map((c) => c.label), ["Toronto Pearson International Airport"]);
  assert.deepEqual(nameSuggestions([pearsonIcao], "cyyz").map((c) => c.label), ["Toronto Pearson International Airport"]);
  assert.deepEqual(nameSuggestions([pearson], "yy"), []); // not a code's start
  // A name found first, however well known the airport.
  assert.deepEqual(nameSuggestions([yes, shop], "yes").map((c) => c.label), ["Yes Boutique", "Somewhere Field"]);
  // A short alt_name that isn't one (lower case), as before: found by its start.
  assert.deepEqual(nameSuggestions([pt(-79.6, 43.6, { aeroway: "aerodrome", name: "Big Field", alt_name: "Bfld" })], "bf").map((c) => c.label), ["Big Field"]);
});
