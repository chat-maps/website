import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { encodeTile, decodeTile, stored } from "../js/goblin/codec.js";
import { onGrid } from "../tools/goblin/grid.mjs";

const tile = [
  { t: "n", id: 5, tags: { amenity: "cafe" }, p: [-80.5, 43.4], tl: true },
  { t: "w", id: 7, tags: { building: "yes", name: "Mall" }, b: [-80.51, 43.39, -80.49, 43.41], p: [-80.5, 43.4], tl: "blob" },
  { t: "w", id: 8, tags: { highway: "footway" }, b: [-80.6, 43.3, -80.59, 43.31], p: [-80.595, 43.305], g: { type: "LineString", coordinates: [[-80.6, 43.3], [-80.59, 43.31]] } },
  { t: "r", id: 9, tags: { type: "multipolygon", leisure: "park" }, b: [-80.52, 43.38, -80.48, 43.42], p: [-80.5, 43.4], tl: true, m: [["w", 11, "outer"], ["w", 12, "inner"]] },
];
const files = {
  "/index.json": JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-81, 43, -80, 44], bytes: 10 }] }),
  "/tiles/1.json.gz": gzipSync(JSON.stringify(tile)),
};
const fetch = async (url) => new Response(files[url.slice("base".length)], { status: files[url.slice("base".length)] ? 200 : 404 });

test("goblin: tags, kept geometry, and the tiles' IDs for the rest", async () => {
  const g = await openGoblin("base", { fetch });
  assert.deepEqual(g.extent, [-81, 43, -80, 44]);
  const fc = await g.query({ bbox: [-80.7, 43.2, -80.4, 43.5], filter: () => true });
  const byId = Object.fromEntries(fc.features.map((f) => [f.id, f]));
  assert.deepEqual(byId["node/5"].properties["@tile"], [51]);
  assert.deepEqual(byId["way/7"].properties["@tile"], [72]); // (not 70: merged ways, js/goblin/index.js SUFFIX)
  assert.equal(byId["way/8"].geometry.type, "LineString");
  assert.equal(byId["way/8"].properties["@tile"], undefined);
  assert.deepEqual(byId["relation/9"].properties["@tile"], [93, 112]); // (its member way 11, not merged ways; not its hole, 12)
  assert.equal(byId["relation/9"].properties["@members"], undefined); // (nothing reads them; a route has thousands)
  const cafes = await g.query({ bbox: [-80.7, 43.2, -80.4, 43.5], filter: (t) => t.amenity === "cafe" });
  assert.equal(cafes.features.length, 1);
  const away = await g.query({ bbox: [-80.45, 43.2, -80.4, 43.25], filter: () => true });
  assert.equal(away.features.length, 0);
});

test("goblin: the binary format reads back the same records, and the same features", async () => {
  assert.deepEqual(decodeTile(encodeTile(tile)), tile);
  const bin = {
    "/index.json": JSON.stringify({ format: "goblin-1", source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-81, 43, -80, 44], bytes: 10 }] }),
    "/tiles/1.bin.gz": gzipSync(encodeTile(tile)),
  };
  const binFetch = async (url) => new Response(bin[url.slice("base".length)], { status: bin[url.slice("base".length)] ? 200 : 404 });
  const bbox = [-80.7, 43.2, -80.4, 43.5];
  const a = await (await openGoblin("base", { fetch })).query({ bbox, filter: () => true });
  const b = await (await openGoblin("base", { fetch: binFetch })).query({ bbox, filter: () => true });
  assert.deepEqual(b.features, a.features);
});

test("goblin codec version 2: every record back, a shaped one without its point and with its shape's box", () => {
  const more = [
    ...tile,
    { t: "w", id: 12, tags: { building: "yes" }, b: [-80.4, 43.1, -80.3, 43.2], p: [-80.35, 43.15], g: { type: "MultiPolygon", coordinates: [[], [[[-80.4, 43.1], [-80.3, 43.1], [-80.3, 43.2], [-80.4, 43.1]]]] } },
    { t: "w", id: 13, tags: { landuse: "grass" }, b: [-80.2, 43, -80.1, 43.1], p: [-80.15, 43.05], tl: true, o: { type: "Polygon", coordinates: [[[-80.2, 43], [-80.1, 43], [-80.1, 43.1], [-80.2, 43]]] } },
    { t: "r", id: 14, tags: { route: "bus" }, b: [-81, 42, -79, 44], p: [-80, 43], m: [["n", 3, "stop"], ["w", 2, ""]], g: { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [-80.01, 43.02] }, { type: "LineString", coordinates: [[-80.03, 43.04], [-80.05, 43.06]] }] } },
    { t: "n", id: 15, tags: {}, p: [-80.00001, 43.00001] },
  ];
  assert.deepEqual(decodeTile(encodeTile(more, 2), 2), more.map(stored));
  assert.deepEqual(stored(more[2]), { t: "w", id: 8, tags: { highway: "footway" }, b: [-80.6, 43.3, -80.59, 43.31], g: more[2].g });
  assert.deepEqual(stored(more[6]).b, [-80.05, 43.02, -80.01, 43.06]);
  assert.equal(stored(more[5]), more[5]); // (an outline alone: its point and box kept)
  assert.ok(encodeTile(more, 2).length < encodeTile(more).length);
});

test("goblin codec version 3: closed lines without their last point, and key sets, read back the same", () => {
  const more = [
    ...tile,
    { t: "w", id: 12, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[-80.4, 43.1], [-80.3, 43.1], [-80.3, 43.2], [-80.4, 43.1]], [[-80.39, 43.11], [-80.38, 43.11], [-80.38, 43.12]]] } },
    { t: "w", id: 16, tags: { junction: "roundabout", highway: "primary" }, g: { type: "LineString", coordinates: [[-80.1, 43.1], [-80.2, 43.2], [-80.1, 43.1]] } },
    { t: "n", id: 17, tags: { "addr:housenumber": "12", "addr:street": "King Street" }, p: [-80.5, 43.45] },
    { t: "n", id: 18, tags: { "addr:housenumber": "14", "addr:street": "King Street" }, p: [-80.5, 43.451] },
    { t: "n", id: 19, tags: {}, p: [-80.51, 43.451] },
  ];
  for (const keysets of [false, true]) {
    const bytes = encodeTile(more, 3, { keysets });
    const back = decodeTile(bytes, 3);
    assert.deepEqual(back, more.map(stored));
    assert.deepEqual(back.map((r) => Object.keys(r.tags)), more.map((r) => Object.keys(r.tags))); // (in their order)
  }
  assert.ok(encodeTile(more, 3).length < encodeTile(more, 2).length);
});

test("goblin codec version 4: lines and points on the 2-unit grid in half steps, the rest as they are", () => {
  const recs = [
    { t: "n", id: 1, tags: { amenity: "cafe" }, p: [-80.50002, 43.40004] },
    { t: "n", id: 2, tags: { amenity: "bench" }, p: [-80.49998, 43.39996] },
    { t: "w", id: 3, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49002, 43.40996], [-80.48, 43.42]] } },
    { t: "w", id: 4, tags: { building: "shed" }, g: { type: "Polygon", coordinates: [[[-80.48001, 43.41001], [-80.48, 43.41001], [-80.48, 43.41002], [-80.48001, 43.41001]]] } },
    { t: "w", id: 5, tags: { landuse: "grass" }, g: { type: "Polygon", coordinates: [[[-80.46, 43.4], [-80.45, 43.4], [-80.45, 43.41], [-80.46, 43.4]]] } },
    { t: "w", id: 6, tags: { building: "yes" }, b: [-80.44001, 43.4, -80.43, 43.41], p: [-80.43501, 43.40501], tl: true },
  ];
  for (const keysets of [false, true]) assert.deepEqual(decodeTile(encodeTile(recs, 4, { keysets }), 4), recs.map(stored));
  // (record 6's point is off the grid: every point then as it is)
  const even = recs.slice(0, 5);
  assert.deepEqual(decodeTile(encodeTile(even, 4), 4), even.map(stored));
  assert.ok(encodeTile(even, 4).length <= encodeTile(even, 3).length);
  // Both ways from one pass: the same bytes as each on its own.
  const both = encodeTile(recs, 4, { both: true });
  assert.deepEqual(both.plain, encodeTile(recs, 4));
  assert.deepEqual(both.keysets, encodeTile(recs, 4, { keysets: true }));
});

test("goblin grid: points and lines on ~2 m, but a shape the grid would collapse kept", () => {
  const shed = { type: "Polygon", coordinates: [[[-80.48001, 43.41001], [-80.48, 43.41001], [-80.48, 43.41002], [-80.48001, 43.41002], [-80.48001, 43.41001]]] };
  const stats = { coarse: 0, fine: 0 };
  const [a, b, c] = onGrid([
    { t: "n", id: 1, tags: {}, p: [-80.50001, 43.40003] },
    { t: "w", id: 2, tags: {}, g: { type: "LineString", coordinates: [[-80.50001, 43.4], [-80.49, 43.40003]] } },
    { t: "w", id: 3, tags: {}, g: shed },
  ], stats);
  assert.deepEqual(a.p, [-80.5, 43.40004]);
  assert.deepEqual(b.g.coordinates, [[-80.5, 43.4], [-80.49, 43.40004]]);
  assert.deepEqual(c.g, shed);
  assert.deepEqual(stats, { coarse: 1, fine: 1 });
});

test("goblin themes: a head's probes never rule out a theme that holds a match", async () => {
  const { headOf, themesFor, themeOf } = await import("../js/goblin/themes.js");
  const recs = [
    { t: "w", id: 1, tags: { highway: "footway", name: "Iron Horse Trail" }, p: [0, 0] },
    { t: "w", id: 2, tags: { highway: "footway" }, p: [0, 0] },
    { t: "n", id: 3, tags: { amenity: "cafe", name: "Matter of Taste", cuisine: "coffee_shop" }, p: [0, 0] },
    { t: "w", id: 4, tags: { building: "yes", "addr:street": "King Street" }, p: [0, 0] },
  ];
  const head = headOf(recs, { keys: new Set(["highway", "amenity", "building", "cuisine"]) });
  const filters = [
    (t) => t.highway === "footway" && !("name" in t), // footways without a name
    (t) => t.highway === "footway" && t.name === undefined,
    (t) => t.amenity === "cafe",
    (t) => t.cuisine === "coffee_shop",
    (t) => t["addr:street"] === "King Street",
    (t) => Object.keys(t).length > 3,
  ];
  for (const f of filters) {
    const need = themesFor(head, f);
    for (const r of recs) if (f(r.tags, "way", r.id)) assert.ok((need >> themeOf(r)) & 1, `${f} needs ${r.id}'s theme`);
  }
  assert.equal(themesFor(head, (t) => t.amenity === "school"), 0);
});

test("goblin themes: way names find the themes with a way of a name, and not those without", async () => {
  const { THEMES, themeOf, wayNamesOf, readWayNames, themesWithWays } = await import("../js/goblin/themes.js");
  const recs = [
    { t: "w", id: 1, tags: { highway: "footway", name: "Iron Horse Trail" }, p: [0, 0] },
    { t: "w", id: 2, tags: { "abandoned:highway": "footway", name: "Meadow Trail" }, p: [0, 0] },
    { t: "n", id: 3, tags: { amenity: "cafe", name: "Walter Bean Trail" }, p: [0, 0] }, // a node: not a way
    { t: "w", id: 4, tags: { building: "yes", name: "Grand River" }, p: [0, 0] },
  ];
  const parts = THEMES.map(() => []);
  for (const r of recs) parts[themeOf(r)].push(r);
  const lists = readWayNames(wayNamesOf(parts));
  const bit = (r) => 1 << themeOf(r);
  assert.equal(themesWithWays(lists, ["Iron Horse Trail"]), bit(recs[0]));
  assert.equal(themesWithWays(lists, ["Meadow Trail", "Grand River"]), bit(recs[1]) | bit(recs[3]));
  assert.equal(themesWithWays(lists, ["Walter Bean Trail", "iron horse trail"]), 0);
});

test("goblin: a pack in parts reads each tile from its own part", async () => {
  const one = gzipSync(JSON.stringify([tile[0]])), two = gzipSync(JSON.stringify([tile[2]]));
  const pad = Buffer.alloc(7); // (the second part's first tile isn't at its start)
  const packs = { "/tiles.0.pack": one, "/tiles.1.pack": Buffer.concat([pad, two]) };
  const index = {
    format: "goblin-0", source: { guid: "g" },
    parts: [{ file: "tiles.0.pack", start: 0 }, { file: "tiles.1.pack", start: one.length }],
    tiles: [
      { tip: 1, zoom: 12, bbox: [-80.51, 43.39, -80.49, 43.41], offset: 0, bytes: one.length },
      { tip: 2, zoom: 12, bbox: [-80.61, 43.29, -80.58, 43.32], offset: one.length + pad.length, bytes: two.length },
    ],
  };
  const urls = [];
  const fetch = async (url, opts) => {
    const path = url.slice("base".length).split("?")[0];
    if (path === "/index.json") return new Response(JSON.stringify(index));
    urls.push(path);
    const [, a, b] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
    return new Response(packs[path].subarray(+a, +b + 1), { status: 206 });
  };
  const g = await openGoblin("base", { fetch });
  const fc = await g.query({ bbox: [-80.7, 43.2, -80.4, 43.5], filter: () => true });
  assert.deepEqual(fc.features.map((f) => f.id).sort(), ["node/5", "way/8"]);
  assert.deepEqual(urls.sort(), ["/tiles.0.pack", "/tiles.1.pack"]);
});

// The size a place's big-place check reads (js/core/parts.js): every theme's bytes,
// not the huge shapes, read only for the features a query keeps (the planet's z0
// tile has 35 MB of them, in every place's box: Waterloo came out "big").
test("goblin: a box's bytes are its tiles' heads, way names and themes, not their huge shapes", async () => {
  const index = {
    format: "goblin-9", source: { guid: "g" }, parts: [{ file: "tiles.0.pack", start: 0 }],
    tiles: [
      { tip: 1, zoom: 0, bbox: [-180, -85, 180, 85], offset: 0, bytes: 1000, head: 10, wayNames: 5, chunks: [1, 2, 3, 0, 0, 0, 4], big: 975 },
      { tip: 2, zoom: 12, bbox: [-80.6, 43.3, -80.5, 43.4], offset: 1000, bytes: 60, head: 20, chunks: [30, 0, 0, 0, 0, 0, 10] },
      { tip: 3, zoom: 12, bbox: [10, 10, 11, 11], offset: 1060, bytes: 500, head: 100, chunks: [400, 0, 0, 0, 0, 0, 0] },
    ],
  };
  const fetch = async () => new Response(JSON.stringify(index));
  const g = await openGoblin("base", { fetch });
  assert.equal(await g.tileBytes([-80.7, 43.2, -80.4, 43.5]), 25 + 60);
  assert.equal((await g.tileBytes([-80.7, 43.2, -80.4, 43.5])) < (await g.tilesFor([-80.7, 43.2, -80.4, 43.5])).reduce((n, t) => n + t.bytes, 0), true);
});

test("goblin: several small boxes read only their tiles, each once, and keep only what's in them (#277)", async () => {
  const far = [{ t: "n", id: 50, tags: { amenity: "cafe" }, p: [-78.5, 43.5] }];
  const two = {
    "/index.json": JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-81, 43, -80, 44], bytes: 10 }, { tip: 2, zoom: 12, bbox: [-79, 43, -78, 44], bytes: 10 }] }),
    "/tiles/1.json.gz": files["/tiles/1.json.gz"],
    "/tiles/2.json.gz": gzipSync(JSON.stringify(far)),
  };
  const asked = [];
  const f = async (url) => { asked.push(url); const b = two[url.slice("base".length)]; return new Response(b, { status: b ? 200 : 404 }); };
  const g = await openGoblin("base", { fetch: f });
  // Round the footway and the cafe in tile 1: not the far tile, nor the park.
  const boxes = [[-80.601, 43.299, -80.589, 43.311], [-80.5001, 43.3999, -80.4999, 43.4001]];
  const fc = await g.query({ bbox: [-80.7, 43.2, -78.4, 43.6], boxes, filter: (t) => !!(t.highway || t.amenity) });
  assert.deepEqual(fc.features.map((x) => x.id).sort(), ["node/5", "way/8"]);
  assert.equal(asked.filter((u) => u.includes("/tiles/")).length, 1);
});

test("goblin: quick \"deepest\" reads only the deepest tiles, for What's here's first answer", async () => {
  const wide = [{ t: "n", id: 60, tags: { natural: "peak", name: "Wide" }, p: [-80.5, 43.4] }];
  const two = {
    "/index.json": JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-81, 43, -80, 44], bytes: 10 }, { tip: 2, zoom: 4, bbox: [-90, 40, -70, 50], bytes: 10 }] }),
    "/tiles/1.json.gz": files["/tiles/1.json.gz"],
    "/tiles/2.json.gz": gzipSync(JSON.stringify(wide)),
  };
  const asked = [];
  const f = async (url) => { asked.push(url); const b = two[url.slice("base".length)]; return new Response(b, { status: b ? 200 : 404 }); };
  const g = await openGoblin("base", { fetch: f });
  const bbox = [-80.5001, 43.3999, -80.4999, 43.4001];
  const ids = async (q) => (await g.query({ bbox, filter: () => true, ...q })).features.map((x) => x.id).sort();
  assert.ok(!(await ids({ quick: "deepest" })).includes("node/60"));
  assert.deepEqual(asked.filter((u) => u.includes("/tiles/")), ["base/tiles/1.json.gz"]);
  assert.ok((await ids({})).includes("node/60"));
});

test("goblin themes: a name's Bloom filter finds every name it holds (#331), with either hash (#329)", async () => {
  const { THEMES, headOf, themesNamed, themeOf, NAME_HASH } = await import("../js/goblin/themes.js");
  assert.equal(NAME_HASH, 2);
  // "egg fountain" is one of the ~4 in 10 entries with bits that came out negative (hash 1).
  const names = ["Egg Fountain", "Iron Horse Trail", "Walter Bean Grand River Trail", "Matter of Taste", "Laurel Creek", "Silver Lake", "Columbia Lake", "Dana Porter Library"];
  const recs = names.map((name, i) => ({ t: "n", id: i + 1, tags: { amenity: "cafe", alt_name: name }, p: [0, 0] }));
  const bit = 1 << themeOf(recs[0]);
  assert.ok(THEMES.length > 1);
  for (const nameHash of [1, 2]) {
    const head = headOf(recs, { keys: new Set(["amenity"]), blooms: true, nameHash });
    for (const name of names) {
      const ws = name.toLowerCase().split(" ");
      for (let i = 0; i < ws.length; i++) for (let j = i + 1; j <= Math.min(ws.length, i + 2); j++) {
        const part = ws.slice(i, j).join(" ");
        assert.ok(themesNamed(head, [part], false, nameHash) & bit, `"${part}" is found (hash ${nameHash})`);
      }
      assert.ok(themesNamed(head, [name], true, nameHash) & bit, `"${name}" is found whole (hash ${nameHash})`);
    }
  }
  // Hash 2 uses every bit: of names not there, fewer "maybe"s.
  const many = Array.from({ length: 300 }, (_, i) => ({ t: "n", id: i + 1, tags: { amenity: "cafe", name: `Place ${i * 7919}` }, p: [0, 0] }));
  const absent = Array.from({ length: 2000 }, (_, i) => `Elsewhere ${i}`);
  const maybes = (nameHash) => { const head = headOf(many, { keys: new Set(["amenity"]), blooms: true, nameHash }); return absent.filter((n) => themesNamed(head, [n], true, nameHash) & bit).length; };
  assert.ok(maybes(2) < maybes(1), `${maybes(2)} against ${maybes(1)}`);
});

test("goblin themes: a head without names' filters says any theme may have the name (#406)", async () => {
  const { headOf, themesNamed } = await import("../js/goblin/themes.js");
  const { names: _, ...head } = headOf([{ t: "n", id: 1, tags: { amenity: "cafe", name: "Matter of Taste" }, p: [0, 0] }], { keys: new Set(["amenity"]) });
  assert.equal(themesNamed(head, ["matter of taste"]), ~0);
  assert.equal(themesNamed(head, ["matter of taste"], true), ~0);
});
