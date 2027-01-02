// SPDX-License-Identifier: AGPL-3.0-only
// A region's cut of a build (#592, tools/furfle): what a box or a place needs, read like the
// build, with a query's box cut to the region's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, writeFileSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openGoblin } from "../../js/goblin/index.js";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { searchPlaces } from "../../js/lib/data-places.js";
import { goblin, folderFetch } from "../goblin.helper.mjs";
import { built, cutter, furfle, namesIn } from "./cut.helper.mjs";

const json = (...f) => JSON.parse(readFileSync(join(...f), "utf8"));
const tileOf = (records, z, x, y, tip = 1) => ({ tip, zoom: z, bbox: boxOf(z, x, y), records });
/** Runs with a fresh folder and what's opened in it, all closed after. */
async function within(f) {
  const dir = mkdtempSync(join(tmpdir(), "cut-")), open = [];
  try { await f(dir, async (...a) => { const c = await cutter(...a); open.push(c); return c; }); } finally {
    for (const c of open) c.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
/** The places a cut's own index finds, by their ids. */
const townsOf = (cut) => async (q) => (await searchPlaces(q, { index: "cut/latest.json", fetch: async (url, init) => {
  const file = String(url).replace("cut/", "");
  return folderFetch(join(cut, "places"), "cut").then((f) => f(`cut/${file}`, init));
} })).map((p) => p.osm);

// Parks in two tiles: one in the region, one far from it.
const parks = (id, lon, lat) => Array.from({ length: 200 }, (_, i) => {
  const x = lon + (i % 20) * 0.005, y = lat + Math.floor(i / 20) * 0.005;
  return { t: "w", id: id + i, tags: { leisure: "park", name: `Park ${id + i}` }, p: [x + 0.001, y + 0.001], b: [x, y, x + 0.002, y + 0.002], g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] } };
});
const ids = (fc) => fc.features.map((f) => f.id).sort();

test("cut: a box's answers as the build in it, reads nothing outside it, and cuts a query's box to it", () => within(async (dir, serve) => {
  const near = parks(1, -80.55, 43.35), far = parks(1001, 10.05, 50.05), region = [-80.6, 43.3, -80.4, 43.5];
  const out = await built(dir, [tileOf(near, 8, 70, 93), tileOf(far, 8, 135, 86, 2)]);
  const c = await serve(out, { places: ["r1\tKitchener\t8\tOntario, Canada\t-80.56,43.37,0.16,0.11\t40\t50", "r2\tBerlin\t8\tGermany\t13.09,52.34,0.67,0.34\t60\t65"] });
  const at = join(dir, "cut");
  const { said } = await c.cut(region, at);
  assert.match(said, /: 200 features, 1 tiles, /);
  assert.equal(+/ in (\d+) requests/.exec(said)[1], c.asked.length);
  // (Each request says what's asking: the program, and the commit it's built from.)
  for (const [path, , agent] of c.asked) assert.match(agent, /^furfle-cli 20\d{6}-[0-9a-f]{7,}$/, path);
  // Its places: those in its box alone.
  const pointer = json(at, "places/latest.json");
  assert.match(pointer.url, /^places-[0-9a-f]{12}\.bin$/);
  assert.deepEqual(pointer, { url: pointer.url, source: "osm", timestamp: "t", region });
  const town = townsOf(at);
  assert.deepEqual([await town("kitchener"), await town("berlin")], [["r1"], []]);
  const kept = json(at, "region.json");
  assert.deepEqual(kept.bbox, region);
  assert.deepEqual(kept.files[`places/${pointer.url}`], [[0, statSync(join(at, "places", pointer.url)).size]]);
  const pack = kept.files["tiles.0.pack"].reduce((n, r) => n + r[1], 0);
  assert.ok(pack < statSync(join(out, "tiles.0.pack")).size * 0.75, `${pack} bytes of the tiles kept`);

  const whole = await openGoblin("base", { fetch: await folderFetch(out, "base") });
  // (folderFetch answers a range the cut hasn't with an error, not its holes' zeros.)
  const cut = await openGoblin("base", { fetch: await folderFetch(at, "base") });
  assert.deepEqual(cut.extent, region);
  assert.deepEqual(cut.info.region.bbox, region);
  const park = { filter: (t) => t.leisure === "park" };
  const inside = [-80.56, 43.34, -80.5, 43.37];
  assert.deepEqual(ids(await cut.query({ bbox: inside, ...park })), ids(await whole.query({ bbox: inside, ...park })));
  assert.equal((await cut.query({ bbox: region, ...park })).features.length, near.length);
  // A box that's past the region too: only the region's part.
  assert.deepEqual(ids(await cut.query({ bbox: [-90, 40, 20, 60], ...park })), ids(await whole.query({ bbox: region, ...park })));
  assert.equal((await whole.query({ bbox: [10, 50, 10.2, 50.2], ...park })).features.length, far.length);
  assert.equal((await cut.query({ bbox: [10, 50, 10.2, 50.2], ...park })).features.length, 0);
  assert.deepEqual(ids(await cut.query({ boxes: [inside, [10, 50, 10.2, 50.2]], bbox: [-90, 40, 20, 60], ...park })), ids(await whole.query({ boxes: [inside], bbox: inside, ...park })));
}));

test("cut: its own name index, its towns in the provinces the box meets (not those it misses, which the cut hasn't)", () => within(async (dir, serve) => {
  // A low tile with two provinces (huge shapes): one round the region, one far from it.
  const province = (id, lon, name) => {
    const ring = [];
    for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([lon + 0.6 * Math.cos(a), 43.5 + 0.4 * Math.sin(a)]); }
    ring.push(ring[0]);
    return { t: "r", id, tags: { boundary: "administrative", admin_level: "4", name }, p: [lon, 43.5], b: [lon - 0.6, 43.1, lon + 0.6, 43.9], g: { type: "Polygon", coordinates: [ring] } };
  };
  const rs = [province(1, -80.5, "Near Province"), province(2, -72.5, "Far Province"),
    { t: "n", id: 10, tags: { place: "town", name: "Midton" }, p: [-80.6, 43.5] },
    { t: "n", id: 11, tags: { place: "town", name: "Distantville" }, p: [-72.5, 43.5] },
    ...parks(100, -80.55, 43.45).slice(0, 20)];
  const c = await serve(await built(dir, [tileOf(rs, 4, 4, 5)])), at = join(dir, "cut");
  await c.cut([-80.7, 43.4, -80.4, 43.6], at);
  const ix = await namesIn(join(at, "names"));
  const towns = (await ix.search("towns", "", { area: "", maxBlocks: 1e9 })).rows;
  // (Not Distantville: outside the box, though in a tile it meets.)
  assert.deepEqual(towns.map((t) => [t.name, t.region]), [["Midton", "Near Province"]]);
  const parksFound = (await ix.search("names", "park 10", { maxBlocks: 1e9 })).rows.map((r) => r.name);
  assert.ok(parksFound.includes("Park 100"), parksFound.join(", "));
}));

test("cut: its street crossings, found in its tiles (#1053)", () => within(async (dir, serve) => {
  const way = (id, tags, coordinates) => {
    const [x, y] = [0, 1].map((k) => coordinates.map((c) => c[k])), b = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
    return { t: "w", id, tags, p: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], b, g: { type: "LineString", coordinates } };
  };
  const street = (id, name, line, highway = "residential") => way(id, { highway, name }, line);
  // (A huge one, its shape kept apart from its tile's records.)
  const long = Array.from({ length: 4000 }, (_, i) => [-80.6 + i * 5e-5, 43.45 + 1e-3 * Math.sin(i)]);
  const rs = [
    street(1, "King Street", [[-80.52, 43.5], [-80.51, 43.5], [-80.5, 43.5]]),
    street(2, "Queen Street", [[-80.51, 43.49], [-80.51, 43.5], [-80.51, 43.51]]),
    street(3, "11", [[-80.5, 43.5], [-80.5, 43.51]]),
    street(4, "Long Road", long, "primary"),
    street(5, "Short Lane", [long[2000], [long[2000][0], 43.46]]),
    // Not: a path, a street through another's line at no point of its own, one unnamed.
    street(6, "Mill Path", [[-80.52, 43.5], [-80.52, 43.51]], "footway"),
    street(7, "Bridge Street", [[-80.515, 43.49], [-80.515, 43.51]]),
    way(8, { highway: "residential" }, [[-80.52, 43.5], [-80.52, 43.49]]),
    // Outside the region.
    street(9, "Far Street", [[-72.5, 43.5], [-72.51, 43.5]]),
    street(10, "Further Street", [[-72.5, 43.5], [-72.5, 43.51]]),
  ];
  const c = await serve(await built(dir, [tileOf(rs, 4, 4, 5)])), at = join(dir, "cut");
  await c.cut([-80.7, 43.4, -80.3, 43.6], at);
  const { rows } = await (await namesIn(join(at, "names"))).search("cross", "", { maxBlocks: 1e9 });
  assert.deepEqual(rows.map((r) => `${r.a} / ${r.b}`).sort(), ["11 / King Street", "King Street / 11", "King Street / Queen Street", "Long Road / Short Lane", "Queen Street / King Street", "Short Lane / Long Road"]);
}));

test("cut: names ranked as the build ranked them, from its name index's qrank.bin (#596); as none, of one without", () => within(async (dir, serve) => {
  // Two well-known parks, one in the region and one far off, and QRank for both.
  const rs = [
    { t: "n", id: 1, tags: { leisure: "park", name: "Near Park", wikidata: "Q100" }, p: [-80.5, 43.5] },
    { t: "n", id: 2, tags: { leisure: "park", name: "Far Park", wikidata: "Q200" }, p: [-72.5, 43.5] },
    { t: "n", id: 3, tags: { leisure: "park", name: "Plain Park" }, p: [-80.55, 43.45] },
  ];
  const out = await built(dir, [tileOf(rs, 4, 4, 5)]), names = join(dir, "planet-names"), at = join(dir, "cut");
  writeFileSync(join(dir, "qrank.csv"), "Entity,QRank\nQ100,250000\nQ200,31000000\n");
  goblin(["names", out, names], { env: { ...process.env, QRANK: join(dir, "qrank.csv"), AREAS: "", CROSSINGS: "" }, stdio: "ignore" });
  assert.equal(json(names, "index.json").qrank.entries, 2);
  const rank = async (folder) => (await (await namesIn(folder)).search("names", "near park", { maxBlocks: 1e9 })).rows.map((r) => +r.flags >> 2);
  const region = [-80.7, 43.4, -80.4, 43.6], c = await serve(out, { names });
  await c.cut(region, at);
  // (round(10 × log10(250000)))
  assert.deepEqual([await rank(names), await rank(join(at, "names"))], [[54], [54]]);
  // (Only the region's: Q200 isn't in it.)
  assert.equal(json(at, "names/index.json").qrank.entries, 1);
  assert.ok(c.asked.filter(([f]) => f.endsWith("/qrank.bin")).every(([, range]) => range), "by range");
  const none = await serve(out), bare = join(dir, "bare");
  await none.cut(region, bare);
  assert.deepEqual(await rank(join(bare, "names")), [0]);
}));

// A place's cut: an L whose box has a tile it misses, and an island far off.
test("cut: a place's, the tiles its outline meets, each part's box its own", () => within(async (dir, serve) => {
  const at = { A: [565, 750], B: [566, 750], C: [565, 749], E: [566, 749], F: [1080, 690] }, all = {};
  const tiles = Object.entries(at).map(([k, [x, y]], i) => {
    const [w, s] = boxOf(11, x, y);
    const records = parks(1000 * (i + 1), w + 0.03, s + 0.03).map((f) => ({ ...f, tags: { ...f.tags, name: `${k} park ${f.id}` } }));
    all[k] = records.map((f) => `way/${f.id}`).sort();
    return tileOf(records, 11, x, y, i + 1);
  });
  const out = await built(dir, tiles);
  const L = [[[-80.68, 43.2], [-80.51, 43.2], [-80.51, 43.33], [-80.34, 43.33], [-80.34, 43.44], [-80.68, 43.44], [-80.68, 43.2]]];
  const island = [[[9.85, 50.41], [10.01, 50.41], [10.01, 50.51], [9.85, 50.41]]];
  // (A place index with a town in each part, and one between them.)
  const places = ["r1\tKitchener\t8\tOntario, Canada\t-80.6,43.3,0.06,0.06\t40\t50", "r2\tIsleton\t8\tGermany\t9.9,50.42,0.02,0.02\t60\t65", "r3\tMidway\t8\tFrance\t-1,47,0.1,0.1\t60\t65"];
  const c = await serve(out, { places, outline: { osm: "r1", name: "Ell", geometry: { type: "MultiPolygon", coordinates: [L, island] } } });
  const cutDir = join(dir, "cut"), { said, notes } = await c.cut("r1", cutDir);
  assert.match(said, /: [\d,]+ features, 4 tiles, 1 outlines/, "not B's");
  assert.match(notes, /^Ell \(r1\), to /);
  const town = townsOf(cutDir);
  assert.deepEqual([await town("kitchener"), await town("isleton"), await town("midway")], [["r1"], ["r2"], []]);
  const { region } = json(cutDir, "index.json");
  assert.deepEqual(region.boxes, [[-80.68, 43.2, -80.34, 43.44], [9.85, 50.41, 10.01, 50.51]]);
  assert.deepEqual(region.bbox, [-80.68, 43.2, 10.01, 50.51]);
  assert.deepEqual(region.place, { osm: "r1", name: "Ell" });
  assert.equal(region.tiles.length, 4);
  // (folderFetch: a range the cut hasn't is an error, so B's tile is never read.)
  const cut = await openGoblin("base", { fetch: await folderFetch(cutDir, "base") }), whole = await openGoblin("base", { fetch: await folderFetch(out, "base") });
  const park = { filter: (t) => t.leisure === "park" }, world = [-180, -85, 180, 85];
  // (The island's a triangle: of its box, the parks whose own box is over its long side are not in it.)
  const onIsland = ({ geometry: { coordinates: [[, [e, s]]] } }) => e < 9 || s <= 50.41 + ((e - 9.85) * 0.1) / 0.16;
  const inBoxes = await whole.query({ boxes: region.boxes, bbox: world, ...park });
  const want = ids({ features: inBoxes.features.filter(onIsland) }).filter((id) => !all.B.includes(id));
  assert.ok(want.length < inBoxes.features.length - 50);
  assert.ok(want.length > 400);
  assert.deepEqual(ids(await cut.query({ bbox: world, ...park })), want);
  assert.deepEqual(ids(await cut.query({ bbox: [-80.5, 43.2, -80.34, 43.32], ...park })), [], "B's tile, in the boxes, not the cut");
  assert.deepEqual(ids(await cut.query({ bbox: [0, 0, 5, 5], ...park })), [], "between the parts");
  assert.deepEqual(ids(await cut.query({ bbox: boxOf(11, ...at.F), ...park })), all.F.filter((id) => want.includes(id)));
  // Its name index: of the cut's tiles alone, in either part.
  const ix = await namesIn(join(cutDir, "names"));
  const found = async (q) => (await ix.search("names", q, { maxBlocks: 1e9 })).rows.length;
  assert.ok(await found("f park") > 0 && await found("e park") > 0);
  assert.equal(await found("b park"), 0);
}));

test("cut: a read tried again after a dropped connection, a 503, or a range answered whole; not after a 404", () => within(async (dir, serve) => {
  const out = await built(dir, [tileOf(parks(1, -80.55, 43.35), 8, 70, 93)]), region = [-80.6, 43.3, -80.4, 43.5];
  const bad = [(res) => res.destroy(), (res) => res.writeHead(503).end(), (res) => res.writeHead(200).end("whole")];
  let n = 0;
  const flaky = await serve(out, { answer: (path, range, res) => { const f = path.endsWith("/tiles.0.pack") && bad[n++]; f && f(res); return !!f; } });
  const { notes } = await flaky.cut(region, join(dir, "cut"), "--no-names");
  assert.ok(n > bad.length);
  for (const why of [/HTTP 503; again/, /answered whole, not by range; again/]) assert.match(notes, why);
  assert.equal(notes.match(/again in/g).length, 3);
  const missing = await serve(out, { answer: (path, range, res) => path.endsWith("/tiles.0.pack") && !!res.writeHead(404).end() });
  await assert.rejects(missing.cut(region, join(dir, "none"), "--no-names"), /tiles\.0\.pack: HTTP 404/);
  assert.equal(existsSync(join(dir, "none/region.json")), false, "no cut");
}));

// (As furfle update does it, run while a cut goes: its later steps are furfle again.)
test("cut: goes on when furfle is replaced meanwhile", () => within(async (dir, serve) => {
  const out = await built(dir, [tileOf(parks(1, -80.55, 43.35), 8, 70, 93)]), program = join(dir, "furfle"), newer = join(dir, "newer");
  for (const f of [program, newer]) copyFileSync(furfle(), f);
  const c = await serve(out, { program, answer: () => { if (existsSync(newer)) renameSync(newer, program); } });
  await c.cut([-80.6, 43.3, -80.4, 43.5], join(dir, "cut"));
  assert.equal(existsSync(newer), false);
  // (-- ends the options: what's after is a place and a folder.)
  await c.cut("--", "-80.6,43.3,-80.4,43.5", join(dir, "after"));
  assert.ok(existsSync(join(dir, "after/region.json")));
  assert.ok(existsSync(join(dir, "cut/region.json")));
}));

// A cut stopped part way (here, its files gone after some reads) and run again: it reads
// what it has from the disk, and comes out as one done at once.
test("cut: stopped part way, run again, carries on from what it has", () => within(async (dir, serve) => {
  const tiles = [[565, 750], [566, 750], [565, 749], [566, 749]].map(([x, y], i) => { const [w, s] = boxOf(11, x, y); return tileOf(parks(1000 * (i + 1), w + 0.03, s + 0.03), 11, x, y, i + 1); });
  // (Each tile a file of its own: neighbours in one are read as one.)
  const out = await built(dir, tiles, { part: 1 }), region = [-80.68, 43.2, -80.34, 43.45], once = join(dir, "once"), at = join(dir, "cut");
  let ranges = 0, most = Infinity;
  const c = await serve(out, { answer: (path, range, res) => !!range && path.startsWith("/goblin/planet-1/") && ++ranges > most && !!res.writeHead(404).end() });
  await c.cut(region, once, "--no-names");
  const all = ranges;
  assert.ok(all >= 4, `${all} ranges`);
  // (Gone after half its reads.)
  [ranges, most] = [0, Math.floor(all / 2)];
  await assert.rejects(c.cut(region, at, "--no-names"));
  assert.ok(readFileSync(join(at, ".cut-progress"), "utf8").split("\n").length > 2);
  [ranges, most] = [0, Infinity];
  await c.cut(region, at, "--no-names");
  assert.ok(ranges < all, `${ranges} of ${all} ranges read again`);
  assert.equal(existsSync(join(at, ".cut-progress")), false);
  assert.deepEqual(json(at, "region.json"), json(once, "region.json"));
  for (const f of Object.keys(json(once, "region.json").files)) assert.deepEqual(readFileSync(join(at, f)), readFileSync(join(once, f)), f);
  // And run once more, done: nothing read by range at all.
  ranges = 0;
  await c.cut(region, at, "--no-names");
  assert.equal(ranges, 0);
  // (Not over a cut of another build.)
  writeFileSync(join(out, "index.json"), JSON.stringify({ ...json(out, "index.json"), source: { guid: "h" } }));
  await assert.rejects(c.cut(region, at, "--no-names"), /has a cut of another build/);
}));

// A huge shape whose box meets a cut's but whose coarse outline (#905) doesn't reach it:
// the cut has its outline alone, and says so (region.left); one it's inside, whole.
test("cut: a huge shape that misses the box, its coarse outline alone; one the box is in, whole", () => within(async (dir, serve) => {
  const n = 4000, box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  // A thin lake from corner to corner of the tile, and a round one round the region.
  const side = Array.from({ length: n / 2 }, (_, i) => [-82 + (3 * i) / (n / 2), 42 + (3 * i) / (n / 2) + 0.0001 * Math.sin(i)]);
  const thin = [...side, ...side.map(([x, y]) => [x + 0.01, y]).reverse(), side[0]];
  const round = Array.from({ length: n + 1 }, (_, i) => [-81.75 + 0.2 * Math.cos(((i % n) / n) * 2 * Math.PI), 44.75 + 0.1 * Math.sin(((i % n) / n) * 2 * Math.PI)]);
  const lakes = [
    { t: "w", id: 20, tags: { natural: "water", name: "Thin" }, p: thin[n / 4], b: box(thin), g: { type: "Polygon", coordinates: [thin] } },
    { t: "w", id: 21, tags: { natural: "water", name: "Round" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] } },
  ];
  const out = await built(dir, [tileOf(lakes, 5, 8, 11)]), region = [-81.8, 44.7, -81.7, 44.8], at = join(dir, "cut");
  // (With its name index: built from the cut, past the shape it hasn't.)
  await (await serve(out)).cut(region, at);
  assert.deepEqual(json(at, "index.json").region.left, ["w20"]);
  // (Its bytes are kept here all the same: the cut reads ranges near each other as one, and
  // these are a few kB apart. A planet's are MB.)
  const cut = await openGoblin("base", { fetch: await folderFetch(at, "base") });
  const fc = await cut.query({ bbox: region, filter: (t) => t.natural === "water" });
  const by = Object.fromEntries(fc.features.map((f) => [f.properties.name, f]));
  assert.equal(by.Round.properties["@coarse"], undefined, "the one round it: whole");
  assert.equal(by.Round.geometry.coordinates[0].length, n + 1);
  // (The other, its outline all the cut has: that outline misses the box, so not kept,
  // as the planet's query wouldn't, #955.)
  assert.equal(by.Thin, undefined, "the other: its outline misses the box");
  assert.equal(fc.stats.far, 1);
}));

// A group's huge shape (#901: a treaty's, a collection's), round the region: its outline
// alone, though it reaches the box; a lake as big, whole.
test("cut: a group relation's huge shape, as any other's: whole if it reaches the box, else its coarse outline alone", () => within(async (dir, serve) => {
  const n = 4000, box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  // A thin shape from corner to corner of the tile, and a round one round the region.
  const side = Array.from({ length: n / 2 }, (_, i) => [-82 + (3 * i) / (n / 2), 42 + (3 * i) / (n / 2) + 0.0001 * Math.sin(i)]);
  const thin = [...side, ...side.map(([x, y]) => [x + 0.01, y]).reverse(), side[0]];
  const round = Array.from({ length: n + 1 }, (_, i) => [-81.75 + 0.2 * Math.cos(((i % n) / n) * 2 * Math.PI), 44.75 + 0.1 * Math.sin(((i % n) / n) * 2 * Math.PI)]);
  const lakes = [
    { t: "r", id: 22, tags: { type: "collection", boundary: "political", name: "Cantons" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] }, m: [["w", 21, ""]] },
    { t: "r", id: 23, tags: { type: "superroute", name: "Far" }, p: [-80.5, 43.5], b: box(thin), g: { type: "Polygon", coordinates: [thin] }, m: [["w", 21, ""]] },
    { t: "w", id: 21, tags: { natural: "water", name: "Round" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] } },
  ];
  const out = await built(dir, [tileOf(lakes, 5, 8, 11)]), region = [-81.8, 44.7, -81.7, 44.8], at = join(dir, "cut");
  await (await serve(out)).cut(region, at);
  assert.deepEqual(json(at, "index.json").region.left, ["r23"]);
  const cut = await openGoblin("base", { fetch: await folderFetch(at, "base") });
  const fc = await cut.query({ bbox: region, filter: (t) => t.natural === "water" || ["collection", "superroute"].includes(t.type) });
  const by = Object.fromEntries(fc.features.map((f) => [f.properties.name, f]));
  assert.equal(by.Round.geometry.coordinates[0].length, n + 1, "the lake: whole");
  assert.equal(by.Cantons.geometry.coordinates[0].length, n + 1, "the group: whole too");
}));
