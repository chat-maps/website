// A region's cut of a build (#592, tools/goblin/region.mjs): what a box needs, read like
// the build, with a query's box cut to the region's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { openNames } from "../js/goblin/names.js";
import { cutRegion, cutNames, cutQrank, namesOf, folderFetch, merge, partBoxes, outlineMeets, retrying } from "../tools/goblin/region.mjs";
import { searchPlaces } from "../js/lib/data-places.js";
import { goblin, goblinRs, cellFile } from "./goblin.helper.mjs";

// Parks in two tiles: one in the region, one far from it.
const parks = (id, lon, lat) => Array.from({ length: 200 }, (_, i) => {
  const x = lon + (i % 20) * 0.005, y = lat + Math.floor(i / 20) * 0.005;
  return { t: "w", id: id + i, tags: { leisure: "park", name: `Park ${id + i}` }, p: [x + 0.001, y + 0.001], b: [x, y, x + 0.002, y + 0.002], g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] } };
});
const ids = (fc) => fc.features.map((f) => f.id).sort();

// Files by URL, by range too, as the bucket serves them.
const host = (files, other) => async (url, init) => {
  const body = files[url];
  if (!body) return other(url, init);
  const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
  if (!m) return new Response(body);
  const a = Number(m[1]), part = body.subarray(a, Math.min(Number(m[2]) + 1, body.length));
  return new Response(part, { status: 206, headers: { "content-range": `bytes ${a}-${a + part.length - 1}/${body.length}` } });
};

test("region: merge makes ranges that overlap or touch one", () => {
  assert.deepEqual(merge([[10, 5], [0, 4], [4, 2], [12, 10], [30, 1]]), [[0, 6], [10, 12], [30, 1]]);
});

test("region: a cut answers as the build in its box, reads nothing outside it, and cuts a query's box to it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const near = parks(1, -80.55, 43.35), far = parks(1001, 10.05, 50.05);
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(near)));
    writeFileSync(join(dir, "src/tiles/2.json.gz"), gzipSync(JSON.stringify(far)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [
      { tip: 1, zoom: 12, bbox: [-80.6, 43.3, -80.4, 43.5], features: near.length },
      { tip: 2, zoom: 12, bbox: [10, 50, 10.2, 50.2], features: far.length },
    ] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const region = [-80.6, 43.3, -80.4, 43.5];
    // The place index's pointer, naming its cell file: the cut's index has the places in
    // its box alone.
    const places = host({
      "https://h/places/latest.json": Buffer.from(JSON.stringify({ url: "https://h/places/places-1.bin", cells: "cells-1.bin", source: "osm", timestamp: "t" })),
      "https://h/places/cells-1.bin": cellFile(["r1\tKitchener\t8\tOntario, Canada\t-80.56,43.37,0.16,0.11\t40\t50", "r2\tBerlin\t8\tGermany\t13.09,52.34,0.67,0.34\t60\t65"]),
    }, build);
    const r = await cutRegion("base", region, join(dir, "cut"), { fetch: places, places: "https://h/places/latest.json", boundaries: null });
    const pointer = JSON.parse(readFileSync(join(dir, "cut/places/latest.json")));
    assert.match(pointer.url, /^places-[0-9a-f]{12}\.bin$/);
    assert.deepEqual(pointer, { url: pointer.url, source: "osm", timestamp: "t", region });
    const index = readFileSync(join(dir, "cut/places", pointer.url));
    const inCut = host({ "cut/latest.json": Buffer.from(JSON.stringify({ url: "cut/index.bin" })), "cut/index.bin": index }, () => new Response("", { status: 404 }));
    assert.deepEqual((await searchPlaces("kitchener", { fetch: inCut, index: "cut/latest.json" })).map((p) => p.osm), ["r1"]);
    assert.deepEqual(await searchPlaces("berlin", { fetch: inCut, index: "cut/latest.json" }), []);
    assert.equal(r.tiles, 1);
    const kept = JSON.parse(readFileSync(join(dir, "cut/region.json")));
    assert.deepEqual(kept.bbox, region);
    assert.deepEqual(kept.files[`places/${pointer.url}`], [[0, index.length]]);
    const full = Object.keys(kept.files).filter((f) => !f.startsWith("places/")).reduce((n, f) => n + statSync(join(dir, "out", f)).size, 0);
    assert.ok(r.bytes - index.length < full * 0.75, `${r.bytes} of ${full} bytes kept`);

    const whole = await openGoblin("base", { fetch: build });
    // (folderFetch answers a range the cut hasn't with an error, not its holes' zeros.)
    const cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a cut's own name index, its towns in the provinces the box meets (not those it misses, which the cut hasn't)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-names-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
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
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -71, 45], features: rs.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const region = [-80.7, 43.4, -80.4, 43.6];
    const cut = join(dir, "cut");
    await cutRegion("base", region, cut, { fetch: await folderFetch(join(dir, "out"), "base"), places: null, boundaries: null });
    cutNames(cut, region, { bin: goblinRs() });
    const names = await folderFetch(join(cut, "names"), "names://x");
    const ix = await openNames("names://x", { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : names(u, init)) });
    const towns = (await ix.search("towns", "", { area: "", maxBlocks: 1e9 })).rows;
    // (Distantville, outside the box in a tile it meets, is kept, but not in a province the box misses.)
    assert.deepEqual(towns.map((t) => [t.name, t.region]), [["Midton", "Near Province"], ["Distantville", ""]]);
    const parksFound = (await ix.search("names", "park 10", { maxBlocks: 1e9 })).rows.map((r) => r.name);
    assert.ok(parksFound.includes("Park 100"), parksFound.join(", "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a cut's street crossings, found in its tiles (#1053)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-cross-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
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
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -71, 45], features: rs.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const region = [-80.7, 43.4, -80.3, 43.6], cut = join(dir, "cut");
    await cutRegion("base", region, cut, { fetch: await folderFetch(join(dir, "out"), "base"), places: null, boundaries: null });
    cutNames(cut, region, { bin: goblinRs() });
    const names = await folderFetch(join(cut, "names"), "names://x");
    const ix = await openNames("names://x", { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : names(u, init)) });
    const { rows } = await ix.search("cross", "", { maxBlocks: 1e9 });
    assert.deepEqual(rows.map((r) => `${r.a} / ${r.b}`).sort(), ["11 / King Street", "King Street / 11", "King Street / Queen Street", "Long Road / Short Lane", "Queen Street / King Street", "Short Lane / Long Road"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a cut ranks as the build did, from its name index's qrank.bin (#596), reading only the box's blocks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-qrank-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // Two well-known parks, one in the region and one far off, and QRank for both.
    const rs = [
      { t: "n", id: 1, tags: { leisure: "park", name: "Near Park", wikidata: "Q100" }, p: [-80.5, 43.5] },
      { t: "n", id: 2, tags: { leisure: "park", name: "Far Park", wikidata: "Q200" }, p: [-72.5, 43.5] },
      { t: "n", id: 3, tags: { leisure: "park", name: "Plain Park" }, p: [-80.55, 43.45] },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -71, 45], features: rs.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    writeFileSync(join(dir, "qrank.csv"), "Entity,QRank\nQ100,250000\nQ200,31000000\n");
    goblin(["names", join(dir, "out"), join(dir, "planet-names")], { env: { ...process.env, QRANK: join(dir, "qrank.csv"), AREAS: "", CROSSINGS: "" }, stdio: "ignore" });
    const planet = JSON.parse(readFileSync(join(dir, "planet-names/index.json"), "utf8")).qrank;
    assert.equal(planet.entries, 2);
    // (Only the region's: Q100, as the build ranked it, round(10 × log10(250000)) = 54.)
    const asked = [];
    const names = await folderFetch(join(dir, "planet-names"), "names://p");
    const file = join(dir, "cut-qrank.csv");
    const n = await cutQrank("names://p", [-80.7, 43.4, -80.4, 43.6], file, { fetch: (u, init) => (asked.push(init?.headers?.Range || "whole"), names(u, init)) });
    assert.equal(n, 1);
    assert.equal(readFileSync(file, "utf8").split("\n")[1].split(",")[0], "Q100");
    assert.deepEqual(asked, ["whole", `bytes=0-${planet.blocks[0][3] - 1}`]);
    // A cut's name index with it: Near Park ranked as in the planet's.
    const region = [-80.7, 43.4, -80.4, 43.6], cut = join(dir, "cut");
    await cutRegion("base", region, cut, { fetch: await folderFetch(join(dir, "out"), "base"), places: null, boundaries: null });
    cutNames(cut, region, { bin: goblinRs(), qrank: file });
    const rank = async (folder, base) => {
      const f = await folderFetch(folder, base);
      const ix = await openNames(base, { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : f(u, init)) });
      return (await ix.search("names", "near park", { maxBlocks: 1e9 })).rows.map((r) => +r.flags >> 2);
    };
    assert.deepEqual(await rank(join(cut, "names"), "names://c"), [54]);
    assert.deepEqual(await rank(join(dir, "planet-names"), "names://p"), [54]);
    // (A cut's own index has its ranks too; one built without QRank, none.)
    assert.equal(await cutQrank("names://c", region, join(dir, "x.csv"), { fetch: await folderFetch(join(cut, "names"), "names://c") }), 1);
    goblin(["names", join(dir, "out"), join(dir, "no-qrank")], { env: { ...process.env, QRANK: "none", AREAS: "", CROSSINGS: "" }, stdio: "ignore" });
    assert.equal(await cutQrank("names://n", region, join(dir, "y.csv"), { fetch: await folderFetch(join(dir, "no-qrank"), "names://n") }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a place's outline's boxes, those that overlap made one; whether a box meets it", () => {
  const sq = (w, s, e, n) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]];
  // (Two islands whose boxes overlap, a third that overlaps their one box, and one apart.)
  const g = { type: "MultiPolygon", coordinates: [sq(0, 0, 2, 2), sq(1, 1, 3, 3), sq(2.5, -1, 4, 0.5), sq(10, 10, 11, 11)] };
  assert.deepEqual(partBoxes(g), [[0, -1, 4, 3], [10, 10, 11, 11]]);
  const meets = outlineMeets(g);
  assert.equal(meets([3.5, 2, 3.9, 2.9]), false, "in the boxes, not the outline");
  assert.equal(meets([1.5, 1.5, 1.6, 1.6]), true, "inside it");
  assert.equal(meets([10.5, 9, 12, 10.5]), true, "across its edge");
});

test("region: an outline through its raster says what the exact test does (#1060)", () => {
  // (A ring with a hole, a part over it, a thin one, and a long-edged triangle.)
  const ring = (cx, cy, r, k) => { const p = []; for (let i = 0; i <= k; i++) { const a = (2 * Math.PI * (i % k)) / k; p.push([cx + r * Math.cos(a) * (1 + 0.3 * Math.sin(5 * a)), cy + r * Math.sin(a)]); } return p; };
  const g = { type: "MultiPolygon", coordinates: [[ring(0, 0, 4, 400), ring(0.5, 0, 1.5, 100).reverse()], [ring(0.5, 0, 0.7, 50)], [[[5, -3], [9, -2.99], [9, -2.9], [5, -3]]], [[[-9, 5], [9, 6], [-9, 7], [-9, 5]]]] };
  const fast = outlineMeets(g, { grid: 64 }), exact = outlineMeets(g, { grid: 0 });
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 5000; i++) {
    const d = [0.001, 0.05, 0.5, 3][i % 4], x = -10 + rand() * 20, y = -10 + rand() * 20;
    const b = [x, y, x + d * rand(), y + d * rand()];
    assert.equal(fast(b), exact(b), JSON.stringify(b));
  }
});

// A place's cut (--place): an L whose box has a tile it misses, and an island far off.
test("region: a place's cut, the tiles its outline meets, each part's box its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-place-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const at = { A: [-80.6, 43.3], B: [-80.4, 43.3], C: [-80.6, 43.5], E: [-80.4, 43.5], F: [10, 50] };
    const tiles = [], all = {};
    Object.entries(at).forEach(([k, [x, y]], i) => {
      const fs = parks(1000 * (i + 1), x + 0.05, y + 0.05).map((f) => ({ ...f, tags: { ...f.tags, name: `${k} park ${f.id}` } }));
      all[k] = fs.map((f) => `way/${f.id}`).sort();
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(fs)));
      tiles.push({ tip: i + 1, zoom: 12, bbox: [x, y, x + 0.2, y + 0.2], features: fs.length });
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const L = [[[-80.59, 43.31], [-80.41, 43.31], [-80.41, 43.52], [-80.21, 43.52], [-80.21, 43.69], [-80.59, 43.69], [-80.59, 43.31]]];
    const island = [[[10.05, 50.05], [10.15, 50.05], [10.15, 50.15], [10.05, 50.05]]];
    const outline = { type: "MultiPolygon", coordinates: [L, island] };
    // (A place index with a town in each part, and one between them.)
    const places = host({
      "https://h/places/latest.json": Buffer.from(JSON.stringify({ url: "https://h/places/places-1.bin", cells: "cells-1.bin", source: "osm", timestamp: "t" })),
      "https://h/places/cells-1.bin": cellFile(["r1\tKitchener\t8\tOntario, Canada\t-80.56,43.37,0.16,0.11\t40\t50", "r2\tIsleton\t8\tGermany\t10.06,50.06,0.02,0.02\t60\t65", "r3\tMidway\t8\tFrance\t-1,47,0.1,0.1\t60\t65"]),
    }, build);
    const r = await cutRegion("base", null, join(dir, "cut"), { fetch: places, places: "https://h/places/latest.json", boundaries: null, outline, place: { osm: "r1", name: "Ell" } });
    const pointer = JSON.parse(readFileSync(join(dir, "cut/places/latest.json")));
    const inCut = host({ "cut/latest.json": Buffer.from(JSON.stringify({ url: "cut/index.bin" })), "cut/index.bin": readFileSync(join(dir, "cut/places", pointer.url)) }, () => new Response("", { status: 404 }));
    const town = async (q) => (await searchPlaces(q, { fetch: inCut, index: "cut/latest.json" })).map((p) => p.osm);
    assert.deepEqual([await town("kitchener"), await town("isleton"), await town("midway")], [["r1"], ["r2"], []]);
    assert.equal(r.tiles, 4, "not B's");
    const index = JSON.parse(readFileSync(join(dir, "cut/index.json")));
    assert.deepEqual(index.region.boxes, [[-80.59, 43.31, -80.21, 43.69], [10.05, 50.05, 10.15, 50.15]]);
    assert.deepEqual(index.region.bbox, [-80.59, 43.31, 10.15, 50.15]);
    assert.deepEqual(index.region.place, { osm: "r1", name: "Ell" });
    assert.equal(index.region.tiles.length, 4);
    // (folderFetch: a range the cut hasn't is an error, so B's tile is never read.)
    const cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    const whole = await openGoblin("base", { fetch: build });
    const park = { filter: (t) => t.leisure === "park" };
    const world = [-180, -90, 180, 90];
    const want = ids(await whole.query({ boxes: index.region.boxes, bbox: world, ...park })).filter((id) => !all.B.includes(id));
    assert.ok(want.length > 400);
    assert.deepEqual(ids(await cut.query({ bbox: world, ...park })), want);
    assert.deepEqual(ids(await cut.query({ bbox: [-80.39, 43.31, -80.21, 43.49], ...park })), [], "B's tile, in the boxes, not the cut");
    assert.deepEqual(ids(await cut.query({ bbox: [0, 0, 5, 5], ...park })), [], "between the parts");
    assert.deepEqual(ids(await cut.query({ bbox: [10, 50, 10.2, 50.2], ...park })), all.F.filter((id) => want.includes(id)));
    // Its name index: of the cut's tiles alone, in either part.
    cutNames(join(dir, "cut"), index.region.boxes, { bin: goblinRs() });
    const names = await folderFetch(join(dir, "cut", "names"), "names://x");
    const ix = await openNames("names://x", { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : names(u, init)) });
    const found = async (q) => (await ix.search("names", q, { maxBlocks: 1e9 })).rows.map((x) => x.name);
    assert.ok((await found("f park")).length > 0);
    assert.ok((await found("e park")).length > 0);
    assert.deepEqual(await found("b park"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a fetch retried after a dropped connection, a 5xx, or a range answered whole; not after a 404", async () => {
  const quiet = { wait: () => 0, log: () => {} };
  let n = 0;
  const flaky = retrying(async () => { n++; if (n === 1) throw new TypeError("fetch failed"); if (n === 2) return new Response("", { status: 503 }); if (n === 3) return new Response("whole"); return new Response("part", { status: 206 }); }, quiet);
  assert.equal(await (await flaky("u", { headers: { Range: "bytes=0-3" } })).text(), "part");
  assert.equal(n, 4);
  let m = 0;
  const missing = retrying(async () => { m++; return new Response("", { status: 404 }); }, quiet);
  assert.equal((await missing("u")).status, 404);
  assert.equal(m, 1);
  await assert.rejects(retrying(async () => { throw new TypeError("fetch failed"); }, { ...quiet, tries: 3 })("u"), /3 times/);
});

test("region: a read that stalls, before its headers or in its body, is given up after its idle time and tried again", async () => {
  const quiet = { wait: () => 0, log: () => {}, idle: 50 };
  let n = 0;
  const stalls = retrying(async (u, init) => {
    n++;
    if (n === 1) return new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason)));
    if (n === 2) return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); } }), { status: 206 });
    return new Response(new ReadableStream({ async start(c) { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 30)); c.enqueue(new Uint8Array([i])); } c.close(); } }), { status: 206 });
  }, quiet);
  // (The third: slow, 120 ms in all, but never 50 ms without a byte.)
  assert.deepEqual([...new Uint8Array(await (await stalls("u", { headers: { Range: "bytes=0-3" } })).arrayBuffer())], [0, 1, 2, 3]);
  assert.equal(n, 3);
});

// A cut stopped part way (here, the network gone after some reads) and run again: it reads
// what it has from the disk, and comes out as one done at once.
test("region: a cut stopped part way, run again, carries on from what it has", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-resume-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = [];
    [[-80.6, 43.3], [-80.4, 43.3], [-80.6, 43.5], [-80.4, 43.5]].forEach(([x, y], i) => {
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(parks(1000 * (i + 1), x + 0.05, y + 0.05))));
      tiles.push({ tip: i + 1, zoom: 12, bbox: [x, y, x + 0.2, y + 0.2], features: 200 });
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const region = [-80.6, 43.3, -80.2, 43.7];
    const opts = { places: null, boundaries: null, retry: null };
    let ranges = 0;
    const counting = (f) => async (u, init) => { if (init?.headers?.Range) ranges++; return f(u, init); };
    await cutRegion("base", region, join(dir, "once"), { ...opts, fetch: counting(build) });
    const all = ranges;
    assert.ok(all >= 4, `${all} ranges`);
    // (Gone after half its reads.)
    ranges = 0;
    const dying = async (u, init) => { if (init?.headers?.Range && ranges >= all / 2) throw new TypeError("fetch failed"); return counting(build)(u, init); };
    await assert.rejects(cutRegion("base", region, join(dir, "cut"), { ...opts, fetch: dying }));
    // (Its other reads, under way when one failed, finish.)
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(readFileSync(join(dir, "cut/.cut-progress"), "utf8").split("\n").length > 2);
    ranges = 0;
    await cutRegion("base", region, join(dir, "cut"), { ...opts, fetch: counting(build) });
    assert.ok(ranges < all, `${ranges} of ${all} ranges read again`);
    assert.throws(() => statSync(join(dir, "cut/.cut-progress")));
    const strip = (f) => { const j = JSON.parse(readFileSync(f)); return j.files; };
    assert.deepEqual(strip(join(dir, "cut/region.json")), strip(join(dir, "once/region.json")));
    for (const f of Object.keys(strip(join(dir, "once/region.json")))) assert.deepEqual(readFileSync(join(dir, "cut", f)), readFileSync(join(dir, "once", f)), f);
    // And run once more, done: nothing read by range at all.
    ranges = 0;
    await cutRegion("base", region, join(dir, "cut"), { ...opts, fetch: counting(build) });
    assert.equal(ranges, 0);
    // (Not over a cut of another build.)
    writeFileSync(join(dir, "other.json"), "");
    await assert.rejects(cutRegion("base", region, join(dir, "cut"), { ...opts, fetch: async (u, init) => (String(u).endsWith("/index.json") ? new Response(JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "out/index.json"))), source: { guid: "h" } })) : build(u, init)) }), /holds a cut of/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a build's name index is its -names- one", () => {
  assert.equal(namesOf("https://files.furfle.com/site/goblin/planet-20261219"), "https://files.furfle.com/site/goblin/planet-names-20261219");
});

// A huge shape whose box meets a cut's but whose coarse outline (#905) doesn't reach it:
// the cut has its outline alone, and says so (region.left); one it's inside, whole.
test("region: a huge shape that misses the box, its coarse outline alone; one the box is in, whole", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const n = 4000, box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    // A thin lake from corner to corner of the tile, and a round one round the region.
    const side = Array.from({ length: n / 2 }, (_, i) => [-82 + (3 * i) / (n / 2), 42 + (3 * i) / (n / 2) + 0.0001 * Math.sin(i)]);
    const thin = [...side, ...side.map(([x, y]) => [x + 0.01, y]).reverse(), side[0]];
    const round = Array.from({ length: n + 1 }, (_, i) => [-81.75 + 0.2 * Math.cos(((i % n) / n) * 2 * Math.PI), 44.75 + 0.1 * Math.sin(((i % n) / n) * 2 * Math.PI)]);
    const lakes = [
      { t: "w", id: 20, tags: { natural: "water", name: "Thin" }, p: thin[n / 4], b: box(thin), g: { type: "Polygon", coordinates: [thin] } },
      { t: "w", id: 21, tags: { natural: "water", name: "Round" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] } },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(lakes)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: lakes.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const region = [-81.8, 44.7, -81.7, 44.8];
    const r = await cutRegion("base", region, join(dir, "cut"), { fetch: build, places: null, boundaries: null });
    assert.equal(r.left, 1);
    const index = JSON.parse(readFileSync(join(dir, "cut/index.json")));
    assert.deepEqual(index.region.left, ["w20"]);
    // (Its bytes are kept here all the same: the cut reads ranges near each other as one, and
    // these are a few kB apart. A planet's are MB.)
    const cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    const fc = await cut.query({ bbox: region, filter: (t) => t.natural === "water" });
    const by = Object.fromEntries(fc.features.map((f) => [f.properties.name, f]));
    assert.equal(by.Round.properties["@coarse"], undefined, "the one round it: whole");
    assert.equal(by.Round.geometry.coordinates[0].length, n + 1);
    // (The other, its outline all the cut has: that outline misses the box, so not kept,
    // as the planet's query wouldn't, #955.)
    assert.equal(by.Thin, undefined, "the other: its outline misses the box");
    assert.equal(fc.stats.far, 1);
    // Its name index: built from the cut, past the shape it hasn't.
    cutNames(join(dir, "cut"), region, { bin: goblinRs() });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A group's huge shape (#901: a treaty's, a collection's), round the region: its outline
// alone, though it reaches the box; a lake as big, whole.
test("region: a group relation's huge shape, its coarse outline alone, though it reaches the box", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const n = 4000, box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    // A thin lake from corner to corner of the tile, and a round one round the region.
    const side = Array.from({ length: n / 2 }, (_, i) => [-82 + (3 * i) / (n / 2), 42 + (3 * i) / (n / 2) + 0.0001 * Math.sin(i)]);
    const thin = [...side, ...side.map(([x, y]) => [x + 0.01, y]).reverse(), side[0]];
    const round = Array.from({ length: n + 1 }, (_, i) => [-81.75 + 0.2 * Math.cos(((i % n) / n) * 2 * Math.PI), 44.75 + 0.1 * Math.sin(((i % n) / n) * 2 * Math.PI)]);
    const lakes = [
      { t: "r", id: 22, tags: { type: "collection", boundary: "political", name: "Cantons" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] }, m: [["w", 21, ""]] },
      { t: "w", id: 21, tags: { natural: "water", name: "Round" }, p: [-81.75, 44.75], b: box(round), g: { type: "Polygon", coordinates: [round] } },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(lakes)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: lakes.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const region = [-81.8, 44.7, -81.7, 44.8];
    const r = await cutRegion("base", region, join(dir, "cut"), { fetch: build, places: null, boundaries: null });
    assert.equal(r.left, 1);
    const index = JSON.parse(readFileSync(join(dir, "cut/index.json")));
    assert.deepEqual(index.region.left, ["r22"]);
    const cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    const fc = await cut.query({ bbox: region, filter: (t) => t.natural === "water" || t.type === "collection" });
    const by = Object.fromEntries(fc.features.map((f) => [f.properties.name, f]));
    assert.equal(by.Round.geometry.coordinates[0].length, n + 1, "the lake: whole");
    assert.equal(by.Cantons.properties["@cut"], 1, "the group: its outline, all the cut has");
    assert.ok(by.Cantons.geometry.coordinates[0].length < n / 10);
    // Its name index: built from the cut, past the shape it hasn't.
    cutNames(join(dir, "cut"), region, { bin: goblinRs() });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
