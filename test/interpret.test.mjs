// Tests for js/map/core/interpret.js: a message through to the changed map. Run: npm test
import { localPlacesFetch } from "../tools/local-places.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { layerFilter } from "../js/map/core/data.js";
import { describeLayer, applyActions } from "../js/map/core/spec.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const noPlaces = async () => new Response("", { status: 404 });

// Names in the area, as js/map/core/data.js findNamed would find them.
const NAMED = { walmart: { tags: { shop: "supermarket", brand: "Walmart" }, types: "nwr", count: 3 }, "victoria park": { tags: { leisure: "park", name: "Victoria Park" }, types: "nwr", count: 1 } };
const chat = async (text) => {
  const asked = [];
  const lookup = async (name) => (asked.push(name), NAMED[name.toLowerCase()] || null);
  const spec = emptySpec();
  const out = await interpret({ catalog, spec, text, fetch: noPlaces, lookup });
  return { ...out, spec, asked };
};

test("a name ending in a thing is looked for; if nothing has it, the thing is suggested", async () => {
  const found = await chat("show victoria park");
  assert.deepEqual(found.spec.layers.map((l) => l.label), ["Victoria Park"]);
  const missing = await chat("show lakeside park");
  assert.equal(missing.by, "nobody");
  assert.deepEqual(missing.asked, ["lakeside park"]);
  assert.ok(missing.suggestions.some((c) => c.name === "Parks"));
});

test("a name in the plural finds the places named in the singular", async () => {
  const { spec, asked } = await chat("show walmarts");
  assert.deepEqual(spec.layers.map((l) => l.label), ["Walmart"]);
  assert.deepEqual(asked, ["walmarts", "walmart"]);
});

test("a name found as typed isn't looked up again", async () => {
  const { spec, asked } = await chat("show walmart");
  assert.deepEqual(spec.layers.map((l) => l.label), ["Walmart"]);
  assert.deepEqual(asked, ["walmart"]);
});

test("a name that isn't anywhere still isn't understood", async () => {
  const { by, asked } = await chat("show zellers");
  assert.equal(by, "nobody");
  assert.deepEqual(asked, ["zellers", "zeller"]);
});

// The place index, read without the site.
const places = localPlacesFetch();

test("known things before a place aren't read as a name in the singular (grocery stores ≠ “… Grocery Store”)", async () => {
  const asked = [];
  const lookup = async (name) => (asked.push(name), name === "grocery store" ? { tags: { shop: "greengrocer", name: "Legacy Greens Grocery Store" }, types: "nwr", count: 1 } : null);
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "grocery stores in Kitchener, ON", fetch: places, lookup });
  assert.deepEqual(asked, ["grocery stores"]); // tried as a name once, as typed
  assert.deepEqual(spec.layers.map((l) => l.tags), [{ shop: ["supermarket", "greengrocer", "health_food"] }]);
  assert.equal(spec.places[0].name, "Kitchener");
});

test("things already on the map, in another place, move the map there (parks in Victoria, then parks in Saanich)", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "parks in Victoria, BC", fetch: places });
  const out = await interpret({ catalog, spec, text: "parks in Saanich, BC", fetch: places });
  assert.equal(out.by, "parser");
  assert.deepEqual(spec.places.map((p) => p.name), ["Saanich"]);
  assert.deepEqual(spec.layers.map((l) => l.label), ["parks"]);
});

test("trails: named ones for walkers (Iron Horse, Walter Bean), not sidewalks, crossings or bike lanes", async () => {
  const { spec } = await chat("trails");
  const [l] = spec.layers;
  assert.equal(l.conceptName, "Trails");
  assert.deepEqual(l.tags, { highway: ["path", "footway", "cycleway", "bridleway", "track", "steps"] });
  const keep = layerFilter(l);
  const way = (tags) => keep(tags, "way", 1);
  assert.ok(way({ highway: "cycleway", name: "Iron Horse Trail", foot: "designated" }));
  assert.ok(way({ highway: "path", name: "Walter Bean Grand River Trail" }));
  assert.ok(way({ highway: "footway", name: "Waterloo Spur Line Trail" }));
  assert.ok(way({ highway: "steps", name: "Camas Trail" })); // a flight of steps on a trail
  assert.ok(!way({ highway: "steps" })); // unnamed: a building's stairs
  assert.ok(!way({ highway: "path" })); // unnamed: a path through a park, a shortcut
  assert.ok(!way({ highway: "footway" })); // a walkway to a door, across a plaza
  assert.ok(!way({ highway: "cycleway", name: "Iron Horse Trail" })); // not said to be for walkers
  assert.ok(!way({ highway: "cycleway", name: "King Street North", foot: "no" })); // a bike lane
  assert.ok(!way({ highway: "footway", footway: "sidewalk", name: "King Street" }));
  assert.ok(!way({ highway: "footway", footway: "crossing", name: "Iron Horse Trail" }));
  assert.ok(!way({ highway: "residential", name: "Laurel Trail" }));
  // Mountain-bike trails: for bikes, with a mountain-bike grade (a hiking trail may have a grade too).
  assert.ok(!way({ highway: "path", name: "Stinky Girl", bicycle: "designated", foot: "yes", "mtb:scale:imba": "3" }));
  assert.ok(!way({ highway: "path", name: "Rock Garden", bicycle: "designated", "mtb:scale": "2" }));
  assert.ok(way({ highway: "path", name: "Grand Valley Trail", "mtb:scale": "1" }));
  assert.match(describeLayer(l), /\(highway=path\|footway\|cycleway\|… not unnamed\|sidewalk\|crossing\|…\)$/);
});

test("mountain bike trails: paths with a mountain-bike grade, named or not", async () => {
  for (const text of ["add mountain bike trails", "mtb trails", "mountain biking trails"]) {
    const { spec, by } = await chat(text);
    assert.equal(by, "parser", text);
    const [l] = spec.layers;
    assert.equal(l.conceptName, "Mountain bike trails", text);
    const way = (tags) => layerFilter(l)(tags, "way", 1);
    assert.ok(way({ highway: "path", name: "Stinky Girl", bicycle: "designated", "mtb:scale:imba": "3" }));
    assert.ok(way({ highway: "path", bicycle: "designated", mtb: "yes" }));
    assert.ok(way({ highway: "path", "mtb:scale": "2" }));
    assert.ok(!way({ highway: "path", name: "Walter Bean Grand River Trail" }));
    assert.ok(!way({ highway: "path", mtb: "no" }));
    assert.ok(!way({ highway: "path", "mtb:scale:imba": "3", bicycle: "no" }));
    assert.ok(!way({ highway: "residential", "mtb:scale": "0" }));
  }
});

test("swimming pools: the public ones (named pools, sports centres with swimming), not backyard pools; “all swimming pools” for every one", async () => {
  for (const text of ["swimming pools", "pools", "public pools"]) {
    const { spec } = await chat(text);
    assert.equal(spec.layers[0].conceptName, "Public swimming pools", text);
  }
  const { spec } = await chat("swimming pools");
  const way = (tags) => layerFilter(spec.layers[0])(tags, "way", 1);
  assert.ok(way({ leisure: "swimming_pool", name: "Kiwanis Pool", operator: "City of Kitchener", access: "yes" }));
  assert.ok(way({ leisure: "sports_centre", name: "Waterloo Memorial Recreation Complex", sport: "swimming;running;ice_skating" }));
  assert.ok(!way({ leisure: "swimming_pool" })); // a backyard pool
  assert.ok(!way({ leisure: "swimming_pool", name: "Condo Pool", access: "private" }));
  assert.ok(!way({ leisure: "sports_centre", name: "The Aud", sport: "ice_hockey" }));
  assert.match(describeLayer(spec.layers[0]), /^"swimming pools" → Public swimming pools \(leisure=swimming_pool\|sports_centre\|sports_hall not /);
  // "all swimming pools": every pool, in place of the public ones.
  await interpret({ catalog, spec, text: "all swimming pools", fetch: noPlaces, lookup: async () => null });
  assert.equal(spec.layers.length, 1);
  assert.deepEqual([spec.layers[0].conceptName, spec.layers[0].tags, spec.layers[0].not], ["Swimming Pool", { leisure: "swimming_pool" }, undefined]);
  assert.ok(layerFilter(spec.layers[0])({ leisure: "swimming_pool" }, "way", 1));
  // "pools" still finds that layer, though "pools" alone means the public ones
  // (as reloaded from a saved map, which keeps no other candidates).
  spec.layers[0].candidates = ["leisure/swimming_pool"];
  const out = await interpret({ catalog, spec, text: "remove pools", fetch: noPlaces, lookup: async () => null });
  assert.equal(out.by, "parser");
  assert.equal(spec.layers.length, 0);
  // A suggestion picked (js/main.js) names its concept: "Swimming Pool" is every pool.
  applyActions(catalog, spec, { area: [], actions: [{ op: "add", what: "swimming pool", osm: "leisure=swimming_pool", concept: "leisure/swimming_pool" }] }, "");
  assert.equal(spec.layers[0].conceptName, "Swimming Pool");
});

test("bus stops: only the routes' stops unless “all bus stops”", async () => {
  assert.equal((await chat("bus stops")).spec.layers[0].style.onRoutes, true);
  assert.equal((await chat("all bus stops")).spec.layers[0].style.onRoutes, false);
  const { spec } = await chat("bus stops");
  await interpret({ catalog, spec, text: "show all the bus stops", fetch: noPlaces, lookup: async () => null });
  assert.deepEqual(spec.layers.map((l) => l.style.onRoutes), [false]);
  assert.equal((await chat("parks")).spec.layers[0].style.onRoutes, undefined);
});

test("paths: every path, named or not, but not sidewalks or crossings", async () => {
  for (const text of ["paths", "footpaths"]) {
    const { spec } = await chat(text);
    const [l] = spec.layers;
    assert.equal(l.conceptName, "Paths and footpaths", text);
    const way = (tags) => layerFilter(l)(tags, "way", 1);
    assert.ok(way({ highway: "path" }) && way({ highway: "footway" }) && way({ highway: "cycleway" }));
    assert.ok(!way({ highway: "footway", footway: "sidewalk" }) && !way({ highway: "footway", footway: "crossing" }));
  }
});

test("colours as hex codes: “make them #ffff00”, “parks #0f0”", async () => {
  const spec = emptySpec();
  const lookup = async (name) => NAMED[name.toLowerCase()] || null;
  await interpret({ catalog, spec, text: "show walmart", fetch: noPlaces, lookup });
  const out = await interpret({ catalog, spec, text: "make them #ffff00", fetch: noPlaces, lookup });
  assert.equal(out.by, "parser");
  assert.equal(spec.layers[0].style.color, "#ffff00");
  await interpret({ catalog, spec, text: "parks #0f0", fetch: noPlaces, lookup });
  assert.equal(spec.layers.find((l) => l.label === "parks").style.color, "#00ff00");
});

test("“move the map to chatel”: the area moves there, however far or little-known; “zoom to” isn't a zoo", async () => {
  const kw = { osm: "r2062153", name: "Kitchener", context: "Ontario, Canada", bbox: [-80.573, 43.354, -80.378, 43.507] };
  for (const text of ["move the map to chatel", "go to Chatel", "goto chatel", "map of chatel"]) {
    const spec = { ...emptySpec(), places: [kw] };
    const out = await interpret({ catalog, spec, text, near: [-80.5, 43.45], fetch: places });
    assert.equal(out.by, "parser", text);
    assert.deepEqual(spec.places.map((p) => `${p.name}, ${p.context}`), ["Châtel, Auvergne-Rhône-Alpes, France"], text);
    assert.match(out.changes.notes.join(), /area → Châtel, Auvergne-Rhône-Alpes, France/);
    assert.doesNotMatch(out.changes.notes.join(), /nothing called/, text);
  }
  const spec = { ...emptySpec(), places: [kw] };
  // (Not Waterloo here: an earlier test, with no place data, left the "wa" names cached empty.)
  await interpret({ catalog, spec, text: "zoom to guelph and brantford", near: [-80.5, 43.45], fetch: places });
  assert.deepEqual(spec.places.map((p) => p.name), ["Guelph", "Brantford"]);
  assert.deepEqual(spec.layers, []);
  // Nowhere found: says so, and the area stays.
  const s3 = { ...emptySpec(), places: [kw] };
  const lost = await interpret({ catalog, spec: s3, text: "move the map to xyzzyqx", near: [-80.5, 43.45], fetch: places });
  assert.deepEqual(lost.changes.missingPlaces, ["xyzzyqx"]);
  assert.deepEqual(s3.places, [kw]);
  // "a map of" things stays things.
  const s2 = emptySpec();
  await interpret({ catalog, spec: s2, text: "a map of cafes and bakeries", fetch: places });
  assert.ok(s2.layers.length >= 2);
});

test("“zoom to guelph” moves the map; it doesn't add a zoo", async () => {
  const kw = { osm: "r2062153", name: "Kitchener", context: "Ontario, Canada", bbox: [-80.573, 43.354, -80.378, 43.507] };
  const spec = { ...emptySpec(), places: [kw] };
  const out = await interpret({ catalog, spec, text: "zoom to guelph", near: [-80.5, 43.45], fetch: places });
  assert.deepEqual(spec.layers, []);
  assert.ok(!out.changes.notes.some((n) => /zoo/i.test(n)), out.changes.notes.join(" | "));
  assert.deepEqual(spec.places.map((p) => p.name), ["Guelph"]);
});

test("a filter on a layer's fields: just that, with the layer filtered again; several fields a choice", async () => {
  const spec = emptySpec();
  spec.places = ["Victoria"];
  spec.layers.push({ id: "L1", label: "Victoria houses", source: { plugin: "sheet", id: "x" }, tags: {}, style: {} });
  const FIELDS = [{ key: "sheet.c4", label: "Date sold" }, { key: "sheet.c16", label: "Beds", type: "number" },
    { key: "sheet.c6", label: "Price", type: "number" }, { key: "sheet.c7", label: "Starting price", type: "number" }];
  const fields = (l) => (l.id === "L1" ? FIELDS : []);
  const out = await interpret({ catalog, spec, text: "only houses without a date sold and 3+ beds", fetch: noPlaces, fields });
  assert.deepEqual(spec.layers[0].where, [{ field: "sheet.c4", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }]);
  assert.deepEqual([...out.changes.refilter], ["L1"]);
  assert.deepEqual(out.changes.notes, ["L1: only Date sold: blank, Beds ≥ 3"]);
  assert.deepEqual(spec.places, ["Victoria"], "the area is as it was");
  const unsure = await interpret({ catalog, spec, text: "price under 1.1M", fetch: noPlaces, fields });
  assert.deepEqual(unsure.filterChoices.map((c) => c.label), ["Price", "Starting price"]);
  assert.equal(spec.layers[0].where.length, 2, "nothing changes until one is picked");
  const off = await interpret({ catalog, spec, text: "show all again", fetch: noPlaces, fields });
  assert.equal(spec.layers[0].where, undefined);
  assert.deepEqual(off.changes.notes, ["L1: every filter off"]);
});

test("colour by a sheet's column, by its header ('color houses by beds'); 'price', several columns: a choice", async () => {
  const spec = emptySpec();
  spec.layers.push({ id: "L1", label: "Victoria houses", source: { plugin: "sheet", id: "x" }, tags: {}, style: { colorBy: "" } });
  const FIELDS = [{ key: "sheet.c16", label: "Beds", type: "number", colorBy: "Beds" }, { key: "sheet.c6", label: "Price", type: "number", colorBy: "Price" },
    { key: "sheet.c7", label: "Starting price", type: "number", colorBy: "Starting price" }, { key: "sheet.c25", label: "Notes" }];
  const fields = (l) => (l.id === "L1" ? FIELDS : []);
  const out = await interpret({ catalog, spec, text: "color houses by beds", fetch: noPlaces, fields });
  assert.equal(out.by, "parser");
  assert.equal(spec.layers[0].style.colorBy, "sheet.c16");
  assert.match(out.changes.notes[0], /^L1: coloured by Beds/);
  assert.equal(spec.layers[0].label, "Victoria houses", "still named for its sheet");
  const two = await interpret({ catalog, spec, text: "shade houses by price", fetch: noPlaces, fields });
  assert.deepEqual(two.filterChoices.map((c) => c.label), ["Price", "Starting price"]);
  assert.equal(spec.layers[0].style.colorBy, "sheet.c16", "nothing changes until one is picked");
});

test("bike routes are cycling route relations, not 'bike' and 'routes'", async () => {
  for (const text of ["bike routes", "cycling routes", "grocery stores and bike routes"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text, fetch: noPlaces, lookup: async () => null });
    const bikes = spec.layers.filter((l) => /route/.test(l.label));
    assert.equal(bikes.length, 1, text);
    assert.deepEqual(bikes[0].tags, { type: "route", route: "bicycle" }, text);
  }
});

test("'drop <place>' takes a place out of the area, and leaves the layers", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "parks in Victoria, BC", fetch: places });
  await interpret({ catalog, spec, text: "add Saanich, BC", fetch: places });
  assert.deepEqual(spec.places.map((p) => p.name), ["Victoria", "Saanich"]);
  for (const text of ["drop saanich", "remove Saanich from the area"]) {
    const s = structuredClone(spec);
    const out = await interpret({ catalog, spec: s, text, fetch: places });
    assert.equal(out.by, "parser", text);
    assert.deepEqual(s.places.map((p) => p.name), ["Victoria"], text);
    assert.deepEqual(s.layers.map((l) => l.label), ["parks"], text);
  }
});

test("'drop west vancouver' drops West Vancouver, not Vancouver", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "parks in Vancouver, BC", fetch: places });
  await interpret({ catalog, spec, text: "add West Vancouver, BC", fetch: places });
  assert.deepEqual(spec.places.map((p) => p.name), ["Vancouver", "West Vancouver"]);
  await interpret({ catalog, spec, text: "drop west vancouver", fetch: places });
  assert.deepEqual(spec.places.map((p) => p.name), ["Vancouver"]);
  assert.deepEqual(spec.layers.map((l) => l.label), ["parks"]);
});

test("a ski area named after 'at' or 'in' is the area (ski runs at Whistler Blackcomb, #32)", async () => {
  for (const text of ["ski runs at Whistler Blackcomb", "ski lifts and runs in whistler blackcomb"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text, fetch: places });
    assert.deepEqual(spec.places.map((p) => [p.name, p.kind, p.osm]), [["Whistler Blackcomb", "ski_area", "w474288286"]], text);
    assert.ok(spec.layers.some((l) => /runs/.test(l.label)), text);
  }
});

test("things side by side tried as a name are marked as maybe one; unknown words aren't", async () => {
  const seen = [];
  const lookup = async (name, spec, opts) => (seen.push([name, !!opts?.maybe]), null);
  await interpret({ catalog, spec: emptySpec(), text: "bike lanes", fetch: noPlaces, lookup });
  await interpret({ catalog, spec: emptySpec(), text: "show walmarts", fetch: noPlaces, lookup });
  assert.deepEqual(seen, [["bike lanes", true], ["walmarts", false], ["walmart", false]]);
});

test("the lookup is told which maybe-names are a kind of thing too (#1023)", async () => {
  const seen = [];
  const lookup = async (name, spec, opts) => (seen.push([name, !!opts?.kind]), null);
  for (const text of ["bus routes", "burger king"]) await interpret({ catalog, spec: emptySpec(), text, fetch: noPlaces, lookup });
  assert.deepEqual(seen, [["bus routes", true], ["burger king", false]]);
});

test("downtown: the area's downtown, not a name to look for (#88)", async () => {
  const spec = emptySpec();
  const asked = [];
  // (Hotels named "… Downtown": what "downtown" found before.)
  const lookup = async (name) => (asked.push(name), /downtown/i.test(name) ? { tags: { tourism: "hotel", name: "Calgary Marriott Downtown Hotel" }, types: "nwr", count: 1 } : null);
  let out = await interpret({ catalog, spec, text: "downtown calgary", fetch: places, lookup });
  assert.equal(out.by, "parser");
  assert.equal(out.changes.downtown, true);
  assert.deepEqual(spec.places.map((p) => p.name), ["Calgary"]);
  assert.deepEqual(spec.layers, []);
  out = await interpret({ catalog, spec, text: "bike lanes in the city centre", fetch: places, lookup });
  assert.equal(out.changes.downtown, true);
  assert.deepEqual(spec.layers.map((l) => l.label), ["bike lanes"]);
  out = await interpret({ catalog, spec, text: "downtown", fetch: places, lookup });
  assert.equal(out.changes.downtown, true);
  assert.ok(!asked.some((n) => /downtown/i.test(n)));
  out = await interpret({ catalog, spec, text: "parks", fetch: places, lookup });
  assert.equal(out.changes.downtown, false);
  // (Vancouver's neighbourhood called "Downtown" is the word here.)
  const spec2 = emptySpec();
  out = await interpret({ catalog, spec: spec2, text: "bike lanes in downtown chicago", fetch: places, lookup });
  assert.equal(out.changes.downtown, true);
  assert.deepEqual(spec2.places.map((p) => p.name), ["Chicago"]);
});

test("uptown waterloo: Waterloo's downtown, not Chicago's Uptown and Waterloo (#262)", async () => {
  const spec = emptySpec();
  let out = await interpret({ catalog, spec, text: "cafes in uptown waterloo", fetch: places, near: [-80.52, 43.46] });
  assert.equal(out.changes.downtown, true);
  assert.deepEqual(spec.places.map((p) => p.name), ["Waterloo"]);
  // An Uptown in the city said: that one.
  const spec2 = emptySpec();
  out = await interpret({ catalog, spec: spec2, text: "cafes in uptown charlotte", fetch: places });
  assert.equal(out.changes.downtown, false);
  assert.deepEqual(spec2.places.map((p) => [p.name, p.context]), [["Uptown", "Charlotte, North Carolina, United States"]]);
});

test("'cafes open now' after 'parks' adds cafes open now, not a filter on the parks (#102)", async () => {
  const { fieldsFor } = await import("../js/map/plugins/index.js");
  const fields = (l) => fieldsFor(l);
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields });
  const open = [{ field: "open.now", op: "in", value: ["open"] }];
  const spec = emptySpec();
  await say(spec, "parks");
  await say(spec, "cafes open now");
  assert.deepEqual(spec.layers.map((l) => [l.label, l.where || []]), [["parks", []], ["cafes", open]]);
  // On an empty map: cafes, filtered, and no layer of "open" things (Open Road Toll).
  const empty = emptySpec();
  await say(empty, "cafes open now");
  assert.deepEqual(empty.layers.map((l) => [l.label, l.where || []]), [["cafes", open]]);
  // Each of the things asked for.
  const two = emptySpec();
  await say(two, "restaurants and cafes open now");
  assert.deepEqual(two.layers.map((l) => [l.label, l.where || []]), [["restaurants", open], ["cafes", open]]);
  // A layer already there is filtered as before.
  const parks = emptySpec();
  await say(parks, "parks");
  await say(parks, "parks open now");
  assert.deepEqual(parks.layers.map((l) => [l.label, l.where || []]), [["parks", open]]);
});

test("'peaks over 3000 m' adds peaks with an elevation filter; said later, filters them", async () => {
  const { fieldsFor } = await import("../js/map/plugins/index.js");
  const fields = (l) => fieldsFor(l);
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields });
  const el = (op, value) => ({ field: "numbers.elevation", op, value });
  for (const [text, where] of [
    ["peaks over 3000 m", [el(">", 3000)]],
    ["peaks higher than 3000", [el(">", 3000)]],
    ["peaks above 10,000 feet", [el(">", 3048)]],
    ["peaks 2000 m or more", [el(">=", 2000)]],
  ]) {
    const spec = emptySpec();
    await say(spec, text);
    assert.deepEqual(spec.layers.map((l) => [l.label, l.where || []]), [["peaks", where]], text);
  }
  const spec = emptySpec();
  await say(spec, "peaks");
  await say(spec, "only those over 3000");
  assert.deepEqual(spec.layers.map((l) => [l.label, l.where || []]), [["peaks", [el(">", 3000)]]]);
});

test("a park, university or ski area after 'show' or 'add' is shown, not made the area, unless said as a place", async () => {
  const KITCHENER = [-80.48, 43.43];
  const MCLENNAN = { tags: { leisure: "park", name: "McLennan Park" }, types: "nwr", count: 1 };
  // In the area: shown there, the area as it was.
  for (const text of ["show mclennan park", "add McLennan Park"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text, fetch: places, near: KITCHENER, lookup: async (n) => (/mclennan park/i.test(n) ? MCLENNAN : null) });
    assert.deepEqual(spec.layers.map((l) => l.label), ["McLennan Park"], text);
    assert.deepEqual(spec.places, [], text);
  }
  // Said as a place, or gone to: the area.
  for (const text of ["parks in mclennan park", "go to mclennan park"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text, fetch: places, near: KITCHENER, lookup: async (n) => (/mclennan park/i.test(n) ? MCLENNAN : null) });
    assert.deepEqual(spec.places.map((p) => p.name), ["McLennan Park"], text);
  }
  // Not in the area (a map elsewhere): the area moves there, and it's shown.
  const spec = emptySpec();
  const lookup = async (n, s) => (/mclennan park/i.test(n) && s.places.some((p) => p.name === "McLennan Park") ? MCLENNAN : null);
  await interpret({ catalog, spec, text: "show mclennan park", fetch: places, near: KITCHENER, lookup });
  assert.deepEqual(spec.places.map((p) => p.name), ["McLennan Park"]);
  assert.deepEqual(spec.layers.map((l) => l.label), ["McLennan Park"]);
  // Found in the area only by the start of its name (a faculty's building, for the
  // university): the place, as before, and it shown there.
  const uni = emptySpec();
  const FACULTY = { tags: { amenity: "university", name: "Wilfrid Laurier University - Faculty of Social Work" }, types: "nwr", count: 1 };
  const LAURIER = { tags: { amenity: "university", name: "Wilfrid Laurier University" }, types: "nwr", count: 1 };
  await interpret({ catalog, spec: uni, text: "show wilfrid laurier university", fetch: places, near: KITCHENER, lookup: async (n, s) => (s.places.some((p) => p.name === "Wilfrid Laurier University") ? LAURIER : FACULTY) });
  assert.deepEqual(uni.places.map((p) => p.name), ["Wilfrid Laurier University"]);
  assert.deepEqual(uni.layers.map((l) => l.label), ["Wilfrid Laurier University"]);
  // With no lookup at all (no map data): the area, as before.
  const bare = emptySpec();
  await interpret({ catalog, spec: bare, text: "show mclennan park", fetch: places, near: KITCHENER });
  assert.deepEqual(bare.places.map((p) => p.name), ["McLennan Park"]);
  // A neighbourhood with a park of its name (Kitchener's Victoria Park): the park
  // shown; gone to, the neighbourhood.
  const VICTORIA = { tags: { leisure: "park", name: "Victoria Park" }, types: "nwr", count: 1 };
  const vic = emptySpec();
  await interpret({ catalog, spec: vic, text: "show victoria park", fetch: places, near: KITCHENER, lookup: async (n) => (/victoria park/i.test(n) ? VICTORIA : null) });
  assert.deepEqual(vic.layers.map((l) => l.label), ["Victoria Park"]);
  assert.deepEqual(vic.places, []);
  const gone = emptySpec();
  await interpret({ catalog, spec: gone, text: "go to victoria park", fetch: places, near: KITCHENER, lookup: async (n) => (/victoria park/i.test(n) ? VICTORIA : null) });
  assert.deepEqual(gone.places.map((p) => p.context), ["Kitchener, Ontario, Canada"]);
});
