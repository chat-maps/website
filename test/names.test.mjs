// The name index (goblin-rs names, js/goblin/names.js, js/map/core/namesearch.js, #334):
// built from a small packed sidecar, read back by byte range.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { blockText } from "../js/goblin/blockcols.js";
import { zstdDecompressSync, zstdCompressSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { encodeTile, toCell, fromCell } from "../js/goblin/codec.js";

// A point as the index has it since #805: its cell of the map data's grid (`cell`), read
// back as its point to 7 decimals (`grid`), whole 1e-7° as rows give it (`e7`).
const cell = (lon, lat) => toCell([lon, lat]);
const grid = (lon, lat) => fromCell(...cell(lon, lat)).map((v) => Math.round(v * 1e7) / 1e7);
const e7 = (lon, lat) => grid(lon, lat).map((v) => Math.round(v * 1e7));
import { cellOf, nameKeys, namesTables, entriesOf } from "../js/goblin/names.js";
import { nameSearch } from "../js/map/core/namesearch.js";
import { nameSuggestions, pinsForName, addressMatches, suggestionLines } from "../js/map/core/pins.js";
import { goblin } from "./goblin.helper.mjs";
import { namesRows } from "./namesrows.helper.mjs";
import { unpackSync } from "../tools/goblin/pack.mjs";

// A sidecar of one tile round Waterloo, its records in one theme. (opts.pieces: the poi in that many pieces, each zstd'd apart; opts.tiles: more tiles' records, in order.)
function sidecar(records, env = {}, { pieces = 0, tiles = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "names-src-"));
  const bufs = [], ts = [];
  for (const recs of [records, ...tiles]) {
    const offset = bufs.reduce((n, b) => n + b.length, 0);
    const parts = pieces ? Array.from({ length: pieces }, (_, i) => zstdCompressSync(encodeTile(recs.filter((_, j) => j % pieces === i)))) : [zstdCompressSync(encodeTile(recs))];
    const n = parts.reduce((m, b) => m + b.length, 0);
    bufs.push(...parts);
    ts.push({ tip: 1, zoom: 12, bbox: [-80.6, 43.4, -80.4, 43.5], offset, head: 0, wayNames: 0, chunks: [n, 0, 0, 0, 0, 0, 0], ...(pieces ? { pieces: parts.map((b) => b.length) } : {}), bytes: n });
  }
  writeFileSync(join(dir, "tiles.pack"), Buffer.concat(bufs));
  writeFileSync(join(dir, "index.json"), JSON.stringify({ format: "goblin-14", tiles: ts, parts: [{ file: "tiles.pack", start: 0 }] }));
  const out = mkdtempSync(join(tmpdir(), "names-out-"));
  goblin(["names", dir, out], { stdio: "pipe", env: { ...process.env, JOBS: "1", ...env } });
  return out;
}
// Every file a build wrote, as one string to compare (but which sidecar format it was from).
const allOf = (o) => readdirSync(o).sort().map((f) => {
  if (f === "index.json") return JSON.stringify({ ...JSON.parse(readFileSync(join(o, f), "utf8")), sidecar: null });
  return `${f}:${readFileSync(join(o, f)).toString("base64")}`;
}).join("\n");
// A build's rows, and its other files' bytes, but not where its names rows' blocks are in the
// packs (names-11, #1331): of two packings of the same features, theirs (nor the tables' offsets).
const rowsOf = (o) => readdirSync(o).sort().map((f) => {
  if (f === "index.json") return JSON.stringify({ ...JSON.parse(readFileSync(join(o, f), "utf8")), sidecar: null, tables: null, packs: null });
  if (/^names(\.\d+)?\.bin$/.test(f)) return "";
  // (The word index, #1331, experimental: its features numbered in the packs' order.)
  if (/^words\./.test(f)) return "";
  return `${f}:${readFileSync(join(o, f)).toString("base64")}`;
}).join("\n") + "\n" + namesRows(o).join("\n");
// fetch for files in a folder, with Range (and file: URLs: the zstd decoder's wasm).
const fileFetch = (dir) => async (url, { headers = {} } = {}) => {
  const path = String(url).startsWith("file:") ? fileURLToPath(url) : join(dir, new URL(url).pathname.split("/").pop());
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
  { t: "r", id: 5, tags: { type: "route", route: "bus", name: "Egg Fountain Express" }, p: [-80.5, 43.46] }, // a route: found by name, nobody's pin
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
  pt(90003, -80.535, 43.468, { amenity: "bank", name: "TD", alt_name: "TD Canada Trust" }), // a name of two letters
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
const out = sidecar(RECORDS, { PART_MAX: "100000", PAGE: "128" }); // tables in parts and pages, as a province's are
const search = nameSearch("https://x.test/names", { fetch: fileFetch(out) });
const bbox = [-80.6, 43.4, -80.4, 43.5], near = [-80.54, 43.47];

test("names: keys from each word on; a name written without spaces, from each word in it", () => {
  assert.deepEqual(nameKeys("Egg Fountain"), ["egg fountain", "fountain"]);
  assert.deepEqual(nameKeys("新宿駅西口"), ["新宿駅西口", "駅西口", "西口"]);
  // (And from each after an apostrophe, but not one letter's, nor O'Brien's, #1438.)
  assert.deepEqual(nameKeys("Musée d'Orsay"), ["musee dorsay", "dorsay", "orsay"]);
  assert.deepEqual(nameKeys("Place de l’Hôtel de Ville").slice(-1), ["hotel de ville"]);
  for (const [name, n] of [["Tim Horton's", 2], ["O'Brien", 1], ["Navoiy ko'chasi", 2], ["Côte d'Or", 3], ["'Quoted' Name", 2]]) assert.equal(nameKeys(name).length, n, name);
});

test("names: built in blocks and pages, every row found again", async () => {
  const index = indexOf(out);
  assert.equal(index.format, "names-11");
  assert.equal(index.cells, true);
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
  assert.deepEqual(await sug("td"), [["TD", undefined]]); // two letters
  assert.deepEqual(await sug("t"), []); // one: not yet
  assert.deepEqual(suggestionLines(nameSuggestions(await search.like("egg f", { bbox, near }), "egg f")).map((l) => l.name), ["Break (Egg Fountain)"]);
  assert.deepEqual(await search.like("egg", { bbox: [-79.5, 43.6, -79.3, 43.8], near: [-79.4, 43.7] }), []); // not in Toronto
  // A place with a size, in a small box round it (only its square's middle need be in it).
  const small = [-80.5315, 43.4655, -80.5305, 43.4665];
  assert.deepEqual(nameSuggestions(await search.like("waterloo p", { bbox: small, near }), "waterloo p").map((c) => c.label), ["Waterloo Park"]);
  assert.equal((await search.named("waterloo park", { bbox: small })).length, 1);
});

test("names: a name to pin, and one only part of a longer name", async () => {
  const { pin } = pinsForName(await search.named("egg fountain", { bbox }), "egg fountain");
  assert.deepEqual([pin.label, pin.lng, pin.lat], ["Break", ...grid(-80.5433, 43.4717).map((v) => Math.round(v * 1e6) / 1e6)]); // (a pin's, to 6 decimals)
  assert.equal((await search.named("egg", { bbox })).length, 2); // a word of it (and of the route below)
  assert.equal((await search.named("eg", { bbox })).length, 0); // not part of a word
  // A route: found by its name ("show the egg fountain express"), but no pin.
  const route = await search.named("egg fountain express", { bbox });
  assert.deepEqual(route.map((f) => f.properties), [{ name: "Egg Fountain Express", type: "route", route: "bus" }]);
  assert.deepEqual(pinsForName(route, "egg fountain express"), { pin: null, choices: [] });
});

test("names: a place's outline and its point are one place; an address tells places of a name apart", async () => {
  const { pin, choices } = pinsForName(await search.named("casa loma", { bbox }), "casa loma");
  assert.equal(pin?.label, "Casa Loma", JSON.stringify(choices));
  assert.deepEqual(nameSuggestions(await search.like("casa l", { bbox, near }), "casa l").map((c) => c.offer).sort(), ["Casa Loma", "Casa Loma, 1 Austin Terrace"]);
});

test("names: addresses by number and the street's start", async () => {
  const at = async (number, street) => addressMatches(await search.addresses(number, street, { bbox }), { number, street }).map((p) => p.label);
  assert.deepEqual(await at("35", "dekay"), ["35 Dekay Street"]);
  assert.deepEqual(await at("35", "Dekay St"), ["35 Dekay Street"]);
  // (A range, 54-56: its ends, not what's between, #1019.)
  assert.deepEqual(await at("56", "queen street n"), ["56 Queen Street North"]);
  assert.deepEqual(await at("55", "queen street n"), []);
  assert.deepEqual(await at("36", "dekay"), []);
  // (A box too big to look in.)
  assert.equal(await search.addresses("35", "dekay", { bbox: [-95.2, 41.7, -74.3, 56.9] }), null);
  assert.equal(cellOf([-80.54, 43.47]), "70/93");
});

test("names: an address by a later word of its street, once sent; and none typed while there's much to read", async () => {
  const at = (id, number, street) => ({ t: "n", id, tags: { "addr:housenumber": number, "addr:street": street }, p: [-80.5 + (id % 1000) * 1e-5, 43.45 + Math.floor(id / 1000) * 1e-5] });
  const names = "ab cd ef gh ij kl mn op qr uv wx yz".split(" ");
  // (Streets of made-up names: enough of them that all the "rue …" are over TYPED_BYTES.)
  let seed = 1;
  const word = () => { let w = ""; for (let i = 0; i < 4; i++) w += names[(seed = (seed * 48271) % 2147483647) % names.length]; return w; };
  const s = nameSearch("https://x.test/names", { fetch: fileFetch(sidecar([at(1, "35", "Rue de Rivoli"), ...Array.from({ length: 30000 }, (_, i) => at(i + 2, String((seed = (seed * 48271) % 2147483647) % 997), `Rue ${word()} ${word()}`))])) });
  const found = async (street, typing) => (await s.addresses("35", street, { bbox, typing })).filter((f) => f.properties["addr:street"] === "Rue de Rivoli").length;
  assert.deepEqual([await found("rivoli"), await found("rue de rivoli")], [1, 1]);
  assert.deepEqual([await found("rue", true), await found("rue de", true), await found("rivoli", true)], [0, 1, 0]);
});

test("names: a table in parts, no block split across two", () => {
  const { tables } = indexOf(out);
  const parts = tables.names.parts;
  assert.ok(parts.length > 2, JSON.stringify(parts));
  parts.forEach((p, i) => i && assert.ok(readFileSync(join(out, parts[i - 1].file)).length === p.start - parts[i - 1].start && p.start - parts[i - 1].start <= 100000));
});

test("names: a search's plan says what it would read, and none of what's read already", async () => {
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(out) });
  const before = await ix.plan("names", "street 1");
  assert.ok(before.blocks > 2 && before.bytes > 0);
  assert.equal(before.fresh, before.bytes);
  await ix.search("names", "street 1", { maxBlocks: Infinity });
  const after = await ix.plan("names", "street 1");
  assert.equal(after.bytes, before.bytes);
  assert.equal(after.fresh, 0);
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
  const rows = (o) => indexOf(o).tables.names.rows;
  assert.equal(rows(sidecar(RECORDS.slice(0, 3), { BBOX: "-81,43,-80,44" })), rows(sidecar(RECORDS.slice(0, 3))));
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { BBOX: "-79,43,-78,44" }), /no tiles in BBOX/);
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { BBOX: "-81,43" }), /want west,south,east,north/);
});

test("names: a tile, its poi in pieces, gives what the same poi in one chunk does", () => {
  assert.equal(rowsOf(sidecar(RECORDS, {}, { pieces: 3 })), rowsOf(sidecar(RECORDS)));
});

test("names: of two alike rows from two tiles, the same one is kept whichever tile is read first", () => {
  // The same address 10 m apart: one row is kept, and not by which tile came first.
  const a = [pt(91001, -80.5201, 43.4701, { "addr:housenumber": "27", "addr:street": "Kent Avenue" })];
  const b = [pt(91002, -80.5202, 43.4702, { "addr:housenumber": "27", "addr:street": "Kent Avenue" })];
  assert.equal(allOf(sidecar(a, {}, { tiles: [b] })), allOf(sidecar(b, {}, { tiles: [a] })));
});

test("names: of a line's pieces from two tiles, the same one stands for it whichever tile is read first", () => {
  // Two pieces of a street, as far from the middle of the two: one is its row, not by which tile came first.
  const a = [{ t: "w", id: 92001, tags: { highway: "residential", name: "Kent Avenue" }, g: { type: "LineString", coordinates: [[-80.52, 43.47], [-80.51, 43.47]] } }];
  const b = [{ t: "w", id: 92002, tags: { highway: "residential", name: "Kent Avenue" }, g: { type: "LineString", coordinates: [[-80.52, 43.471], [-80.51, 43.471]] } }];
  assert.equal(rowsOf(sidecar(a, {}, { tiles: [b] })), rowsOf(sidecar(b, {}, { tiles: [a] })));
});

// A build's index.json, its tables as names-5's (each part's file and start; its lists'
// entries, [first key, offset, length]).
const indexOf = (dir) => namesTables(JSON.parse(readFileSync(join(dir, "index.json"), "utf8")));
// A table's bytes at an offset, from the part that holds them.
const bytesAt = (dir, t, [, offset, length]) => {
  const part = t.parts.findLast((p) => p.start <= offset);
  return readFileSync(join(dir, part.file)).subarray(offset - part.start, offset - part.start + length);
};
// A table's blocks as written (their text, from their columns): [first key, text, its part], down its lists, each with its part's dictionary.
const blocksWritten = (dir, table) => {
  const t = indexOf(dir).tables[table];
  let list = t.pages;
  for (let l = 0; l < t.levels; l++) list = list.flatMap((e) => entriesOf(JSON.parse(unpackSync(bytesAt(dir, t, e)))));
  return list.map((b) => {
    const part = t.parts.findLast((p) => p.start <= b[1]);
    const dictionary = part.dict ? unpackSync(bytesAt(dir, t, [null, ...part.dict])) : undefined;
    return [b[0], blockText(zstdDecompressSync(bytesAt(dir, t, b), dictionary ? { dictionary } : {})), part];
  });
};
// A table's rows as written, all its blocks' text.
const written = (dir, table) => blocksWritten(dir, table).map((b) => b[1]).join("\n");

test("names: rows written short, read back whole: kinds as numbers, places from their cell, addresses from their key", async () => {
  const index = indexOf(out);
  assert.ok(index.kinds.includes("amenity=cafe") && index.kinds.includes("amenity=library"), "kinds get numbers");
  const names = written(out, "names"), local = written(out, "local"), addr = written(out, "addresses");
  assert.ok(!names.includes("amenity=cafe") && !names.includes("amenity=library"));
  const [lib] = await search.like("dana p", { bbox, near });
  assert.deepEqual([lib.properties.amenity, lib.geometry.coordinates], ["library", grid(-80.542, 43.4699)]);
  const libX = String(cell(-80.542, 43.4699)[0]);
  assert.ok(!local.includes(libX) && names.includes(libX), "a local row's place is from its cell's corner");
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(out) });
  const { likeliest } = await import("../js/goblin/names.js");
  const row = (await likeliest(ix, [`8/${cellOf([-80.542, 43.4699], 8)}`], "dan")).find((r) => r.name === "Dana Porter Library"); // (the tiers table's)
  assert.deepEqual([row.x, row.y, row.kind], [...e7(-80.542, 43.4699).map(String), "amenity=library"]);
  const { addressesOf } = await import("../js/goblin/names.js");
  const on = async (street) => (await ix.search("addresses", "")).rows.filter((r) => r.key.split("|")[1].startsWith(street)).flatMap((r) => addressesOf(r, ix.cells));
  const [dekay] = await on("dekay"), queen = (await on("queen")).find((r) => r.number.includes("56"));
  assert.deepEqual([dekay.number, dekay.street, dekay.city], ["35", "Dekay Street", "Kitchener"]);
  assert.deepEqual([queen.number, queen.street], ["54-56", "Queen Street North"]); // a range: its number as tagged
  assert.equal((await on("queen")).filter((r) => r.number === "54-56").length, 1); // (once, not under each of its numbers)
  assert.ok(!addr.includes("Dekay Street") && addr.includes("54-56"));
});

test("names: kinds' numbers are the same whatever a build has, and a kind with none reads back (#1072)", async () => {
  const { openNames } = await import("../js/goblin/names.js");
  const place = (id, name, amenity) => ({ t: "n", id, tags: { name, amenity, "addr:housenumber": String(id), "addr:street": "Main Street" }, p: [-80.5 + id * 1e-3, 43.45] });
  const build = (kinds) => sidecar(kinds.map((k, i) => place(i + 1, `Place ${"abcdef"[i]}`, k)));
  // More cafés than bars, then more bars than cafés (one café now a bar).
  const a = build(["cafe", "cafe", "bar", "quokka_sanctuary"]), b = build(["cafe", "bar", "bar", "quokka_sanctuary"]);
  for (const list of ["kinds", "addrkinds"]) {
    assert.deepEqual(indexOf(a)[list], indexOf(b)[list], list);
    assert.equal(new Set(indexOf(a)[list]).size, indexOf(a)[list].length, `${list}: each once`);
    assert.ok(indexOf(a)[list].every((k) => /^[^=\t]+=[^\t]+$/.test(k)), `${list}: key=value (a number has no "=")`);
    assert.ok(!indexOf(a)[list].includes("amenity=quokka_sanctuary"));
  }
  for (const [table, key] of [["names", "place"], ["addresses", ""]]) {
    assert.ok(written(a, table).includes("amenity=quokka_sanctuary") && !written(a, table).includes("amenity=cafe"), table);
    const ix = await openNames("https://x.test/names", { fetch: fileFetch(a) });
    const { rows } = await ix.search(table, key);
    // (An addresses row's: one for all its numbers, or each one's, a number in addrkinds.)
    const kinds = rows.flatMap((r) => (key ? [r.kind] : r.kinds.split("\x01").map((k) => (k.includes("=") ? k : ix.index.addrkinds[parseInt(k, 36)]))));
    assert.deepEqual([...new Set(kinds)].sort(), ["amenity=bar", "amenity=cafe", "amenity=quokka_sanctuary"], table);
  }
});

test("names: a names row says which tag its name is from, and its thing's id; the other tables, neither (#564)", async () => {
  const { openNames, osmOf, NAME_TAGS } = await import("../js/goblin/names.js");
  const ix = await openNames("https://x.test/names", { fetch: fileFetch(out) });
  assert.equal(ix.index.tables.names.ids, true);
  const td = (await ix.search("names", "td")).rows.filter((r) => r.name === "TD");
  const by = Object.fromEntries(td.map((r) => [r.also || r.name, [NAME_TAGS[+r.tag], osmOf(r.osm)]]));
  assert.deepEqual(by, { TD: ["name", "n90003"], "TD Canada Trust": ["alt_name", "n90003"] });
  // (Written in base 36; pins' tables as they were.)
  const id = (90003).toString(36);
  assert.ok(written(out, "names").includes(`\t1\tn${id}`));
  for (const t of ["local", "tiers"]) assert.ok(!written(out, t).includes(`n${id}`), t);
  assert.equal(ix.index.tables.local.ids, undefined);
});

// Lines, and a word on very many names, in lists of lists (PAGE=4).
const line = (id, name, tags, coords) => ({ t: "w", id, tags: { name, ...tags }, g: { type: "LineString", coordinates: coords } });
const MORE = [
  // A road in four 400 m ways end to end, the same name 20 km on, a river in two, a canal of
  // ten 1 km ways (a row each 2 km or so, for a search in a box it crosses).
  ...[0, 1, 2, 3].map((i) => line(200 + i, "Quarry Road", { highway: "tertiary" }, [[-80.519 + i * 0.004, 43.45], [-80.515 + i * 0.004, 43.45]])),
  line(204, "Quarry Road", { highway: "tertiary" }, [[-80.25, 43.45], [-80.24, 43.45]]),
  line(205, "Grand River", { waterway: "river" }, [[-80.43, 43.442], [-80.43, 43.446]]),
  line(206, "Grand River", { waterway: "river" }, [[-80.43, 43.446], [-80.431, 43.452]]),
  ...Array.from({ length: 10 }, (_, i) => line(210 + i, "Long Canal", { waterway: "canal" }, [[-80.6, 43.40 + i * 0.01], [-80.6, 43.41 + i * 0.01]])),
  pt(207, -80.45, 43.46, { natural: "water", name: "Creek" }), // just the word
  // "creek" the later word of more names than a search reads.
  ...Array.from({ length: 36000 }, (_, i) => pt(300000 + i, -80.6 + (i % 200) * 0.001, 43.4 + Math.floor(i / 200) * 0.0005, { leisure: "pitch", name: `Field ${i} Creek` })),
];
const more = sidecar(MORE, { PAGE: "4" });
const moreSearch = nameSearch("https://x.test/names", { fetch: fileFetch(more) });

test("names: a line's pieces side by side are one place; the same name far off, another", async () => {
  const at = (n) => moreSearch.named(n, {});
  assert.equal((await at("quarry road")).length, 2);
  assert.equal((await at("grand river")).length, 1);
  const canal = (await at("long canal")).length;
  assert.ok(canal >= 3 && canal <= 6, `${canal} rows for a 10 km canal`);
  assert.ok((await moreSearch.named("long canal", { bbox: [-80.61, 43.44, -80.59, 43.48] })).length >= 1); // a town-sized box it crosses, 4-8 km along
});

test("names: a later word on more names than a search reads isn't a key; a name of just it, or starting so, still is", async () => {
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(more) });
  assert.deepEqual((await ix.search("names", "creek", { maxBlocks: 1e6 })).rows.map((r) => r.name), ["Creek"]);
  assert.deepEqual((await moreSearch.named("field 123 creek", {})).map((f) => f.properties.name), ["Field 123 Creek"]);
});

test("names: lists of lists of blocks, when there are more than a list holds", async () => {
  const { tables } = indexOf(more);
  assert.ok(tables.names.levels > 2 && tables.names.pages.length <= 4, JSON.stringify([tables.names.levels, tables.names.pages.length]));
  assert.equal((await moreSearch.named("field 35999 creek", {})).length, 1);
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(more) });
  assert.equal((await ix.search("names", "field 1", { maxBlocks: 1e6 })).rows.length, 1 + 10 + 100 + 1000 + 10000);
});

test("names: reads asked for together, near in a file, made as one; a block searched again isn't decoded again", async () => {
  const { openNames } = await import("../js/goblin/names.js");
  const open = () => openNames("https://x.test/names", { fetch: fileFetch(out) });
  const [a, b] = ["street 15", "street 17"]; // their blocks in one file
  const one = await open();
  await one.search("names", a, { maxBlocks: 1e6 });
  await one.search("names", b, { maxBlocks: 1e6 });
  const both = await open();
  const [ra, rb] = await Promise.all([a, b].map((p) => both.search("names", p, { maxBlocks: 1e6 })));
  assert.deepEqual([ra.rows.length, rb.rows.length], [1111, 1111]);
  assert.ok(both.traffic.requests < one.traffic.requests, `${both.traffic.requests} requests together, ${one.traffic.requests} one after the other`);
  // Typing on searches the same blocks again: kept as rows, not decoded each time.
  const t0 = performance.now();
  await one.search("names", "street 1", { maxBlocks: 1e6 });
  const first = performance.now() - t0, t1 = performance.now();
  for (let i = 0; i < 10; i++) await one.search("names", "street 1", { maxBlocks: 1e6 });
  const again = (performance.now() - t1) / 10;
  assert.ok(again < first / 2, `${again.toFixed(1)} ms a search again, ${first.toFixed(1)} ms the first`);
  // (The rows a search gives are its own: changing them changes no other search's.)
  const [r] = (await one.search("names", a)).rows;
  r.name = "changed";
  assert.notEqual((await one.search("names", a)).rows[0].name, "changed");
});

test("names: a read that fails is read again when next asked: a list's, a block's", async () => {
  let down = true; // every read of the index's files fails, then none does
  const flaky = async (url, opts) => (down && opts?.headers?.Range ? new Response("", { status: 503 }) : fileFetch(more)(url, opts));
  const s = nameSearch("https://x.test/names", { fetch: flaky });
  await assert.rejects(s.named("field 123 creek", {}));
  down = false;
  assert.deepEqual((await s.named("field 123 creek", {})).map((f) => f.properties.name), ["Field 123 Creek"]);
});

test("zstd: a frame decoded with and without a dictionary; one that doesn't say its size, refused so", async () => {
  const { zstdDecoder } = await import("../js/goblin/zstd.js");
  const { zstdCompressSync, zstdCompress } = await import("node:zlib");
  const z = await zstdDecoder(readFileSync(new URL("../js/goblin/zstddec.wasm", import.meta.url)));
  const text = Buffer.from("35\tDekay Street\tKitchener\n".repeat(50)), dictionary = Buffer.from("Dekay Street\tKitchener\n".repeat(40));
  assert.equal(Buffer.from(z.decode(zstdCompressSync(text))).toString(), text.toString());
  assert.equal(Buffer.from(z.decode(zstdCompressSync(text, { dictionary }), z.dictionary(dictionary))).toString(), text.toString());
  const unsized = await new Promise((ok, no) => zstdCompress(text, (e, b) => (e ? no(e) : ok(b))));
  assert.throws(() => z.decode(unsized), /not a frame of known size/);
});

test("names: no dictionaries: every block a zstd frame of its own", async () => {
  const { tables } = indexOf(out);
  for (const t of Object.values(tables)) assert.ok(t.parts.every((p) => !p.dict), JSON.stringify(t.parts));
  assert.ok(written(out, "names").includes("Street 12"));
});

// A build written again as an older one (names-5) wrote it: each table in one part, its
// lists' entries [first key, offset, length], and the names table's blocks with a
// dictionary, first in its part.
const asOlder = (dir) => {
  const copy = mkdtempSync(join(tmpdir(), "names-5-"));
  const index = indexOf(dir);
  for (const [name, t] of Object.entries(index.tables)) {
    const blocks = blocksWritten(dir, name), dictionary = name === "names" ? Buffer.from(blocks.slice(0, 20).map((b) => b[1]).join("\n")) : null;
    const bufs = dictionary ? [zstdCompressSync(dictionary)] : [];
    let at = dictionary ? bufs[0].length : 0;
    const put = (buf) => { bufs.push(buf); at += buf.length; return [at - buf.length, buf.length]; };
    let list = blocks.map(([first, text]) => [first, ...put(zstdCompressSync(Buffer.from(text), dictionary ? { dictionary } : {}))]), levels = 0;
    do {
      const up = [];
      for (let i = 0; i < list.length; i += 128) up.push([list[i][0], ...put(zstdCompressSync(JSON.stringify(list.slice(i, i + 128))))]);
      list = up, levels++;
    } while (list.length > 128);
    writeFileSync(join(copy, `${name}.bin`), Buffer.concat(bufs));
    index.tables[name] = { parts: [{ file: `${name}.bin`, start: 0, ...(dictionary ? { dict: [0, bufs[0].length] } : {}) }], rows: t.rows, levels, pages: list };
  }
  writeFileSync(join(copy, "index.json"), JSON.stringify({ ...index, format: "names-5" }));
  return copy;
};

test("names: an older build (names-5: parts named, lists with every offset, a dictionary), still read", async () => {
  const old = nameSearch("https://x.test/names", { fetch: fileFetch(asOlder(out)) });
  const names = (fs) => fs.map((f) => f.properties.name);
  for (const q of ["street 1", "street 12345", "tim hortons"]) {
    const got = names(await old.named(q, { bbox: [-82, 43, -80, 45] }));
    assert.ok(got.length, q);
    assert.deepEqual(got, names(await search.named(q, { bbox: [-82, 43, -80, 45] })), q);
  }
  assert.deepEqual(names(await old.like("dana p", { bbox, near })), names(await search.like("dana p", { bbox, near })));
});

// Two areas, cut at -80.5 (Matter of Taste is on the line: in the east one), and the same
// places as one area: a box across the cut finds what the one area does.
const AREA_RECORDS = [...RECORDS.slice(0, 9), ...RECORDS.slice(9, 3009).filter((_, i) => i % 10 === 0)];
const areasFile = join(mkdtempSync(join(tmpdir(), "names-areas-")), "areas.json");
writeFileSync(areasFile, JSON.stringify([{ box: [-180, -90, -80.5, 90], features: 1 }, { box: [-80.5, -90, 180, 90], features: 1 }]));
const oneArea = sidecar(AREA_RECORDS), twoAreas = sidecar(AREA_RECORDS, { AREAS: areasFile });

test("names: built area by area, every key starting with its area's, a part's blocks all of one", async () => {
  const index = indexOf(twoAreas);
  assert.deepEqual(index.areas.map((a) => a.id), ["00", "01"]);
  for (const t of ["names", "local", "addresses"]) { // (the tiers' for all areas: area "")
    const of = new Map();
    for (const [first, text, part] of blocksWritten(twoAreas, t)) {
      assert.match(first, /^0[01]~/);
      for (const line of text.split("\n")) assert.ok(line.startsWith("0\t0") || +line.split("\t")[0] >= 3, line); // (each key shares its area's start with the one before, or says it)
      (of.get(part.file) || of.set(part.file, new Set()).get(part.file)).add(first.slice(0, 3));
    }
    for (const [file, ids] of of) assert.equal(ids.size, 1, `${t} ${file}: ${[...ids]}`);
  }
  const one = indexOf(oneArea);
  for (const t of ["names", "addresses", "local"]) assert.equal(index.tables[t].rows, one.tables[t].rows, t); // each row in one area
});

test("names: a box across two areas finds what one area does; a box in one reads just it", async () => {
  const [a, b] = [oneArea, twoAreas].map((o) => nameSearch("https://x.test/names", { fetch: fileFetch(o) }));
  const same = async (f) => assert.deepEqual(JSON.stringify(await f(b)), JSON.stringify(await f(a)));
  const sorted = (fs) => fs.map((f) => JSON.stringify(f)).sort();
  for (const q of ["casa loma", "egg fountain", "matter of taste", "tim hortons"]) await same(async (s) => sorted(await s.named(q, { bbox })));
  for (const q of ["casa l", "egg", "matter", "dana p", "ma"]) await same(async (s) => sorted(await s.like(q, { bbox, near })));
  await same(async (s) => sorted(await s.addresses("35", "dekay", { bbox })));
  assert.equal((await b.named("casa loma", { bbox })).length, 3);
  const ix = await (await import("../js/goblin/names.js")).openNames("https://x.test/names", { fetch: fileFetch(twoAreas) });
  assert.deepEqual(ix.areasFor([-80.55, 43.46, -80.53, 43.48], near), ["00"]);
  assert.deepEqual(ix.areasFor(bbox, [-80.45, 43.45]), ["01", "00"]); // the nearest first
  await assert.rejects(ix.search("names", "casa"), /which area/);
});

test("names: with areas, an areas table: each key of the names table once, with the areas it's in (#1484)", async () => {
  // (A block's lines: the characters a key shares with the one before, the rest, then its fields.)
  const rowsOf = (dir, table) => blocksWritten(dir, table).flatMap(([, text]) => {
    let prev = "";
    return text.split("\n").map((line) => {
      const [shared, rest, ...fields] = line.split("\t");
      prev = prev.slice(0, +shared) + rest;
      return [prev, ...fields];
    });
  });
  assert.equal(indexOf(oneArea).tables.areas, undefined); // (one area: nothing to choose between)
  const want = new Map();
  for (const [key] of rowsOf(twoAreas, "names")) {
    const [area, own] = [+key.slice(0, 2), key.slice(3)];
    want.set(own, (want.get(own) || 0) | (1 << area));
  }
  const got = rowsOf(twoAreas, "areas");
  assert.equal(indexOf(twoAreas).tables.areas.rows, want.size);
  assert.deepEqual(new Map(got.map(([k, mask]) => [k, parseInt(mask, 16)])), want);
  const mask = new Map(got);
  assert.deepEqual([mask.get("casa loma"), mask.get("egg fountain")], ["3", "1"]); // (in both areas; in the west one)
});

test("names: AREAS_ONLY builds just those areas; a bad AREAS fails the build", async () => {
  const east = sidecar(AREA_RECORDS, { AREAS: areasFile, AREAS_ONLY: "1" });
  const index = indexOf(east);
  assert.deepEqual(index.areas, [{ id: "01", box: [-80.5, -90, 180, 90] }]);
  const s = nameSearch("https://x.test/names", { fetch: fileFetch(east) });
  assert.deepEqual((await s.named("casa loma", { bbox })).map((f) => f.geometry.coordinates), [grid(-80.45, 43.41)]); // the castle, east of the cut
  assert.deepEqual((await s.named("egg fountain", { bbox })).filter((f) => f.properties.type !== "route"), []); // (the route is on the cut)
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { AREAS: areasFile, AREAS_ONLY: "2" }), /AREAS_ONLY=2/);
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { AREAS_ONLY: "0" }), /AREAS_ONLY=0/);
  const bad = join(mkdtempSync(join(tmpdir(), "names-areas-")), "areas.json");
  writeFileSync(bad, JSON.stringify([{ box: [-180, -90] }]));
  assert.throws(() => sidecar(RECORDS.slice(0, 3), { AREAS: bad }), /want a list/);
});

test("names: a route is found in a box it crosses, far from its middle (#406)", async () => {
  // A 40 km bus route, one piece: the middle of its box is at -80.6.
  const route = { t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Express" }, g: { type: "MultiLineString", coordinates: [[[-80.8, 43.45], [-80.4, 43.45]]] } };
  const s = nameSearch("https://x.test/names", { fetch: fileFetch(sidecar([route])) });
  const near = (await s.named("long express", { bbox: [-80.45, 43.4, -80.42, 43.5] })).map((f) => f.properties);
  assert.ok(near.length, "found");
  for (const p of near) assert.deepEqual(p, { name: "Long Express", type: "route", route: "bus" }); // (a row per ~2 km square)
  assert.deepEqual(await s.named("long express", { bbox: [-80.45, 43.5, -80.42, 43.6] }), []); // (not a box it misses)
});

test("names: CROSSINGS's points, a pair of streets a row each way round, found by either's start (#350, #575)", async () => {
  const { xFromLon, yFromLat } = await import("../js/gob/mercator.js");
  const { openNames } = await import("../js/goblin/names.js");
  const at = (lng, lat, ...names) => [xFromLon(lng), yFromLat(lat), ...names].join("\t");
  const file = join(mkdtempSync(join(tmpdir(), "names-cross-")), "crossings.tsv");
  writeFileSync(file, [
    at(-80.5228, 43.4761, "University Avenue West", "King Street North", "University Avenue East"),
    at(-80.5229, 43.4762, "King Street North", "University Avenue West"), // (the same pair ~15 m off: once)
    at(-80.49, 43.45, "King St N", "Queen Street", "king st n"), // (as written, and one key once)
    at(-80.45, 43.41, "University Avenue West", "King Street North"), // (the same pair far off: again)
  ].join("\n") + "\n");
  const out = sidecar(RECORDS, { CROSSINGS: file });
  const n = await openNames("https://x.test/names", { fetch: fileFetch(out) });
  const { rows } = await n.search("cross", "king street north|university avenue w");
  assert.deepEqual(rows.map((r) => [r.key, r.a, r.b, +r.x, +r.y]), [
    ["king street north|university avenue west", "King Street North", "University Avenue West", ...e7(-80.45, 43.41)],
    ["king street north|university avenue west", "King Street North", "University Avenue West", ...e7(-80.5228, 43.4761)],
  ]);
  assert.deepEqual((await n.search("cross", "")).rows.map((r) => r.key), [
    "king st n|queen street",
    "king street north|university avenue east",
    "king street north|university avenue west",
    "king street north|university avenue west",
    "queen street|king st n",
    "university avenue east|king street north",
    "university avenue east|university avenue west",
    "university avenue west|king street north",
    "university avenue west|king street north",
    "university avenue west|university avenue east",
  ]);
  assert.equal((await n.search("cross", "king st n|")).rows[0].a, "King St N");
  assert.deepEqual((await n.search("cross", "queen street|")).rows.map((r) => [r.a, r.b]), [["Queen Street", "King St N"]]);
  assert.equal(n.index.tables.cross.both, true);
  // (No CROSSINGS: no cross table.)
  assert.equal(JSON.parse(readFileSync(join(sidecar(RECORDS), "index.json"), "utf8")).tables.cross, undefined);
});

test("names: where two streets meet, by the words said, either way round; the most said whole, to pin (#350)", async () => {
  const { xFromLon, yFromLat } = await import("../js/gob/mercator.js");
  const at = (lng, lat, ...names) => [xFromLon(lng), yFromLat(lat), ...names].join("\t");
  const file = join(mkdtempSync(join(tmpdir(), "names-cross-")), "crossings.tsv");
  writeFileSync(file, [
    at(-80.5228, 43.4761, "King Street North", "University Avenue East", "University Avenue West"),
    at(-80.49, 43.45, "King Street East", "Queen Street North"),
    at(-80.48, 43.44, "Kingston Crescent", "Queenston Drive"),
    at(-80.47, 43.43, "Kingsway Drive", "King Street East"),
  ].join("\n") + "\n");
  const ns = nameSearch("https://x.test/names", { fetch: fileFetch(sidecar(RECORDS, { CROSSINGS: file })) });
  const box = [-80.6, 43.4, -80.4, 43.5];
  const names = async (a, b, o = {}) => (await ns.crossings(a, b, { bbox: box, ...o })).map((f) => f.properties.name).sort();
  assert.deepEqual(await names("king", "university"), ["King Street North & University Avenue East"]);
  assert.deepEqual(await names("university", "king st n"), ["University Avenue East & King Street North"]);
  assert.deepEqual(await names("king st n", "univ ave w"), ["King Street North & University Avenue West"]);
  assert.deepEqual(await names("king", "queen"), ["King Street East & Queen Street North", "Kingston Crescent & Queenston Drive"]);
  assert.deepEqual(await names("king", "queen", { best: true }), ["King Street East & Queen Street North"]);
  // One's first word starting the other's: either can be first in the row.
  assert.deepEqual(await names("kingsway", "king"), ["Kingsway Drive & King Street East"]);
  assert.deepEqual(await names("king", "kingsway"), ["King Street East & Kingsway Drive"]);
  assert.deepEqual(await names("king", "weber"), []);
  // The second short of two letters: those whose row has the first's first ("pin king and").
  assert.deepEqual(await names("king", ""), ["King Street East & Kingsway Drive", "King Street East & Queen Street North", "King Street North & University Avenue East", "Kingston Crescent & Queenston Drive"]);
  assert.deepEqual(await names("king", "q"), ["King Street East & Queen Street North", "Kingston Crescent & Queenston Drive"]);
  // Built both ways round (#575): the second short, every crossing of the first's, even
  // those it's second in ("pin queen and": Queen Street North & King Street East).
  assert.deepEqual(await names("queen", ""), ["Queen Street North & King Street East", "Queenston Drive & Kingston Crescent"]);
  assert.deepEqual(await names("king", "university", { bbox: [-80.5, 43.4, -80.4, 43.5] }), []);
});

// The tiers' z10 and z12 cells are built only where like() reads them (names.rs
// local_overflow): after the local table's search of a cell reads LOCAL_BLOCKS blocks and
// isn't done. So like() must read those zooms of the tiers only then, as names.rs counts.
test("names: the tiers' z10 and z12 cells, as names.rs builds them for like()", async () => {
  const rs = readFileSync(new URL("../tools/goblin-rs/src/names.rs", import.meta.url), "utf8");
  const { LOCAL_BLOCKS } = await import("../js/map/core/namesearch.js");
  const { LOCAL_ZOOM, LOCAL_MAX, TOP_ZOOMS, cellsOf, boxCells } = await import("../js/goblin/names.js");
  assert.equal(+/const LOCAL_BLOCKS: usize = (\d+);/.exec(rs)[1], LOCAL_BLOCKS);
  assert.equal(+/const LOCAL_ZOOM: u32 = (\d+);/.exec(rs)[1], LOCAL_ZOOM);
  // (like()'s top cells finer than z8 are of no more than LOCAL_MAX local cells: read first.)
  assert.deepEqual(TOP_ZOOMS.slice(1), [LOCAL_ZOOM, LOCAL_ZOOM + 2]);
  for (const box of [[-80.6, 43.4, -80.4, 43.5], [-80.9, 43.2, -80.1, 43.7], [-81.5, 43, -79.5, 44], [-79.42, 43.63, -79.35, 43.68]]) {
    const near = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    if (+cellsOf(box, near)[0].split("/")[0] > TOP_ZOOMS[0]) assert.ok(boxCells(box, near, LOCAL_ZOOM).length <= LOCAL_MAX, `${box}: read from the local table first`);
  }
});

test("blocksFor: a search's limit in names-8's blocks, as many characters' worth of an index's own", async () => {
  const { blocksFor } = await import("../js/goblin/names.js");
  const eight = { format: "names-8" }, nine = { format: "names-9", block: 32000 };
  assert.equal(blocksFor(eight, 24), 24);
  assert.equal(blocksFor(nine, 24), 6);
  assert.equal(blocksFor(nine, 256), 64);
  assert.equal(blocksFor(nine, 8), 2);
  assert.equal(blocksFor(nine, 2), 2); // (two at least, if asked for two)
  assert.equal(blocksFor(nine, 1), 1);
  assert.equal(blocksFor(nine, Infinity), Infinity);
});
