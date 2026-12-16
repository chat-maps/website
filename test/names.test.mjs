// The name index (tools/goblin/names.mjs, js/goblin/names.js, js/core/namesearch.js, #334):
// built from a small packed sidecar, read back by byte range.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { encodeTile } from "../js/goblin/codec.js";
import { cellOf, nameKeys } from "../js/goblin/names.js";
import { nameSearch } from "../js/core/namesearch.js";
import { nameSuggestions, pinsForName, addressMatches, suggestionLines } from "../js/core/pins.js";

// A sidecar of one tile round Waterloo, its records in one theme.
function sidecar(records, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "names-src-"));
  const chunk = gzipSync(encodeTile(records, 8));
  writeFileSync(join(dir, "tiles.pack"), chunk);
  const tile = { tip: 1, zoom: 12, bbox: [-80.6, 43.4, -80.4, 43.5], offset: 0, head: 0, wayNames: 0, chunks: [chunk.length, 0, 0, 0, 0, 0, 0], bytes: chunk.length };
  writeFileSync(join(dir, "index.json"), JSON.stringify({ format: "goblin-9", tiles: [tile], parts: [{ file: "tiles.pack", start: 0 }] }));
  const out = mkdtempSync(join(tmpdir(), "names-out-"));
  execFileSync(process.execPath, ["tools/goblin/names.mjs", dir, out], { stdio: "pipe", env: { ...process.env, JOBS: "1", ...env } });
  return out;
}
// fetch for files in a folder, with Range.
const fileFetch = (dir) => async (url, { headers = {} } = {}) => {
  const path = join(dir, new URL(url).pathname.split("/").pop());
  const bytes = readFileSync(path);
  const m = /bytes=(\d+)-(\d+)/.exec(headers.Range || "");
  if (!m) return new Response(bytes, { status: 200 });
  return new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 });
};

const pt = (id, lng, lat, tags) => ({ t: "n", id, tags, p: [lng, lat] });
const RECORDS = [
  pt(1, -80.5433, 43.4717, { tourism: "artwork", amenity: "fountain", name: "Break", alt_name: "Egg Fountain", wikidata: "Q1" }),
  pt(2, -80.5420, 43.4699, { amenity: "library", name: "Dana Porter Library" }),
  pt(3, -80.5, 43.45, { amenity: "cafe", name: "Matter of Taste", "addr:housenumber": "35", "addr:street": "Dekay Street", "addr:city": "Kitchener" }),
  pt(4, -80.49, 43.44, { "addr:housenumber": "54-56", "addr:street": "Queen Street North" }),
  { t: "r", id: 5, tags: { type: "route", route: "bus", name: "Egg Fountain Express" }, p: [-80.5, 43.46] }, // a route: nobody's pin
  // A neighbourhood as an outline (about 1.3 km across) and as a point in it, and a castle with an address.
  { t: "r", id: 6, tags: { type: "boundary", boundary: "administrative", admin_level: "10", name: "Casa Loma" }, p: [-80.52, 43.46], g: { type: "Polygon", coordinates: [[[-80.528, 43.454], [-80.512, 43.454], [-80.512, 43.466], [-80.528, 43.466], [-80.528, 43.454]]] } },
  pt(7, -80.523, 43.462, { place: "neighbourhood", name: "Casa Loma" }),
  pt(8, -80.45, 43.41, { tourism: "attraction", name: "Casa Loma", wikidata: "Q2", "addr:housenumber": "1", "addr:street": "Austin Terrace" }),
  // A park with an outline (about 160 m across), found by its square's middle.
  { t: "w", id: 9, tags: { leisure: "park", name: "Waterloo Park" }, p: [-80.531, 43.466], g: { type: "Polygon", coordinates: [[[-80.532, 43.4653], [-80.530, 43.4653], [-80.530, 43.4667], [-80.532, 43.4667], [-80.532, 43.4653]]] } },
  // One name on enough places that its rows fill blocks of their own.
  ...Array.from({ length: 3000 }, (_, i) => pt(40000 + i, -81.5 + (i % 50) * 0.01, 44 + Math.floor(i / 50) * 0.005, { amenity: "cafe", name: "Tim Hortons" })),
  // Where places with no address are: a street by the library, a mall round a café.
  { t: "w", id: 90000, tags: { highway: "secondary", name: "University Avenue" }, p: [-80.542, 43.4705], g: { type: "LineString", coordinates: [[-80.545, 43.4705], [-80.539, 43.4705]] } },
  { t: "w", id: 90001, tags: { shop: "mall", name: "Fairview Park" }, p: [-80.47, 43.42], g: { type: "Polygon", coordinates: [[[-80.472, 43.418], [-80.468, 43.418], [-80.468, 43.422], [-80.472, 43.422], [-80.472, 43.418]]] } },
  pt(90002, -80.47, 43.42, { amenity: "cafe", name: "Second Cup" }),
  // A town's worth of cafés, each its own name.
  ...Array.from({ length: 900 }, (_, i) => pt(50000 + i, -80.46 + (i % 30) * 0.001, 43.43 + Math.floor(i / 30) * 0.001, { amenity: "cafe", name: `Corner Cafe ${i}` })),
  // "central" as in Waterloo: too many across the province to read, and in the city a
  // Central Station, two Central F…s, and ten better known Centres for "cen", all
  // in a few blocks of downtown.
  ...Array.from({ length: 12000 }, (_, i) => pt(60000 + i, -82 + (i % 100) * 0.01, 44.5 + Math.floor(i / 100) * 0.005, { amenity: "cafe", name: `Central Plaza Shopping Centre Unit ${i}` })),
  ...Array.from({ length: 10 }, (_, i) => pt(80000 + i, -80.5 + i * 0.0004, 43.455, { amenity: "community_centre", name: `Centre ${"ABCDEFGHIJ"[i]}`, wikidata: `Q${100 + i}` })),
  pt(80010, -80.4985, 43.4535, { railway: "station", name: "Central Station" }),
  pt(80011, -80.4975, 43.4545, { shop: "supermarket", name: "Central Fresh Market" }),
  pt(80012, -80.4965, 43.4555, { amenity: "restaurant", name: "Central Frederick" }),
  // Enough streets that the names span many blocks and pages.
  ...Array.from({ length: 30000 }, (_, i) => pt(100 + i, -80.5 + (i % 100) * 0.001, 43.42 + Math.floor(i / 100) * 0.0002, { highway: "residential", name: `Street ${i}` })),
];
const out = sidecar(RECORDS, { PART_MAX: "100000" }); // tables in parts, as a province's are
const search = nameSearch("https://x.test/names", { fetch: fileFetch(out) });
const bbox = [-80.6, 43.4, -80.4, 43.5], near = [-80.54, 43.47];

test("names: keys from each word on; a name written without spaces, from each word in it", () => {
  assert.deepEqual(nameKeys("Egg Fountain"), ["egg fountain", "fountain"]);
  assert.deepEqual(nameKeys("新宿駅西口"), ["新宿駅西口", "駅西口", "西口"]);
});

test("names: built in blocks and pages, every row found again", async () => {
  const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
  assert.equal(index.format, "names-2");
  assert.ok(index.tables.names.pages.length > 1, "more than one page of blocks");
  // Every street called "Street 1…": 1, 10-19, 100-199, 1000-1999, 10000-19999.
  const fs = await search.named("street 1", { bbox });
  assert.equal(fs.length, 1);
  const like = await search.like("street 12", { bbox, near });
  assert.deepEqual(like, []); // streets aren't places pins suggest
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(out) });
  const { rows } = await ix.search("names", "street 1", { maxBlocks: 1e6 });
  assert.equal(rows.length, 1 + 10 + 100 + 1000 + 10000);
  // Blocks side by side read at once: a request for each part's run, not each block.
  assert.ok(ix.traffic.requests <= 2 * ix.index.tables.names.parts.length + ix.index.tables.names.pages.length, `${ix.traffic.requests} requests`);
});

test("names: suggestions as typed, by any of a place's names, any word of it", async () => {
  const sug = async (typed) => nameSuggestions(await search.like(typed, { bbox, near }), typed).map((c) => [c.label, c.also]);
  assert.deepEqual(await sug("egg f"), [["Break", "Egg Fountain"]]);
  assert.deepEqual(await sug("egg"), [["Break", "Egg Fountain"]]); // three letters: from the best of the cell
  assert.deepEqual(await sug("fount"), [["Break", "Egg Fountain"]]); // a later word
  assert.deepEqual(await sug("dana p"), [["Dana Porter Library", undefined]]);
  assert.deepEqual(suggestionLines(nameSuggestions(await search.like("egg f", { bbox, near }), "egg f")).map((l) => l.name), ["Break (Egg Fountain)"]);
  assert.deepEqual(await search.like("egg", { bbox: [-79.5, 43.6, -79.3, 43.8], near: [-79.4, 43.7] }), []); // not in Toronto
  // A place with a size, in a small box round it (only its square's middle need be in it).
  const small = [-80.5315, 43.4655, -80.5305, 43.4665];
  assert.deepEqual(nameSuggestions(await search.like("waterloo p", { bbox: small, near }), "waterloo p").map((c) => c.label), ["Waterloo Park"]);
  assert.equal((await search.named("waterloo park", { bbox: small })).length, 1);
});

test("names: a name to pin, and one only part of a longer name", async () => {
  const { pin } = pinsForName(await search.named("egg fountain", { bbox }), "egg fountain");
  assert.deepEqual([pin.label, pin.lng, pin.lat], ["Break", -80.5433, 43.4717]);
  assert.equal((await search.named("egg", { bbox })).length, 1); // a word of it
  assert.equal((await search.named("eg", { bbox })).length, 0); // not part of a word
  assert.equal((await search.named("egg fountain express", { bbox })).length, 0); // a route
});

test("names: a place's outline and its point are one place; an address tells places of a name apart", async () => {
  const { pin, choices } = pinsForName(await search.named("casa loma", { bbox }), "casa loma");
  assert.equal(pin?.label, "Casa Loma", JSON.stringify(choices));
  assert.deepEqual(nameSuggestions(await search.like("casa l", { bbox, near }), "casa l").map((c) => c.offer).sort(), ["Casa Loma", "Casa Loma, 1 Austin Terrace"]);
});

test("names: addresses by number and the street's first letter", async () => {
  const at = async (number, street) => addressMatches(await search.addresses(number, street, { bbox }), { number, street }).map((p) => p.label);
  assert.deepEqual(await at("35", "dekay"), ["35 Dekay Street"]);
  assert.deepEqual(await at("35", "Dekay St"), ["35 Dekay Street"]);
  assert.deepEqual(await at("55", "queen street n"), ["55 Queen Street North"]); // in a range
  assert.deepEqual(await at("36", "dekay"), []);
  assert.equal(cellOf([-80.54, 43.47]), "70/93");
});

test("names: a table in parts, no block split across two", () => {
  const { tables } = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
  const parts = tables.names.parts;
  assert.ok(parts.length > 2, JSON.stringify(parts));
  parts.forEach((p, i) => i && assert.ok(readFileSync(join(out, parts[i - 1].file)).length === p.start - parts[i - 1].start && p.start - parts[i - 1].start <= 100000));
});

test("names: a name in many blocks: every place of it", async () => {
  assert.equal((await search.named("tim hortons", {})).length, 3000);
});

test("names: typing on never shows more suggestions, in a town's box too", async () => {
  const small = [-80.452, 43.44, -80.44, 43.452], at = [-80.446, 43.446];
  const counts = [];
  for (const t of ["cor", "corn", "corner", "corner cafe", "corner cafe 1", "corner cafe 12"]) counts.push(nameSuggestions(await search.like(t, { bbox: small, near: at }), t).length);
  assert.equal(counts[0], 8, JSON.stringify(counts));
  counts.forEach((n, i) => i && assert.ok(n <= counts[i - 1], JSON.stringify(counts)));
});

test("names: in a city, typing on never shows more, though the province has too many to read", async () => {
  const city = [-80.55, 43.42, -80.45, 43.48], at = [-80.5, 43.45];
  const sug = async (t) => nameSuggestions(await search.like(t, { bbox: city, near: at }), t).map((c) => c.label);
  assert.deepEqual((await sug("central")).sort(), ["Central Frederick", "Central Fresh Market", "Central Station"]);
  assert.deepEqual((await sug("central f")).sort(), ["Central Frederick", "Central Fresh Market"]);
  assert.equal((await sug("cen")).length, 8);
});

test("names: where a place with no address is, worked out when built", async () => {
  const where = async (t) => (await search.like(t, { bbox, near })).map((f) => [f.properties.name, f.where || ""]);
  assert.deepEqual(await where("dana p"), [["Dana Porter Library", "near University Avenue"]]);
  assert.deepEqual(await where("second c"), [["Second Cup", "in Fairview Park mall"]]);
  assert.deepEqual((await where("casa loma")).find(([n, w]) => w)?.[1] ?? "", ""); // one with an address says that
});

test("names: after two letters read ahead, typing on reads nothing more", async () => {
  const s = nameSearch("https://x.test/names", { fetch: fileFetch(out) });
  const small = [-80.452, 43.44, -80.44, 43.452], at = [-80.446, 43.446];
  await s.prepare({ bbox: small, near: at });
  await s.warm("c", { bbox: small, near: at });
  await s.warm("co", { bbox: small, near: at });
  const before = (await s.traffic()).requests;
  for (const t of ["cor", "corn", "corner", "corner cafe 4", "corner cafe 45"]) assert.ok((await s.like(t, { bbox: small, near: at })).length, t);
  assert.equal((await s.traffic()).requests, before);
});

test("names: BBOX builds from only the tiles that touch it", () => {
  const rows = (o) => JSON.parse(readFileSync(join(o, "index.json"), "utf8")).tables.names.rows;
  assert.equal(rows(sidecar(RECORDS.slice(0, 3), { BBOX: "-81,43,-80,44" })), rows(sidecar(RECORDS.slice(0, 3))));
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { BBOX: "-79,43,-78,44" }), /no tiles in BBOX/);
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { BBOX: "-81,43" }), /want west,south,east,north/);
});
