// Tests for js/core/places.js: unit tests on a tiny fake index, plus checks
// against the real one (named by the pointer in R2; see tools/local-places.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "prefixshards/build";
import { localPlacesFetch } from "../tools/local-places.mjs";
import { normalize, parsePlace, describePlace, searchPlaces, findPlaces, spotPlaces } from "../js/core/places.js";

const line = (osm, name, kind, context, bbox, q, p) => [osm, name, kind, context, bbox.join(","), q, p].join("\t");
const FAKE = [
  line("r1", "Waterloo", 8, "Ontario, Canada", [-80.6, 43.4, -80.5, 43.5], 17, 10),
  line("r2", "Waterloo", 9, "Wallonie, Belgique", [4.3, 50.6, 4.4, 50.7], 18, 9),
  line("r3", "Waterloo", 9, "Québec, Canada", [-72.6, 45.3, -72.5, 45.4], 12, 7),
  line("r4", "Wallaceburg", 9, "Ontario, Canada", [-82.4, 42.5, -82.3, 42.6], 10, 8),
  line("r5", "St. Albert", 8, "Alberta, Canada", [-113.7, 53.6, -113.5, 53.7], 14, 9),
  line("r6", "UBC Vancouver", 13, "Electoral Area A, British Columbia, Canada", [-123.26, 49.24, -123.22, 49.28], 15, 5),
  line("r6", "UBCV", 13, "Electoral Area A, British Columbia, Canada", [-123.26, 49.24, -123.22, 49.28], 15, 5),
  line("r10", "Paris", 8, "Île-de-France, France", [2.2, 48.8, 2.5, 48.9], 25, 12),
  line("r11", "Paris", 8, "Île-de-France, France", [2.2, 48.8, 2.5, 48.9], 20, 12),
  line("n12", "Paris", 9, "Texas, United States", [-95.6, 33.6, -95.4, 33.7], 12, 9),
  line("r20", "Annex", 16, "Toronto, Ontario, Canada", [-79.42, 43.66, -79.39, 43.68], 0, 0),
  line("r21", "The Hague", 8, "South Holland, Netherlands", [4.2, 52.0, 4.4, 52.1], 20, 10),
  // Listed under its English name, and its local name showing the English one.
  line("r30", "Munich", 8, "Bavaria, Germany", [11.36, 48.06, 11.72, 48.25], 18, 12) + "\tQ1726",
  line("r30", "München", 8, "Bavaria, Germany", [11.36, 48.06, 11.72, 48.25], 18, 12) + "\tQ1726\tMunich",
];
const FAKE_INDEX = build(FAKE.map((l) => ({ key: l.split("\t")[1], score: 1, data: l })), { keyOf: (l) => l.split("\t")[1] });
let fetched = [];
// Serves the pointer at any *.json URL and the index file by range.
const fakeFetch = async (url, init) => {
  fetched.push(url);
  if (url.endsWith(".json")) return new Response(JSON.stringify({ url: "fake.bin" }));
  const [a, b] = init.headers.Range.slice(6).split("-").map(Number);
  return new Response(FAKE_INDEX.slice(a, b + 1), { status: 206 });
};
const search = (q, opts = {}) => searchPlaces(q, { fetch: fakeFetch, index: `fake${Math.random()}.json`, ...opts });

test("normalize", () => {
  assert.equal(normalize("  Saint-Jérôme (Québec) "), "saint jerome quebec");
});

test("parsePlace and describePlace", () => {
  const p = parsePlace(line("r1", "Kitchener", 8, "Ontario, Canada", [-80.5, 43.3, -80.3, 43.5], 17, 10));
  assert.deepEqual(p, { osm: "r1", name: "Kitchener", kind: "city", context: "Ontario, Canada", bbox: [-80.5, 43.3, -80.3, 43.5], q: 17, p: 10, wikidata: "", display: "" });
  assert.equal(describePlace(p), "Kitchener (city) · Ontario, Canada");
});

test("prefix search, ranked by QRank", async () => {
  assert.deepEqual((await search("wat")).map((p) => p.osm), ["r2", "r1", "r3"]);
  assert.deepEqual((await search("wal")).map((p) => p.osm), ["r4"]);
});

test("words after the name narrow by context", async () => {
  assert.deepEqual((await search("waterloo qu")).map((p) => p.osm), ["r3"]);
  assert.deepEqual((await search("waterloo ontario")).map((p) => p.osm), ["r1"]);
  assert.deepEqual(await search("waterloo texas"), []);
});

test("regions and countries may be abbreviated", async () => {
  assert.deepEqual((await search("waterloo on")).map((p) => p.osm), ["r1"]);
  assert.deepEqual((await search("waterloo, qc")).map((p) => p.osm), ["r3"]);
  assert.deepEqual((await search("paris tx")).map((p) => p.osm), ["n12"]);
  assert.deepEqual((await findPlaces(["Paris, TX, USA"], { fetch: fakeFetch, index: "fakeabbr.json" })).found.map((p) => p.osm), ["n12"]);
});

test("near favours nearby places", async () => {
  assert.equal((await search("waterloo", { near: [-80.49, 43.45] }))[0].osm, "r1");
  assert.equal((await search("waterloo", { near: [4.35, 50.85] }))[0].osm, "r2");
});

test("identical results are merged", async () => {
  assert.deepEqual((await search("paris")).map((p) => p.osm), ["r10", "n12"]);
  // One place under two names shows once.
  assert.deepEqual((await search("ubc")).map((p) => p.osm), ["r6"]);
});

test("spaces and punctuation don't matter: st albert, stalbert", async () => {
  assert.deepEqual((await search("stalbert")).map((p) => p.osm), ["r5"]);
  assert.deepEqual((await search("st albert")).map((p) => p.osm), ["r5"]);
  assert.deepEqual((await search("st. albert alberta")).map((p) => p.osm), ["r5"]);
});

test("a leading 'the' may or may not be in the name: the Annex, the Hague", async () => {
  assert.deepEqual((await search("the annex")).map((p) => [p.name, p.kind]), [["Annex", "district"]]);
  assert.deepEqual((await search("the annex toronto")).map((p) => p.name), ["Annex"]);
  assert.deepEqual((await search("the hague")).map((p) => p.name), ["The Hague"]);
  assert.deepEqual((await search("the")).map((p) => p.name), ["The Hague"]);
});

test("one letter waits; unknown prefixes are empty; the index is read once", async () => {
  fetched = [];
  assert.deepEqual(await search("w"), []);
  assert.deepEqual(fetched, []);
  assert.deepEqual(await search("zz"), []);
  fetched = [];
  await search("wat", { index: "cache-test.json" });
  await search("waterl", { index: "cache-test.json" });
  assert.deepEqual(fetched.filter((u) => u.endsWith(".json")), ["cache-test.json"]);
  assert.equal(fetched.length, 2); // the pointer, then one read: this index is one block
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

test("index: well-known places come first", async () => {
  assert.equal((await top("kitchener")).osm, "r2062153");
  assert.equal((await top("region of waterloo")).osm, "r2062151");
  assert.equal((await top("waterloo", [-80.49, 43.45])).osm, "r2062154");
  assert.equal((await top("toronto")).osm, "r324211");
  assert.equal((await top("canada")).kind, "country");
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

test("index: a boundary with a city's Wikidata item takes its name (Greater London is London)", async () => {
  const london = await top("london", [-0.1, 51.5]);
  assert.equal(london.osm, "r175342");
  assert.equal(london.name, "London");
  assert.equal(london.context, "England, United Kingdom");
  // Still found by its own name.
  assert.equal((await top("greater london")).osm, "r175342");
});

test("index: point-only cities are included (Copenhagen)", async () => {
  const cph = await top("copenhagen", [12.57, 55.68]);
  assert.match(cph.osm, /^n/);
  assert.equal(cph.context, "Capital Region of Denmark, Denmark");
  const [w, s, e, n] = cph.bbox;
  assert.ok(w < 12.57 && e > 12.57 && s < 55.68 && n > 55.68);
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

test("index: places named 'Municipality of …' are found by their short name (Jasper, Alberta)", async () => {
  const all = await searchPlaces("jasper", { fetch: real });
  assert.ok(all.some((p) => p.osm === "r6282024" && p.name === "Jasper"), all.map(describePlace).join("; "));
  assert.equal((await top("jasper", [-117.6, 53.4])).osm, "r6282024");
  // From far away it's among the first few: the boundary has no population, so it takes the town point's.
  const fromOntario = await searchPlaces("jasper", { fetch: real, near: KW_CENTRE });
  assert.ok(fromOntario.slice(0, 3).some((p) => p.osm === "r6282024"), fromOntario.map(describePlace).join("; "));
  assert.equal((await top("jasper alberta")).osm, "r6282024");
  // Still found by the long name, and the Region of Waterloo doesn't become a second "Waterloo".
  assert.equal((await top("municipality of jasper")).osm, "r6282024");
  assert.ok(!(await searchPlaces("waterloo", { fetch: real, limit: 50 })).some((p) => p.osm === "r2062151"));
});

test("index: Estonian villages, whose boundary is \"<name> küla\", are found by their name", async () => {
  const hit = await top("sagadi");
  assert.equal(hit?.name, "Sagadi");
  assert.equal(hit.context, "Estonia");
  assert.equal((await top("sagadi küla"))?.osm, hit.osm);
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

test("the pointer names the index file relative to itself (or in full, as older pointers do)", async () => {
  for (const named of ["places-1.bin", "https://files.example/site/places/places-1.bin"]) {
    const asked = [];
    const f = async (url, init) => {
      asked.push(url);
      if (url.endsWith(".json")) return new Response(JSON.stringify({ url: named }));
      return fakeFetch(url, init);
    };
    const found = await searchPlaces("waterloo", { fetch: f, index: "https://files.example/site/places/latest.json" });
    assert.deepEqual(found.map((p) => p.osm), ["r2", "r1", "r3"]);
    assert.ok(asked.slice(1).every((u) => u === "https://files.example/site/places/places-1.bin"), asked.join(" "));
  }
});
