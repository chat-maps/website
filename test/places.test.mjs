// Tests for js/core/places.js: unit tests on a tiny fake index, plus checks
// against the real one (named by the pointer in R2; see tools/local-places.mjs).
// The search itself is data-places' (src/search.js), tested there: these are
// the app's ranking and merging on top of it, describePlace, spotPlaces and
// findPlaces.

import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "data-places/prefixshards/build";
import { localPlacesFetch } from "../tools/local-places.mjs";
import { PLACE_FORMAT } from "data-places/places";
import { normalize, placeKey, placeScore, parsePlace, describePlace, searchPlaces, findPlaces, spotPlaces } from "../js/core/places.js";

// An index line (data-places src/places.js): its box as w,s,width,height.
const r3 = (x) => Math.round(x * 1e3) / 1e3;
const line = (osm, name, kind, context, [w, s, e, n], q, p) => [osm, name, kind, context, [w, s, r3(e - w), r3(n - s)].join(","), q, p].join("\t");
const FAKE = [
  line("r1", "Waterloo", 8, "Ontario, Canada", [-80.6, 43.4, -80.5, 43.5], 57, 50),
  line("r2", "Waterloo", 9, "Wallonie, Belgique", [4.3, 50.6, 4.4, 50.7], 60, 45),
  line("r3", "Waterloo", 9, "Québec, Canada", [-72.6, 45.3, -72.5, 45.4], 40, 35),
  line("r4", "Wallaceburg", 9, "Ontario, Canada", [-82.4, 42.5, -82.3, 42.6], 33, 40),
  line("r5", "St. Albert", 8, "Alberta, Canada", [-113.7, 53.6, -113.5, 53.7], 47, 45),
  line("r6", "UBC Vancouver", 13, "Electoral Area A, British Columbia, Canada", [-123.26, 49.24, -123.22, 49.28], 50, 25),
  line("r6", "UBCV", 13, "Electoral Area A, British Columbia, Canada", [-123.26, 49.24, -123.22, 49.28], 50, 25),
  line("r10", "Paris", 8, "Île-de-France, France", [2.2, 48.8, 2.5, 48.9], 83, 60),
  line("r11", "Paris", 8, "Île-de-France, France", [2.2, 48.8, 2.5, 48.9], 67, 60),
  line("n12", "Paris", 9, "Texas, United States", [-95.6, 33.6, -95.4, 33.7], 40, 45),
  line("r20", "Annex", 16, "Toronto, Ontario, Canada", [-79.42, 43.66, -79.39, 43.68], 0, 0),
  line("r21", "The Hague", 8, "South Holland, Netherlands", [4.2, 52.0, 4.4, 52.1], 67, 50),
  // Listed under its English name, and its local name showing the English one.
  line("r30", "Munich", 8, "Bavaria, Germany", [11.36, 48.06, 11.72, 48.25], 60, 60) + "\tQ1726",
  line("r30", "München", 8, "Bavaria, Germany", [11.36, 48.06, 11.72, 48.25], 60, 60) + "\tQ1726\tMunich",
];
// Built as data-places builds the real one.
const FAKE_INDEX = build(FAKE, { meta: { format: PLACE_FORMAT }, keyOf: placeKey, scoreOf: placeScore });
// Serves the pointer at any *.json URL and the index file by range.
const fakeFetch = async (url, init) => {
  if (url.endsWith(".json")) return new Response(JSON.stringify({ url: "fake.bin" }));
  const [a, b] = init.headers.Range.slice(6).split("-").map(Number);
  return new Response(FAKE_INDEX.slice(a, b + 1), { status: 206 });
};
const search = (q, opts = {}) => searchPlaces(q, { fetch: fakeFetch, index: `fake${Math.random()}.json`, ...opts });

test("normalize", () => {
  assert.equal(normalize("  Saint-Jérôme (Québec) "), "saint jerome quebec");
});

test("parsePlace and describePlace", () => {
  const p = parsePlace(line("r1", "Kitchener", 8, "Ontario, Canada", [-80.5, 43.3, -80.3, 43.5], 57, 50));
  assert.deepEqual(p, { osm: "r1", name: "Kitchener", kind: "city", context: "Ontario, Canada", bbox: [-80.5, 43.3, -80.3, 43.5], q: 57, p: 50, wikidata: "", display: "" });
  assert.equal(describePlace(p), "Kitchener (city) · Ontario, Canada");
});

test("findPlaces reads an abbreviated region or country", async () => {
  assert.deepEqual((await findPlaces(["Paris, TX, USA"], { fetch: fakeFetch, index: "fakeabbr.json" })).found.map((p) => p.osm), ["n12"]);
});

test("places that would look the same in a list show once (Paris, city and département)", async () => {
  assert.deepEqual((await search("paris")).map((p) => p.osm), ["r10", "n12"]);
});

// ---- the real index ----

const real = localPlacesFetch();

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
  for (const text of ["show the parks", "bus routes and bus stops", "make the parks green", "golf courses", "show the bars on king street", "victoria park", "thanks!"]) {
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
  const { PLACES } = await import("../js/core/places.js");
  const { PUBLIC } = await import("../tools/media.mjs");
  assert.equal(PLACES, `${PUBLIC}/site/places/latest.json`);
});

test("a place found by its local name shows its English one (München is Munich)", async () => {
  const [p] = await search("munchen");
  assert.deepEqual([p.osm, p.name, p.matched, p.wikidata], ["r30", "Munich", "München", "Q1726"]);
  assert.equal(describePlace(p), "Munich (München, city) · Bavaria, Germany");
  // Found by its English name, as before; once, whichever name matched.
  const [q] = await search("munich");
  assert.deepEqual([q.osm, q.name, q.matched], ["r30", "Munich", undefined]);
  assert.deepEqual((await search("mun")).filter((x) => x.osm === "r30").length, 1);
  // Said by its local name in a message.
  const spotted = await spotPlaces("parks in münchen", { fetch: fakeFetch, index: `fake${Math.random()}.json` });
  assert.deepEqual(spotted.map((x) => [x.osm, x.name]), [["r30", "Munich"]]);
});
