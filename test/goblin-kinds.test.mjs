// The by-kind copy (#333, step 3): built by goblin-rs kinds beside a goblin-10
// sidecar, and read by js/goblin/index.js for queries it can answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { decodeRoot } from "../js/goblin/kindsroot.js";
import { kindsOf, kindsFor, kindKeysFor, coveredBy, inKinds, KEYS, COPY_KEYS } from "../js/goblin/kinds.js";

// A copy made with fewer keys: without aerialway.
const FEWER = KEYS.filter((k) => k !== "aerialway");
import { matchRules } from "../js/shared/rules.js";
import { makeFilter } from "../js/shared/filters.js";
import { layerFilter } from "../js/shared/filters.js";
import { goblin } from "./goblin.helper.mjs";
import { unpackSync } from "../tools/goblin/pack.mjs";
import { bucketOf, readSums } from "../js/goblin/kindssums.js";

// Things spread over a few degrees (several of the copy's cells): places, peaks, a few
// roads and buildings (left out of the copy), and a road that's a park (the tiles').
const KINDS = [["amenity", "hospital"], ["amenity", "cafe"], ["leisure", "park"], ["natural", "peak"], ["shop", "bakery"]];
const records = [];
for (let i = 0; i < 1200; i++) {
  const [k, v] = KINDS[i % KINDS.length];
  const x = -81 + (i % 40) * 0.1, y = 43 + Math.floor(i / 40) * 0.1;
  records.push({ t: "n", id: i + 1, tags: { [k]: v, ...(i % 3 ? { name: `Place ${i}` } : {}) }, p: [x, y] });
}
records.push({ t: "w", id: 5001, tags: { highway: "residential", name: "Main Street" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49, 43.41]] } });
records.push({ t: "w", id: 5002, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[-80.5, 43.4], [-80.4999, 43.4], [-80.4999, 43.4001], [-80.5, 43.4]]] } });
records.push({ t: "w", id: 5003, tags: { highway: "pedestrian", leisure: "park", name: "Plaza Park" }, g: { type: "Polygon", coordinates: [[[-80.3, 43.3], [-80.29, 43.3], [-80.29, 43.31], [-80.3, 43.3]]] } });
// Many roads, and a roundabout among them: junction, a key too rare on roads for the
// tiles to be read for it, so the copy holds it too (#752).
for (let i = 0; i < 100; i++) records.push({ t: "w", id: 7001 + i, tags: { highway: "residential", name: `Road ${i}` }, g: { type: "LineString", coordinates: [[-80 + i * 0.01, 43.6], [-80 + i * 0.01, 43.61]] } });
records.push({ t: "w", id: 7500, tags: { highway: "primary", junction: "roundabout" }, g: { type: "LineString", coordinates: [[-80.1, 43.7], [-80.09, 43.7], [-80.09, 43.71], [-80.1, 43.7]] } });
// Cafés that are parks too: filed under both kinds (#442).
for (let i = 0; i < 5; i++) records.push({ t: "n", id: 6001 + i, tags: { amenity: "cafe", leisure: "park", type: "multipolygon", name: `Park Café ${i}` }, p: [-79 + i * 0.5, 44.5] });
// Things in relations, and a park that shares points with a path (#1007).
const LINKED = [
  { t: "n", id: 8001, tags: { amenity: "cafe", name: "Mall Café" }, p: [-80.2, 44.1], pa: [31, 77] },
  { t: "w", id: 8002, tags: { leisure: "park", name: "Path Park" }, g: { type: "Polygon", coordinates: [[[-80.2, 44.2], [-80.19, 44.2], [-80.19, 44.21], [-80.2, 44.21], [-80.2, 44.2]]] }, pa: [77], j: [0, 2] },
];
records.push(...LINKED);

test("goblin kinds: what it holds, filed under which kind", () => {
  assert.deepEqual(kindsOf({ tags: { amenity: "cafe", shop: "bakery" } }), ["amenity=cafe", "shop=bakery"]);
  assert.deepEqual(kindsOf({ tags: { natural: "peak" } }), ["natural=peak"]);
  assert.deepEqual(kindsOf({ tags: { foo: "bar" } }), ["~"]);
  assert.deepEqual(kindsOf({ tags: { type: "multipolygon", leisure: "park" } }), ["leisure=park"], "not type");
  assert.deepEqual(kindsOf({ tags: { type: "multipolygon" } }), ["~"]);
  // (#383) OSM's primary-feature keys, site too: a ski area that's a site, a lift.
  assert.deepEqual(kindsOf({ tags: { site: "piste", type: "site" } }), ["site=piste"]);
  assert.deepEqual(kindsOf({ tags: { aerialway: "station", public_transport: "station" } }), ["public_transport=station", "aerialway=station"]);
  assert.deepEqual(kindsOf({ tags: { aerialway: "station" } }, FEWER), ["~"], "a copy made without its key");
  // The catalog's layers' own keys too: a swing's, a speed hump's, not filed under ~.
  assert.deepEqual(kindsOf({ tags: { playground: "swing" } }), ["playground=swing"]);
  assert.deepEqual(kindsOf({ tags: { leisure: "playground", playground: "structure" } }), ["leisure=playground", "playground=structure"]);
  assert.deepEqual(kindsOf({ tags: { traffic_calming: "bump" } }), ["traffic_calming=bump"]);
  assert.ok(inKinds({ t: "n", tags: { amenity: "cafe" } }));
  assert.ok(!inKinds({ t: "w", tags: { highway: "pedestrian", leisure: "park" } }), "a road that's a park: the tiles'");
  assert.ok(!inKinds({ t: "w", tags: { highway: "residential" } }));
  assert.ok(!inKinds({ t: "w", tags: { building: "yes" } }));
});

test("goblin kinds: the kinds a filter reads", () => {
  const names = ["amenity=cafe", "amenity=hospital", "amenity=parking", "amenity=toilets", "leisure=park", "leisure=pitch", "natural=peak", "shop=mall", "~"];
  const of = (f) => { const s = kindsFor(f, names); return s && [...s].map((i) => names[i]).sort(); };
  assert.deepEqual(of(matchRules([{ leisure: "park" }])), ["leisure=park"]);
  assert.deepEqual(of(matchRules([{ leisure: "park", amenity: "parking" }])), ["leisure=park"], "both: in each kind; one of them, the last");
  assert.deepEqual(of(matchRules([{ natural: "peak", name: "*" }])), ["natural=peak"]);
  assert.deepEqual(of(matchRules([{ amenity: "*" }])), ["amenity=cafe", "amenity=hospital", "amenity=parking", "amenity=toilets"]);
  assert.deepEqual(of(matchRules([{ amenity: { not: ["parking"] } }])), null, "or none: in ~ too");
  // Rules of different keys: each rule's kinds, not every kind of any key.
  assert.deepEqual(of(matchRules([{ leisure: "pitch" }, { amenity: "toilets" }])), ["amenity=toilets", "leisure=pitch"]);
  assert.deepEqual(of(matchRules([{ shop: "mall" }, { cuisine: "pizza" }])), null, "a rule of no kind's key: all");
  assert.deepEqual(of(layerFilter({ tags: { leisure: "park" }, also: [{ shop: "mall" }] })), ["leisure=park", "shop=mall"]);
  assert.deepEqual(of(layerFilter({ tags: { leisure: "park" }, not: [{ amenity: "parking" }] })), ["leisure=park"]);
  assert.equal(of((t) => t.leisure === "park"), null, "a filter of no keys: all");
  // A copy's own keys: of one made without aerialway, a lift's in no kind of its key, so all.
  const lifts = matchRules([{ aerialway: "chair_lift" }]);
  assert.deepEqual(of(lifts), []);
  assert.equal(kindsFor(lifts, names, FEWER), null);
  assert.deepEqual([...kindKeysFor(lifts)], ["aerialway"]);
  assert.equal(kindKeysFor(lifts, FEWER), null);
  // Every catalog layer with a key of its own value has kinds to read, not all (a value "*",
  // a numeric test or a plugin's own key aside), so no query reads every piece of a copy's
  // directory for want of its key.
  const catalog = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8"));
  const all = catalog.filter((c) => c.tags && Object.entries(c.tags).some(([k, v]) => typeof v === "string" && !/^[<>*@]/.test(v) && !k.startsWith("@") && k !== "type") && kindKeysFor(layerFilter({ tags: c.tags, types: c.types, also: c.also, not: c.not })) === null);
  // (But these: ways and points of the road network, which the copy hasn't (the tiles'),
  // and a few keys too rare to file by.)
  const ROADS = ["x/cycleways", "x/sharrows", "x/covered-bridges", "embankment", "highway/footway/sidewalk", "highway/path/crossing", "noexit/yes", "type/enforcement/maxspeed"];
  const RARE = ["bridge/support/pier", "internet_access/wlan", "leisure/marina_no_facilities", "network/type/node_network-DE-NL-BE-LU", "piste/take_off"];
  assert.deepEqual(all.map((c) => c.id).filter((id) => !ROADS.includes(id) && !RARE.includes(id)), []);
  // (#506) Their keys, for a copy's pieces: where it says kinds, of those keys alone.
  const keysOf = (f) => { const s = kindKeysFor(f); return s && [...s].sort(); };
  assert.deepEqual(keysOf(matchRules([{ leisure: "park", amenity: "parking" }])), ["amenity", "leisure"]);
  assert.deepEqual(keysOf(matchRules([{ leisure: "pitch" }, { amenity: "toilets" }])), ["amenity", "leisure"]);
  assert.equal(keysOf(matchRules([{ amenity: { not: ["parking"] } }])), null);
  assert.equal(keysOf(matchRules([{ shop: "mall" }, { cuisine: "pizza" }])), null);
  assert.equal(keysOf((t) => t.leisure === "park"), null);
});

test("a key held but for its common values: covered only where the filter wants none of those (#993)", () => {
  const covers = ["railway", "highway!path", "highway!footway", "cycleway:left!no", "footway", "building!yes", "building!house"], whole = (k) => covers.includes(k);
  const covered = (l) => coveredBy(makeFilter(["layer", l]), COPY_KEYS, covers, whole);
  assert.ok(covered({ tags: { highway: "cycleway" } }));
  assert.ok(covered({ tags: { highway: ["cycleway", "steps"] } }));
  assert.ok(covered({ tags: { railway: "*" } }), "a key held whole, any value");
  assert.ok(covered({ tags: { highway: "cycleway" }, also: [{ "cycleway:left": "lane" }] }));
  assert.ok(!covered({ tags: { highway: ["cycleway", "path"] } }), "a value it hasn't");
  assert.ok(!covered({ tags: { highway: "*" } }), "any value");
  assert.ok(!covered({ tags: { highway: "cycleway" }, also: [{ highway: "path" }] }), "one of several it hasn't");
  assert.ok(!covered({ tags: { surface: "gravel" } }), "no kind's key");
  assert.ok(covered({ tags: { building: "church" } }), "none of the values it hasn't");
  assert.ok(!covered({ tags: { building: ["church", "house"] } }));
  assert.ok(!covered({ tags: { building: "*" } }));
  // (By the last of its keys: that kind has them all.)
  const sidewalks = { tags: { highway: "footway", footway: "sidewalk" } };
  assert.ok(covered(sidewalks));
  assert.deepEqual([...kindsFor(makeFilter(["layer", sidewalks]), ["footway=crossing", "footway=sidewalk", "highway=footway"])], [1]);
  assert.ok(!covered({ tags: { highway: "footway" } }));
  assert.ok(!covered({ tags: { highway: "footway" }, not: [{ footway: "sidewalk" }] }));
  assert.ok(coveredBy(matchRules([{ highway: ["steps"] }]), COPY_KEYS, covers, whole));
  assert.ok(!coveredBy(matchRules([{ highway: { not: ["path"] } }]), COPY_KEYS, covers, whole));
});

test("goblin kinds: the same features as the tiles alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kinds-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    const root = new URL("..", import.meta.url).pathname;
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    // (Small blocks and directory pieces, and few refs at the top, to have a tree of a few
    // levels; and small cells, split again.)
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "2", DIR_KB: "0.3", ROOT: "2", TOP: "2", CAP: "1", CAP_BLOCK: "1", CELL_MAX: "2000" }, stdio: "ignore" });
    const k = JSON.parse(readFileSync(join(out, "kinds.json")));
    assert.equal(k.version, 3);
    assert.deepEqual(k.keys, COPY_KEYS, "the keys its kinds are of, for the reader");
    assert.deepEqual(k.kinds, [...KINDS.map(([a, b]) => `${a}=${b}`), "highway=pedestrian", "junction=roundabout"].sort(), "and a road's rare kind's (#752), and a held value's (#993)");
    const kindsEntry = JSON.parse(readFileSync(join(out, "index.json"))).kinds;
    assert.deepEqual(kindsEntry, { index: "kinds.json", version: 3, tags: { parts: [0], root: kindsEntry.tags.root, version: 2 }, cut: { parts: [0], version: 2, pieces: kindsEntry.cut.pieces, bytes: kindsEntry.cut.bytes } }, "and the tag index, #730, and the cuts' list, #1060");
    // (Its refs' summaries list the keys with values, and the kinds', alone: the rest, after, #442.)
    for (const r of k.refs) {
      const [, , own, groups, rest] = r[3];
      assert.ok(Array.isArray(rest), "the rest's entries");
      for (const [k, entries] of [...Object.entries(own), ...groups.flatMap(([ks, e]) => ks.map((x) => [x, e]))]) assert.ok(COPY_KEYS.includes(k) || entries.some((e) => typeof e[0] === "string"), k);
    }
    assert.ok(k.refs.length <= 2, "the top of a tree over the kinds'");
    assert.ok(k.refs.some((r) => r[4] >= 3), "and of directories of directories");
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const both = async (q) => {
      const a = await (await openGoblin("base", { fetch, kinds: Infinity })).query(q);
      const b = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query(q);
      return [a, b];
    };
    const bbox = [-82, 42, -76, 46];
    for (const [key, v] of KINDS) {
      const [a, b] = await both({ bbox, filter: (t) => t[key] === v });
      assert.ok(b.stats.kinds, `${key}=${v}: by kind`);
      assert.deepEqual(ids(b), ids(a), `${key}=${v}`);
      assert.ok(ids(a).length > 0);
    }
    // Named parks, from a road too; a small box; several small boxes.
    const parks = (t) => t.leisure === "park" && !!t.name;
    let [a, b] = await both({ bbox, filter: parks });
    assert.ok(ids(b).includes("way/5003"));
    assert.deepEqual(ids(b), ids(a));
    const box = [-80.55, 43.35, -80.45, 43.45];
    [a, b] = await both({ bbox: box, filter: (t) => !!t.amenity });
    assert.ok(b.stats.kinds);
    assert.deepEqual(ids(b), ids(a));
    const boxes = [[-80.75, 42.95, -80.65, 43.05], [-77.25, 45.85, -77.15, 45.95]]; // (round peaks 4 and 1199)
    [a, b] = await both({ bbox, boxes, filter: (t) => t.natural === "peak" });
    assert.ok(b.stats.kinds);
    assert.deepEqual(ids(b), ids(a));
    assert.ok(ids(a).length > 0);
    // A small box reads less of the copy than the whole box does.
    const small = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox: box, filter: (t) => t.natural === "peak" });
    const whole = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: (t) => t.natural === "peak" });
    assert.ok(small.stats.bytes < whole.stats.bytes);
    // A plan: what a query would read, without reading it (its blocks, its tiles' themes).
    for (const filter of [(t) => t.natural === "peak", parks, (t) => !!t.highway, (t) => t.amenity === "none"]) {
      const g = await openGoblin("base", { fetch, kinds: 0, choose: false });
      const p = await g.query({ bbox, filter, plan: true });
      assert.ok(!p.stats.reads.some(([k]) => /\|kb\d+$|\|\d+:[\d.b]+$/.test(k)), "nothing read for it");
      const q = await g.query({ bbox, filter });
      const read = q.stats.reads.filter(([k]) => /\|kb\d+$|\|\d+:[\d.b]+$/.test(k)).reduce((n, [, m]) => n + m, 0);
      assert.ok(p.bytes <= read && read <= p.bytes + 16384 * 4, `planned ${p.bytes}, read ${read}`);
    }
    // A key rare on roads (#752): the copy holds its roads too, filed under its kind alone
    // (not highway=primary), so its query reads no road tiles.
    assert.ok(k.covers.roads.includes("junction") && !k.covers.roads.includes("highway"), JSON.stringify(k.covers));
    assert.ok(!k.kinds.includes("highway=primary") && k.kinds.includes("junction=roundabout"));
    // (A value of highway it holds, #993: no road tiles read either.)
    assert.ok(k.covers.roads.includes("highway!primary"), JSON.stringify(k.covers));
    {
      const squares = matchRules([{ highway: "pedestrian" }]);
      [a, b] = await both({ bbox, filter: squares });
      assert.ok(b.stats.kinds && ids(b).length);
      assert.deepEqual(ids(b), ids(a));
      const p = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: squares, plan: true });
      assert.deepEqual(Object.keys(p.themes), [], "no tiles' themes");
    }
    {
      const rounds = matchRules([{ junction: "roundabout" }]);
      [a, b] = await both({ bbox, filter: rounds });
      assert.ok(b.stats.kinds);
      assert.deepEqual(ids(b), ["way/7500"]);
      assert.deepEqual(ids(b), ids(a));
      const p = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: rounds, plan: true });
      assert.deepEqual(Object.keys(p.themes), [], "no tiles' themes");
      // (A key it doesn't hold all of, highway: the tiles', the roundabout once.)
      [a, b] = await both({ bbox, filter: matchRules([{ highway: "primary" }, { junction: "roundabout" }]) });
      assert.deepEqual(ids(b), ["way/7500"]);
    }
    // What it leaves out (roads, buildings): from the tiles.
    for (const filter of [(t) => !!t.highway, (t) => t.building === "yes"]) {
      [a, b] = await both({ bbox, filter });
      assert.ok(b.stats.kinds);
      assert.deepEqual(ids(b), ids(a));
      assert.ok(ids(a).length > 0);
    }
    // A filter of no keys, every kind's (SQL's pois with no tag): the tiles alone, the
    // copy's index not read to choose (#724); the same features.
    {
      const every = matchRules([{}]);
      const g = await openGoblin("base", { fetch, kinds: 0 });
      const q = await g.query({ bbox: box, filter: every });
      assert.ok(!q.stats.kinds && !q.stats.chose, "not by kind");
      assert.ok(!q.stats.reads.some(([k]) => /kinds/.test(k)), "the copy's index not read");
      assert.deepEqual(ids(q), ids((await both({ bbox: box, filter: (t) => every(t) }))[0]));
    }
    // A filter of rules (as the app's): its kinds alone read (#442), the cafés that are
    // parks found under leisure=park.
    for (const rules of [[{ leisure: "park" }], [{ natural: "peak" }, { amenity: "hospital" }]]) {
      const f = matchRules(rules);
      const g = await openGoblin("base", { fetch, kinds: 0, choose: false });
      const byRules = await g.query({ bbox, filter: f });
      const byFn = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: (t) => f(t) });
      [a] = await both({ bbox, filter: (t) => f(t) });
      assert.deepEqual(ids(byRules), ids(a), JSON.stringify(rules));
      // (Fewer bytes for parks: the café kind, whose summaries are capped (CAP 1), has
      // parks in it, and isn't read. Peaks and hospitals: their summaries say enough.)
      assert.ok(rules.length > 1 ? byRules.stats.bytes <= byFn.stats.bytes : byRules.stats.bytes < byFn.stats.bytes, `${JSON.stringify(rules)}: ${byRules.stats.bytes} < ${byFn.stats.bytes}`);
    }
    // (Keys of the rest: names; and of none: cuisine.)
    for (const rules of [[{ amenity: "cafe", name: "*" }], [{ cuisine: "pizza" }], [{ leisure: "park", name: "*" }, { natural: "peak" }]]) {
      [a] = await both({ bbox, filter: (t) => matchRules(rules)(t) });
      const byRules = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: matchRules(rules) });
      assert.ok(byRules.stats.kinds);
      assert.deepEqual(ids(byRules), ids(a), JSON.stringify(rules));
    }
    const cafes = ids(await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter: matchRules([{ leisure: "park", name: "~x" }, { leisure: "park", amenity: "cafe" }]) }));
    assert.deepEqual(cafes, ["node/6001", "node/6002", "node/6003", "node/6004", "node/6005"]);
    // Chosen: the copy or the tiles, whichever reads less of what isn't read yet.
    // (Named parks: a road among them, the tiles' theme, read either way: the tiles.)
    const cost = (x) => x.bytes + x.requests * 32768;
    for (const [q, copy] of [[{ bbox, filter: matchRules([{ natural: "peak" }]) }, true], [{ bbox: box, filter: matchRules([{ amenity: "*" }]) }, true], [{ bbox, filter: parks }, false]]) {
      const r = await (await openGoblin("base", { fetch, kinds: 0 })).query(q);
      const [byCopy, byTiles] = r.stats.chose.costs;
      assert.equal(r.stats.chose.copy, copy, JSON.stringify(r.stats.chose));
      assert.equal(!!r.stats.kinds, copy);
      assert.equal(cost(byCopy) < cost(byTiles), copy);
      [a] = await both(q);
      assert.deepEqual(ids(r), ids(a));
    }
    // A filter of alternatives (anyOf), each by whichever reads less for it (#383): the
    // peaks by the copy, the main roads, which it hasn't, by the tiles; the same as either
    // alone would find.
    const mixed = matchRules([{ natural: "peak" }, { highway: "primary" }]);
    const r = await (await openGoblin("base", { fetch, kinds: 0 })).query({ bbox, filter: mixed });
    assert.deepEqual(r.stats.chose.parts, [true, false], JSON.stringify(r.stats.chose));
    assert.ok(r.stats.kinds);
    [a] = await both({ bbox, filter: (t) => mixed(t) });
    assert.deepEqual(ids(r), ids(a));
    assert.ok(ids(r).some((id) => id.startsWith("node/")) && ids(r).length > 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goblin kinds: its directory in pieces, read as a query needs them (#506)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kindpieces-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    const root = new URL("..", import.meta.url).pathname;
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    // (A top ref a kind or so: pieces of a key or two.)
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "2", DIR_KB: "0.3", ROOT: "8", TOP: "8", CAP: "1", CAP_BLOCK: "1", CELL_MAX: "2000" }, stdio: "ignore" });
    goblin(["kindspieces", out], { stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    assert.deepEqual(index.kinds, { index: "kinds.json", version: 3, root: "kinds.root.bin", tags: { parts: [0], root: index.kinds.tags.root, version: 2 }, cut: index.kinds.cut });
    const whole = JSON.parse(readFileSync(join(out, "kinds.json")));
    const r = decodeRoot(unpackSync(readFileSync(join(out, "kinds.root.bin"))));
    assert.ok(r.refs.length >= 4, `${r.refs.length} top refs`);
    // (Its boxes in cells, rounded out: kindsroot.js.)
    assert.deepEqual(r.refs.map((x) => x.slice(1)), whole.refs.map((x) => [...x.slice(1, 3), null, ...x.slice(4)]));
    r.refs.forEach((x, i) => { const b = whole.refs[i][0]; assert.ok(x[0][0] <= b[0] && x[0][1] <= b[1] && x[0][2] >= b[2] && x[0][3] >= b[3], `${x[0]} holds ${b}`); });
    assert.deepEqual(r.keys, COPY_KEYS);
    // (No ranks, so null at [10]; each one's longest line at [12], #1267.)
    assert.ok(r.refs.every((x) => x.length === 13 && x[10] === null && Number.isInteger(x[12])) && r.refs.some((x) => x[12] > 0), JSON.stringify(r.refs));
    const asked = [];
    const fetch = async (url, opts) => {
      const file = url.slice("base/".length).split("?")[0];
      const all = readFileSync(join(out, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      asked.push(file);
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const bbox = [-82, 42, -76, 46];
    // (And of no kind's tag, #1549: of the summaries, by key.)
    const plain = [matchRules([{ name: "Plaza Park" }]), matchRules([{ type: "multipolygon" }]), matchRules([{ name: "*" }])];
    const filters = [...KINDS.map(([k, v]) => matchRules([{ [k]: v }])), matchRules([{ natural: "peak" }, { amenity: "hospital" }]), matchRules([{ amenity: "*" }]), matchRules([{ amenity: { not: ["cafe"] } }]), (t) => t.leisure === "park", ...plain];
    assert.ok(!existsSync(join(out, "kinds.pieces.bin")), "no pieces of the top refs, #1549");
    assert.equal(r.split.version, 2);
    // (No ends, #1549: each piece of names' first says which pieces a key's are in.)
    assert.equal(r.ends, undefined);
    assert.deepEqual(r.split.firsts, whole.kinds.filter((_, i) => i % r.split.every === 0));
    for (const filter of filters) {
      const a = await (await openGoblin("base", { fetch, kinds: 0, choose: false, tilePieces: false })).query({ bbox, filter });
      asked.length = 0;
      const b = await (await openGoblin("base", { fetch, kinds: 0, choose: false })).query({ bbox, filter });
      assert.ok(a.stats.kinds && b.stats.kinds);
      assert.deepEqual(ids(b), ids(a), filter.keys?.join() ?? "a function");
      assert.ok(ids(a).length > 0);
      assert.ok(!asked.includes("kinds.json"));
      // (The copy's pieces: of a filter of kinds, the split's names alone, #1517, not the top
      // refs' pieces; a filter of no keys, all of those.)
      const bytes = (tag) => b.stats.reads.filter(([k]) => k.startsWith(`base|${tag} `)).reduce((n, [, m]) => n + m, 0);
      const [read, names] = [bytes("kroot"), bytes("knames")];
      const all = r.lengths.reduce((n, m) => n + m, 0);
      if (filter.keys?.length === 1 && filter.keys[0] !== "amenity" && !plain.includes(filter)) assert.ok(read === 0 && names > 0, `${filter.keys}: ${read} of ${all}, names ${names}`);
      if (!filter.keys) assert.equal(read, all);
      if (plain.includes(filter)) assert.ok(read === 0 && names === 0 && bytes("ksums") > 0, `${filter.keys}: ${read}, ${names}, ${bytes("ksums")}`);
    }
    // (Choosing the copy or the tiles: a long directory isn't read to say what the copy takes,
    // where it's over half of what the copy could save, #1000: residential roads, of no
    // kind, the tiles' alone. The same answer.)
    const roads = matchRules([{ highway: "residential" }]);
    const pieces = (fc) => fc.stats.reads.filter(([k]) => /^base\|k(root|names) /.test(k)).length;
    const ask = async (longDirectory) => (await openGoblin("base", { fetch, kinds: 0, longDirectory })).query({ bbox: [-80.5, 43.39, -80.48, 43.42], filter: roads });
    const [read, not] = [await ask(Infinity), await ask(0)];
    assert.ok(pieces(read) > 0 && pieces(not) === 0, `${pieces(read)} pieces, ${pieces(not)}`);
    assert.equal(not.stats.chose.copy, false);
    assert.equal(not.stats.chose.costs[0], null);
    assert.deepEqual(ids(not), ids(read));
    assert.ok(ids(not).length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// (A by-kind copy's kinds.json, as goblin-rs kindspieces writes it in pieces: its root, read,
// and the split's files.)
function piecesOf(whole) {
  const dir = mkdtempSync(join(tmpdir(), "kindspieces-"));
  try {
    writeFileSync(join(dir, "index.json"), JSON.stringify({ kinds: { index: "kinds.json", version: 3 } }));
    writeFileSync(join(dir, "kinds.json"), JSON.stringify(whole));
    goblin(["kindspieces", dir], { stdio: "ignore" });
    assert.equal(JSON.parse(readFileSync(join(dir, "index.json"))).kinds.root, "kinds.root.bin");
    const bytes = readFileSync(join(dir, "kinds.root.bin"));
    return { bytes, root: decodeRoot(unpackSync(bytes)), names: readFileSync(join(dir, "kinds.names.bin")), sums: readFileSync(join(dir, "kinds.sums.bin")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("goblin kinds: its root in binary, as kinds.json says it (#584; goblin-rs kindspieces, #1549)", () => {
  const ref = (box, at, length, level, base, dirBase, names) => [box, at, length, null, level, [], base, dirBase, names];
  const kinds = ["amenity=cafe", "amenity=pub", "natural=peak", "shop=*", "tourism=a", "tourism=b", "tourism=c", "tourism=d", "tourism=zoo"];
  const whole = {
    version: 3, keys: COPY_KEYS, parts: [0, 300123, 600001, 899999], kinds,
    refs: [ref([-82.12345, 42, -76.5, 46.00001], 0, 1500, 2, 12, 40, [0, 3]), ref([-180, -90, 180, 90], 1500, 70000, 3, 0, 0, [3, 3]), ref([-79.1, 43.2, -79, 43.3], 900000, 12, 1, 5, 7, [4, 8])],
  };
  // Its boxes in cells, rounded out: each holds the one written, within a cell (~0.6 m) each
  // side, and the map's north and south (85.0511°) at most; the rest as written.
  const { root: back, names } = piecesOf(whole);
  assert.deepEqual(back.refs.map((r) => r.slice(1)), whole.refs.map((r) => r.slice(1)));
  assert.deepEqual({ ...back, refs: null }, { version: 3, keys: COPY_KEYS, count: 9, parts: whole.parts, refs: null, lengths: [], split: { names: "kinds.names.bin", sums: "kinds.sums.bin", every: 512, version: 2, firsts: ["amenity=cafe"], nameLengths: [names.length], bucketLengths: back.split.bucketLengths, restLength: back.split.restLength } });
  assert.equal(new TextDecoder().decode(unpackSync(names)), kinds.join("\n"));
  whole.refs.forEach((r, i) => {
    const [w, s, e, n] = r[0], [bw, bs, be, bn] = back.refs[i][0], lim = 85.0511287;
    assert.ok(bw <= w && w - bw < 1e-5 && be >= e && be - e < 1e-5, `${r[0]}: ${back.refs[i][0]}`);
    assert.ok(bs <= Math.max(s, -lim) && Math.max(s, -lim) - bs < 1e-5 && bn >= Math.min(n, lim) && bn - Math.min(n, lim) < 1e-5, `${r[0]}: ${back.refs[i][0]}`);
  });
  // (Read back, written back the same.)
  assert.deepEqual(piecesOf({ ...whole, refs: back.refs }).root, back);
  // A box finer than a cell: rounded out too.
  const fine = piecesOf({ ...whole, refs: [ref([-82.123456789, 42.000000001, -76.000000001, 46], 0, 1, 1, 0, 0, [0, 0])] }).root.refs[0][0];
  assert.ok(fine[0] <= -82.123456789 && fine[1] <= 42.000000001 && fine[2] >= -76.000000001 && fine[3] >= 46);
  // (A top ref with big refs: kept.)
  const big = whole.refs.map((r, i) => (i === 1 ? [...r.slice(0, 5), [["r", 313289, "g", 6267165, 2270]], ...r.slice(6)] : r));
  assert.deepEqual(piecesOf({ ...whole, refs: big }).root.refs.map((r) => r.slice(1)), big.map((r) => r.slice(1)));
  // (Its sizes' bound, #856, and its popularity's, #869: kept.)
  // (And the longest line's, #1267.)
  for (const extra of [[900], [900, 47], [900, 47, null, 200], [900, null, null, 200]]) {
    const more = whole.refs.map((r, i) => [...r, ...extra.map((v) => v && v + i)]);
    assert.deepEqual(piecesOf({ ...whole, refs: more }).root.refs.map((r) => r.slice(1)), more.map((r) => r.slice(1)));
  }
  assert.throws(() => decodeRoot(new Uint8Array([...unpackSync(piecesOf(whole).bytes), 0])), /left over/);
});

test("goblin kinds: the split's summaries, version 2, have all a summary has (#1549)", () => {
  const summaries = [
    [7, 3, { name: [["A", 1, 1], [true, 2, 2, 0]], shop: [[null, 1, 3]] }, [[["ref", "note"], [["x", 4, 1, 4, 0]]]], [[null, 7, 3], [true, 1, 1]]],
    null,
    [1, 1, {}, [], []],
    [2, 8, { name: [["B", 2, 8]] }, [], [["zz", 2, 8, null, 9]]],
  ];
  const ref = (s, i) => [[-80, 43, -79, 44], i * 10, 10, s, 1, [], 0, 0, [0, 0]];
  const { root, sums } = piecesOf({ version: 3, parts: [0], kinds: ["a=b"], refs: summaries.map(ref) });
  const { split } = root;
  assert.equal(split.version, 2);
  let at = 0;
  const pieces = [...split.bucketLengths, split.restLength].map((n) => { const p = sums.subarray(at, at + n); at += n; return p; });
  const n = split.bucketLengths.length;
  const bucket = (k) => readSums(unpackSync(pieces[bucketOf(k, n)]), false).get(k);
  const rest = readSums(unpackSync(pieces[n]), true);
  assert.deepEqual([...bucket("name")], [[0, summaries[0][2].name], [3, summaries[3][2].name]]);
  assert.deepEqual([...bucket("shop")], [[0, [[null, 1, 3]]]]);
  for (const k of ["ref", "note"]) assert.deepEqual([...bucket(k)], [[0, [["x", 4, 1, 4, 0]]]]);
  // (An "if not" of one side alone: the other's undefined, as a summary read has it.)
  assert.deepEqual([...rest.entries], [[0, summaries[0][4]], [2, []], [3, [["zz", 2, 8, undefined, 9]]]]);
  assert.deepEqual([...rest.all], [[0, [7, 3]], [2, [1, 1]], [3, [2, 8]]]);
});
