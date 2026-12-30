// Tests for js/shared/places.js: unit tests, plus checks against the real
// index (named by the pointer in R2; see tools/local-places.mjs).
// The search itself is data-places' (src/search.js), tested there: these are
// the app's ranking and merging on top of it, describePlace, spotPlaces and
// findPlaces.

import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "../node_modules/@cldellow/places/src/prefixshards/build.js";
import { placeKey, placeScore, PLACE_FORMAT } from "../node_modules/@cldellow/places/src/places.js";
import { localPlacesFetch } from "../tools/local-places.mjs";
import { normalize, describePlace, mergeLookalikes, searchPlaces, findPlaces, spotPlaces, cutShort } from "../js/shared/places.js";

test("normalize", () => {
  assert.equal(normalize("  Saint-Jérôme (Québec) "), "saint jerome quebec");
});

test("describePlace", () => {
  assert.equal(describePlace({ name: "Kitchener", kind: "city", context: "Ontario, Canada" }), "Kitchener (city) · Ontario, Canada");
  assert.equal(describePlace({ name: "Munich", matched: "München", kind: "city", context: "Bavaria, Germany" }), "Munich (München, city) · Bavaria, Germany");
  assert.equal(describePlace({ name: "Jasper", kind: "localadmin", context: "Alberta, Canada" }), "Jasper (municipality) · Alberta, Canada");
});

test("places that would look the same in a list show once (OSM's Paris, city and département)", () => {
  const paris = (osm, context = "Île-de-France, France") => ({ osm, name: "Paris", context, bbox: [2.2, 48.8, 2.5, 48.9] });
  assert.deepEqual(mergeLookalikes([paris("r10"), paris("r11"), paris("n12", "Texas, United States")]).map((p) => p.osm), ["r10", "n12"]);
});

// ---- the real index ----

const real = localPlacesFetch();

test("cutShort: a query that stops partway through every word of the name (within() refuses it)", () => {
  const p = (name, matched) => ({ name, ...(matched ? { matched } : {}) });
  assert.ok(cutShort("Europe", p("European Business School")));
  assert.ok(cutShort("NYC", p("Nyckelviken")));
  assert.ok(cutShort("kitch", p("Kitchener")));
  // (Whole words, the name itself, with its region, an abbreviation, a local name.)
  assert.ok(!cutShort("Yosemite", p("Yosemite National Park")));
  assert.ok(!cutShort("Europe", p("Europe")));
  assert.ok(!cutShort("waterloo ontario", p("Waterloo")));
  assert.ok(!cutShort("USA", p("United States")));
  assert.ok(!cutShort("Munich", p("Munich", "München")));
  assert.ok(!cutShort("Sao Paulo", p("São Paulo")));
  assert.ok(!cutShort("The Hague", p("The Hague")));
});

test("findPlaces reads an abbreviated region or country", async () => {
  assert.deepEqual((await findPlaces(["Paris, TX, USA"], { fetch: real })).found.map((p) => `${p.name}, ${p.context}`), ["Paris, Texas, United States"]);
});

const top = async (q, near) => (await searchPlaces(q, { fetch: real, near }))[0];

test("index: two or three letters suggest cities, not tiny places of that name or countries", async () => {
  const names = async (q, near) => (await searchPlaces(q, { fetch: real, near, limit: 4 })).map((p) => p.name);
  const TORONTO = [-79.38, 43.65];
  assert.equal((await top("san")).name, "San Francisco"); // not San, Mali
  assert.equal((await top("wa")).name, "Washington"); // not Wa, Ghana
  assert.equal((await top("to", TORONTO)).name, "Toronto"); // not Tô, Burkina Faso
  assert.equal((await top("ha", TORONTO)).name, "Hamilton"); // nearby, not Hå, Norway or Hawaii
  assert.equal((await top("mi", TORONTO)).name, "Mississauga"); // not Michigan
  assert.ok(!(await names("ma")).includes("Malaysia"));
  assert.ok((await names("ch")).includes("Chicago"));
  // Typed in full, a country or a short name is still found.
  assert.equal((await top("malaysia")).kind, "country");
  assert.equal((await top("bonn", [13.4, 52.52])).name, "Bonn");
});

test("index: of two places about as well known, the one small enough to map, unless the big one is near", async () => {
  const at = async (q, near) => { const p = await top(q, near); return `${p.name}, ${p.context}`; };
  for (const near of [undefined, [-80.5, 43.4], [6.84, 46.26]]) assert.equal(await at("victoria", near), "Victoria, British Columbia, Canada");
  assert.equal(await at("victoria", [144.96, -37.81]), "Victoria, Australia", "near Melbourne: the state");
  // Alone, or only rivalled by lesser places, a big place is still found.
  assert.equal(await at("texas"), "Texas, United States");
  assert.equal((await top("canada")).kind, "country");
  assert.equal((await top("ontario")).context, "Canada");
});

test("index: of places with the name searched for, a nearby one before a better-known far one, unless that's famous", async () => {
  const KITCHENER = [-80.48, 43.43];
  const at = async (q) => { const p = await top(q, KITCHENER); return `${p.name}, ${p.context}`; };
  assert.equal(await at("victoria park"), "Victoria Park, Kitchener, Ontario, Canada");
  assert.equal(await at("elmira"), "Elmira, Ontario, Canada");
  assert.equal(await at("paris"), "Paris, Ile-de-France, France");
  assert.equal(await at("victoria"), "Victoria, British Columbia, Canada");
  assert.equal((await top("victoria park")).context.includes("Kitchener"), false);
});

test("index: a place with its region abbreviated (Victoria, BC)", async () => {
  for (const q of ["victoria bc", "Victoria, BC", "Victoria, BC, Canada"]) {
    assert.equal((await findPlaces([q], { fetch: real })).found[0]?.osm, "r2221062", q);
  }
});

const KW_CENTRE = [-80.48, 43.43];
const spot = async (text) => (await spotPlaces(text, { fetch: real, near: KW_CENTRE })).map((p) => p.name);

test("spotPlaces finds places named in a message, nearby or well known", async () => {
  assert.deepEqual(await spot("schools in Kitchener and Waterloo"), ["Kitchener", "Waterloo"]);
  assert.deepEqual(await spot("kitchener-waterloo libraries"), ["Kitchener", "Waterloo"]);
  assert.deepEqual(await spot("now do Cambridge"), ["Cambridge"]);
  assert.deepEqual(await spot("roads in paris"), ["Paris"]);
  assert.deepEqual(await spot("new hamburg parks"), ["New Hamburg"]);
});

test("spotPlaces: a name after \"in\" is a place, if fairly known, though far away; nearer ones first", async () => {
  const VANCOUVER = [-123.1, 49.25];
  const full = async (text, near = KW_CENTRE) => (await spotPlaces(text, { fetch: real, near })).map((p) => `${p.name}, ${p.context}`);
  assert.deepEqual(await full("transit network in toledo"), ["Toledo, Ohio, United States"]);
  assert.deepEqual(await full("bus routes in lexington"), ["Lexington, Kentucky, United States"]);
  assert.deepEqual(await full("bus routes in guelph", VANCOUVER), ["Guelph, Ontario, Canada"]);
  // Not a hamlet that shares a word ("Town", Wales), nor without "in".
  assert.deepEqual(await full("parks in town", VANCOUVER), []);
  assert.deepEqual(await full("guelph bus routes", VANCOUVER), []);
  // A ski area named in full, however little known (a site=piste relation: no QRank, #211).
  assert.deepEqual(await full("ski runs at nakiska"), ["Nakiska, Alberta, Canada"]);
  assert.deepEqual(await full("ski lifts in mont chalco"), ["Mont Chalco, Chibougamau, Quebec, Canada"]);
});

test("spotPlaces reads a place's region or country after its name, abbreviated", async () => {
  const full = async (text) => (await spotPlaces(text, { fetch: real, near: KW_CENTRE })).map((p) => `${p.name}, ${p.context}`);
  assert.deepEqual(await full("bus routes in Victoria, BC"), ["Victoria, British Columbia, Canada"]);
  assert.deepEqual(await full("neighbourhoods in Victoria, BC, labelled"), ["Victoria, British Columbia, Canada"]);
  assert.deepEqual(await full("parks in victoria british columbia"), ["Victoria, British Columbia, Canada"]);
  assert.deepEqual(await full("parks in Waterloo, Ontario"), ["Waterloo, Ontario, Canada"]);
  assert.deepEqual(await full("schools in Portland, OR"), ["Portland, Oregon, United States"]);
  // Without a comma too, for codes that aren't words ("ky", "bc")...
  assert.deepEqual(await full("buses in lexington ky"), ["Lexington, Kentucky, United States"]);
  assert.deepEqual(await full("bus routes in victoria bc"), ["Victoria, British Columbia, Canada"]);
  // ...but "on" is just a word.
  assert.deepEqual(await full("parks in waterloo on the map"), ["Waterloo, Ontario, Canada"]);
});

test("spotPlaces ignores ordinary words, colours, and streets or parks named after places", async () => {
  for (const text of ["show the parks", "bus routes and bus stops", "make the parks green", "golf courses", "show the bars on king street", "thanks!"]) {
    assert.deepEqual(await spot(text), [], text);
  }
});

test("findPlaces splits joined names", async () => {
  const { found, missing } = await findPlaces(["Kitchener-Waterloo, Ontario, Canada", "Zzqxville"], { fetch: real, near: KW_CENTRE });
  assert.deepEqual(found.map((p) => p.osm), ["r2062153", "r2062154"]);
  assert.deepEqual(missing, ["Zzqxville"]);
});

test("findPlaces splits joined names at 'and', '&', '+', '/' and dashes, not at every space", async () => {
  const opts = { fetch: real, near: KW_CENTRE };
  const names = async (q) => (await findPlaces([q], opts)).found.map((p) => p.name);
  assert.deepEqual(await names("Kitchener and Waterloo"), ["Kitchener", "Waterloo"]);
  assert.deepEqual(await names("Kitchener & Cambridge"), ["Kitchener", "Cambridge"]);
  assert.deepEqual(await names("Waterloo / Cambridge"), ["Waterloo", "Cambridge"]);
  // A name not in the index isn't its words, each looked up: "du" isn't Dubai.
  assert.deepEqual(await findPlaces(["Les Granges du Zzqx, hamlet"], opts), { found: [], missing: ["Les Granges du Zzqx, hamlet"] });
  // (Ski areas are places: Les Portes du Soleil is one, not "Les", "Portes" and "Soleil".)
  assert.deepEqual((await findPlaces(["Les Portes du Soleil, ski area"], opts)).found.map((p) => p.kind), ["ski_area"]);
});

test("index: ski areas, universities and parks are places (#32, #31, #9)", async () => {
  const ski = await top("whistler blackcomb");
  assert.equal(ski?.osm, "w474288286");
  assert.equal(describePlace(ski), "Whistler Blackcomb (ski area) · Whistler, British Columbia, Canada");
  assert.equal((await top("ubc", [-123.1, 49.26]))?.osm, "r1424987"); // by its alt_name, UBC Vancouver
  assert.equal((await top("high park", [-79.38, 43.65]))?.osm, "w14344414");
  // Cities still come first.
  assert.equal((await top("victoria")).osm, "r2221062");
  assert.equal((await top("banff")).kind, "town");
});

test("spotPlaces: after \"add\" or \"in\", a park or university by the start of its name", async () => {
  const TOLEDO = [-83.55, 41.65], VANCOUVER = [-123.1, 49.25];
  const at = async (text, near) => (await spotPlaces(text, { fetch: real, near })).map((p) => p.name);
  assert.deepEqual(await at("add oak openings preserve", TOLEDO), ["Oak Openings Preserve Metropark"]);
  assert.deepEqual(await at("add ubc", VANCOUVER), ["UBC Vancouver"]);
  // With the words said, for the parser to find it in the message.
  assert.equal((await spotPlaces("add oak openings preserve", { fetch: real, near: TOLEDO }))[0].said, "oak openings preserve");
  // Not without "add" or "in", and not a town by part of its name.
  assert.deepEqual(await at("oak openings preserve", TOLEDO), []);
  assert.deepEqual(await at("add kitch", KW_CENTRE), []);
});

test("the place index pointer is in this site's bucket", async () => {
  const { PLACES } = await import("../js/shared/places.js");
  const { PUBLIC } = await import("../tools/media.mjs");
  assert.equal(PLACES, `${PUBLIC}/site/places/latest.json`);
});

test("a place found by its local name shows its English one (München is Munich)", async () => {
  const [p] = await searchPlaces("munchen", { fetch: real });
  assert.deepEqual([p.osm, p.name, p.matched, p.wikidata], ["r62428", "Munich", "München", "Q1726"]);
  assert.equal(describePlace(p), "Munich (München, city) · Bavaria, Germany");
  // Said by its local name in a message.
  const spotted = await spotPlaces("parks in münchen", { fetch: real });
  assert.deepEqual(spotted.map((x) => [x.osm, x.name]), [["r62428", "Munich"]]);
});

test("a region's code alone is the region, not a place called that (\"ski runs in bc\": not Boston College)", async () => {
  const BOSTON = [-71.06, 42.36];
  const full = async (text, near) => (await spotPlaces(text, { fetch: real, near })).map((p) => `${p.name}, ${p.context}`);
  for (const near of [BOSTON, KW_CENTRE, [-123.1, 49.25]]) assert.deepEqual(await full("ski runs in bc", near), ["British Columbia, Canada"]);
  assert.deepEqual((await findPlaces(["bc"], { fetch: real, near: BOSTON })).found.map((p) => p.name), ["British Columbia"]);
  // Not codes that are words too.
  assert.deepEqual(await full("bus routes in on the map", KW_CENTRE), []);
});

test("the list as you type puts a region first for its code (\"bc\": British Columbia, then Boston College)", async () => {
  for (const near of [KW_CENTRE, [-71.06, 42.36]]) {
    const found = await searchPlaces("bc", { fetch: real, near });
    assert.equal(`${found[0].name}, ${found[0].context}`, "British Columbia, Canada");
    assert.equal(found.filter((p) => p.name === "British Columbia").length, 1);
  }
});

test("places by their other names (the index's last column): after those by their own, and in a message only if well known", async () => {
  const lines = [
    "r51800\tCity of London\t8\tEngland, United Kingdom\t-0.114,51.507,0.041,0.016\t59\t40\tQ23311",
    "r51800\tThe City\t8\tEngland, United Kingdom\t-0.114,51.507,0.041,0.016\t59\t40\tQ23311\tCity of London\t1",
    "r7485368\tLondon\t8\tOntario, Canada\t-81.391,42.825,0.284,0.248\t57\t55\tQ92561",
    "r7485368\tCity of London\t8\tOntario, Canada\t-81.391,42.825,0.284,0.248\t57\t55\tQ92561\tLondon\t1",
    "r111968\tFrisco\t8\tCalifornia, United States\t-123.174,37.64,0.893,0.29\t64\t59\tQ62\tSan Francisco\t1",
    "r6579857\tFrisco\t8\tTexas, United States\t-96.923,33.081,0.19,0.139\t54\t53\tQ128269",
    "r7888990\tBombay\t8\tMaharashtra, India\t72.776,18.892,0.206,0.377\t64\t70\tQ1156\tMumbai\t1",
    "r175905\tNYC\t8\tNew York, United States\t-74.259,40.477,0.559,0.439\t69\t69\tQ60\tNew York\t1",
    "r165479\tWash.\t3\tUnited States\t-124.849,45.543,7.931,3.46\t62\t69\tQ1223\tWashington\t1",
    "r1\tTurn\t8\tTashkent Region, Uzbekistan\t70,41,0.1,0.1\t45\t52\tQ1\tAngren\t1",
  ];
  const file = build(lines, { meta: { format: PLACE_FORMAT }, keyOf: placeKey, scoreOf: placeScore });
  const fetch = async (url, init) => {
    if (url.endsWith(".json")) return new Response(JSON.stringify({ url: "places-1.bin" }));
    const [a, b] = init.headers.Range.slice(6).split("-").map(Number);
    return new Response(file.subarray(a, b + 1), { status: 206 });
  };
  const opts = { fetch, index: "https://h/latest.json" };
  const first = async (q) => describePlace((await searchPlaces(q, opts))[0]);
  assert.equal(await first("city of london"), "City of London (city) · England, United Kingdom");
  assert.equal(await first("frisco"), "Frisco (city) · Texas, United States");
  assert.equal(await first("bombay"), "Mumbai (Bombay, city) · Maharashtra, India");
  const said = async (text) => (await spotPlaces(text, { ...opts, near: KW_CENTRE })).map((p) => p.name);
  assert.deepEqual(await said("bars in nyc"), ["New York"]);
  assert.deepEqual(await said("bombay train stations"), ["Mumbai"]);
  assert.deepEqual(await said("bars in frisco"), ["Frisco"]);
  for (const text of ["bike lanes in the city", "car wash", "each in turn"]) assert.deepEqual(await said(text), [], text);
});
