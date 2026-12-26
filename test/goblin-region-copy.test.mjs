// A region's cut with the by-kind copy (#1060): its blocks that meet the region, from the
// build's list for cuts (kinds.cut.bin), kept where the build has them, and trees made over
// them (goblin-rs kindscut). Kind queries on the cut read the copy and find what the build does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { openGoblin } from "../js/goblin/index.js";
import { decodeRoot } from "../js/goblin/kindsroot.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { layerFilter } from "../js/shared/filters.js";
import { cutRegion, folderFetch, outlineMeets } from "../tools/goblin/region.mjs";
import { openEngine } from "../js/sqlwasm/engine.js";
import { openSql } from "../tools/sql/index.mjs";
import { goblin, goblinRs, published } from "./goblin.helper.mjs";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const records = [];
for (let i = 0; i < 900; i++) {
  const x = -82 + (i % 30) * 0.2, y = 42 + Math.floor(i / 30) * 0.15;
  records.push({ t: "w", id: i + 1, tags: { leisure: "park", name: `Park ${i}`, ...(i % 7 === 0 && { access: "private" }) }, g: square(x, y, [0.001, 0.02, 0.3][i % 3]) });
  records.push({ t: "n", id: i + 1, tags: { amenity: ["cafe", "cafe", "library", "bench"][i % 4], name: `Place ${i}` }, p: [x + 0.0005, y + 0.0005] });
  if (i % 50 === 0) records.push({ t: "n", id: 5000 + i, tags: { amenity: "observatory" }, p: [x + 0.01, y + 0.01] });
}
// (A huge shape, kept apart from its record.)
records.push({ t: "w", id: 7001, tags: { leisure: "garden", name: "Big Garden" }, p: [-79.7, 43.5], b: [-79.8, 43.43, -79.6, 43.57], g: { type: "Polygon", coordinates: [Array.from({ length: 3001 }, (_, i) => { const a = (2 * Math.PI * (i % 3000)) / 3000; return [-79.7 + 0.1 * Math.cos(a), 43.5 + 0.07 * Math.sin(a)].map((v) => Math.round(v * 1e6) / 1e6); })] } });
// (One of each other theme, or a build says nothing of their keys, and SQL doesn't take the copy to have every park.)
records.push({ t: "w", id: 8001, tags: { building: "yes" }, g: square(-79.9, 43.3, 0.001) }, { t: "n", id: 8002, tags: { natural: "tree" }, p: [-79.9, 43.31] },
  { t: "w", id: 8003, tags: { highway: "residential" }, g: { type: "LineString", coordinates: [[-79.9, 43.32], [-79.89, 43.32]] } });
const ids = (fc) => fc.features.map((f) => f.id).sort();

test("region: a cut's by-kind copy, the region's blocks only, read as the build's is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-copy-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "8000" }, stdio: "ignore" });
    await published(out);
    const region = [-80.5, 43.0, -79.0, 44.0];
    const cut = join(dir, "cut");
    const r = await cutRegion("base", region, cut, { fetch: await folderFetch(out, "base"), places: null, boundaries: null, goblinRs: goblinRs() });
    assert.ok(r.copy && r.copy.blocks > 0, "a copy");
    const index = JSON.parse(readFileSync(join(cut, "index.json")));
    const { tags, ...kinds } = index.kinds;
    assert.deepEqual(kinds, { version: 3, root: "kinds.root.bin" });
    assert.ok(!existsSync(join(cut, "kinds.cut.in.json")), "its input gone");
    const all = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    const part = await openGoblin("cut", { fetch: await folderFetch(cut, "cut") });
    const cases = [
      { bbox: region, filter: layerFilter({ tags: { amenity: "cafe" } }) },
      { bbox: region, filter: layerFilter({ tags: { amenity: "observatory" } }) },
      { bbox: [-80.2, 43.2, -79.6, 43.7], filter: layerFilter({ tags: { leisure: "park" } }) },
      { bbox: region, filter: layerFilter({ tags: { leisure: "park", access: "private" } }) },
    ];
    for (const q of cases) {
      const a = await all.query(q), b = await part.query(q);
      assert.ok(b.stats.kinds, "the cut reads its copy");
      assert.ok(ids(b).length > 0);
      assert.deepEqual(ids(b), ids(a), JSON.stringify(q.bbox));
    }
    // Biggest first (#1058): by the cut's copy, as every one in the region sorted.
    const sql = await openSql({ cut });
    try {
      const all = "create temp table a as select size_m2 from pois where tags ->> 'leisure' = 'park'; ", top = (t) => `select size_m2 from ${t} order by size_m2 desc limit 5`;
      const { rows } = await sql.query(top("pois where tags ->> 'leisure' = 'park'"));
      assert.equal(rows.length, 5);
      assert.deepEqual(rows, (await sql.query(all + top("a"))).rows);
      assert.deepEqual((await sql.query(top("pois where tags ->> 'leisure' = 'park' and lon between 0 and 1 and lat between 0 and 1"))).rows, [], "outside the region");
      // A block in the copy's root itself, as a small cut's are: its huge shapes too.
      assert.ok(decodeRoot(gunzipSync(readFileSync(join(cut, "kinds.root.bin")))).refs.some((r) => r[4] === 0 && r[5].some((b) => b[1] === 7001)), "the garden's, in the root");
      assert.deepEqual(Object.keys(index.kindKeys).sort(), ["buildings", "points", "roads"]);
      const garden = await sql.query("select osm, json_array_length(shape, '$.coordinates[0]') from pois where tags ->> 'leisure' = 'garden' order by size_m2 desc limit 5");
      assert.deepEqual(garden.rows.map((r) => r.map(String)), [["w7001", "3001"]]);
      // Its tag index (#1053), of its own blocks: a tag of no kind, anywhere, as the records have it.
      const { files } = JSON.parse(readFileSync(join(cut, "region.json")));
      assert.ok(tags.parts.every((_, i) => files[`tags.${i}.bin`]) && !existsSync(join(cut, "tags.root.in")));
      const reads = [], engine = openEngine(new WebAssembly.Module(readFileSync(new URL("../js/sqlwasm/furfle_sql.wasm", import.meta.url))), (wants) => wants.map(([f, at, n]) => (reads.push(f), readFileSync(join(cut, f)).subarray(at ?? 0, n == null ? undefined : at + n))));
      const inside = ({ tags, g }) => { if (tags.access !== "private") return false; const [x, y] = g.coordinates[0][0]; return x > region[0] && x < region[2] && y > region[1] && y < region[3]; };
      const { rows: hers } = engine.query("select osm, name, lon, lat from pois where has_tag(tags, 'access=private')");
      const want = records.filter(inside).map((r) => `${r.t}${r.id}`);
      assert.ok(want.length > 0 && want.every((id) => hers.some(([osm]) => osm === id)), `${want} of ${hers}`);
      assert.ok(reads.includes("tags.0.bin") && reads.some((f) => /^kinds\.\d+\.pack$/.test(f)), reads.join(" "));
      // Its features by their OSM ids (#1053), by files of its own: as its tiles have them.
      assert.ok(["ways", "nodes", "relations"].every((k) => index[k].parts.every((_, i) => files[`${k}.${i}.bin`])) && !existsSync(join(cut, "ids.in.json")));
      const every = engine.query("select osm, name, tags, lon, lat from pois where lon between -180 and 180 order by osm").rows;
      assert.ok(index.ways.count + index.nodes.count + index.relations.count >= every.length);
      const some = [...every.filter((_, i) => i % Math.ceil(every.length / 40) === 0), ...every.filter(([osm]) => osm === "w7001")];
      reads.length = 0;
      for (const row of some) assert.deepEqual(engine.query(`select osm, name, tags, lon, lat from pois where osm = '${row[0]}'`).rows, [row]);
      assert.ok(reads.some((f) => /^(ways|nodes|relations)\.0\.bin$/.test(f)), "by the cut's ids");
      // (One its tiles have, but outside the region: not the cut's.)
      const had = new Set(every.map(([osm]) => osm)), outside = records.map((r) => `${r.t}${r.id}`).filter((osm) => !had.has(osm)).slice(0, 200);
      assert.ok(outside.length === 200);
      assert.deepEqual(engine.query(`select osm from pois where osm in (${outside.map((osm) => `'${osm}'`)})`).rows, []);
      assert.deepEqual(engine.query("select osm from pois where osm in ('w999999999', 'n999999999', 'r999999999')").rows, []);
    } finally { await sql.close(); }
    // (Its blocks are the build's: the cut's copy reads the region's alone.)
    const fullBlocks = JSON.parse(readFileSync(join(out, "kinds.json"))).refs.length;
    assert.ok(r.copy.blocks < 900 && fullBlocks > 0);
    // A rerun reads its blocks from the disk.
    let asked = 0;
    const build = await folderFetch(out, "base");
    const r2 = await cutRegion("base", region, cut, { fetch: async (u, init) => { if (/kinds\.\d+\.pack/.test(u)) asked++; return build(u, init); }, places: null, boundaries: null, goblinRs: goblinRs() });
    assert.equal(r2.copy.blocks, r.copy.blocks);
    assert.equal(asked, 0, "no block read again");
    // From a build with the list as one file (planet-20261225a): the same copy.
    const built = JSON.parse(readFileSync(join(out, "index.json"))), { parts } = built.kinds.cut;
    assert.ok(parts.length > 1, "the list in parts");
    const names = parts.map((_, i) => join(out, `kinds.cut.${i}.bin`));
    writeFileSync(join(out, "kinds.cut.bin"), Buffer.concat(names.map((f) => readFileSync(f))));
    for (const f of names) rmSync(f);
    built.kinds.cut = { file: "kinds.cut.bin", version: 1 };
    writeFileSync(join(out, "index.json"), JSON.stringify(built));
    const old = join(dir, "cut-old");
    await cutRegion("base", region, old, { fetch: await folderFetch(out, "base"), places: null, boundaries: null, goblinRs: goblinRs() });
    for (const f of ["kinds.root.bin", "kinds.pieces.bin"]) assert.deepEqual(readFileSync(join(old, f)), readFileSync(join(cut, f)), f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A place's cut whose copy block holds a huge park in a tile the cut hasn't (#1059): its box in
// the cut's boxes, its tile outside the outline, its block (one for the kind) meeting the outline.
test("region: a cut's copy keeps the huge shapes its blocks list, or their outline alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-copy-big-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const at = { A: [-80.6, 43.3], B: [-80.4, 43.3], C: [-80.6, 43.5], E: [-80.4, 43.5] };
    const tiles = [];
    const circle = (cx, cy, r) => { const c = []; for (let i = 0; i < 3000; i++) { const a = (2 * Math.PI * i) / 3000; c.push([Math.round((cx + r * Math.cos(a)) * 1e6) / 1e6, Math.round((cy + 0.7 * r * Math.sin(a)) * 1e6) / 1e6]); } c.push(c[0]); return c; };
    Object.entries(at).forEach(([k, [x, y]], i) => {
      const fs = [0, 1, 2].map((j) => ({ t: "w", id: 100 * (i + 1) + j, tags: { leisure: "park", name: `${k} park ${j}` }, g: square(x + 0.05 + 0.03 * j, y + 0.05, 0.01) }));
      // (B's: a huge park, and one far bigger, whose coarse outline reaches nowhere near the L.)
      if (k === "B") fs.push({ t: "r", id: 7001, tags: { type: "multipolygon", leisure: "park", name: "Big B Park" }, p: [x + 0.1, y + 0.1], b: [x + 0.05, y + 0.065, x + 0.15, y + 0.135], g: { type: "Polygon", coordinates: [circle(x + 0.1, y + 0.1, 0.05)] } });
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(fs)));
      tiles.push({ tip: i + 1, zoom: 12, bbox: [x, y, x + 0.2, y + 0.2], features: fs.length });
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, CUT_KB: "0.5" }, stdio: "ignore" });
    execFileSync("node", [new URL("../tools/goblin/kindspieces.mjs", import.meta.url).pathname, out], { stdio: "ignore" });
    const L = [[[-80.59, 43.31], [-80.41, 43.31], [-80.41, 43.52], [-80.21, 43.52], [-80.21, 43.69], [-80.59, 43.69], [-80.59, 43.31]]];
    const outline = { type: "Polygon", coordinates: L };
    const cutDir = join(dir, "cut");
    const r = await cutRegion("base", null, cutDir, { fetch: await folderFetch(out, "base"), places: null, boundaries: null, outline, place: { osm: "r1", name: "Ell" }, goblinRs: goblinRs() });
    assert.equal(r.tiles, 3, "not B's");
    const index = JSON.parse(readFileSync(join(cutDir, "index.json")));
    const park = { boxes: index.region.boxes, bbox: index.region.bbox, filter: layerFilter({ tags: { leisure: "park" } }) };
    // (folderFetch: a range the cut hasn't is an error.)
    const cut = await openGoblin("cut", { fetch: await folderFetch(cutDir, "cut") });
    const whole = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    const got = await cut.query(park), want = await whole.query(park);
    assert.ok(got.stats.kinds, "by the copy");
    const big = (fc) => fc.features.find((f) => f.id === "relation/7001");
    assert.ok(big(want) && big(got), "the huge park, from the copy");
    const meets = outlineMeets(outline);
    const boxOf = (g) => { let b = [180, 90, -180, -90]; JSON.stringify(g.coordinates, (k, v) => { if (Array.isArray(v) && typeof v[0] === "number") b = [Math.min(b[0], v[0]), Math.min(b[1], v[1]), Math.max(b[2], v[0]), Math.max(b[3], v[1])]; return v; }); return b; };
    const inL = (fc) => fc.features.filter((f) => meets(boxOf(f.geometry))).map((f) => `${f.id} ${JSON.stringify(f.geometry).length}`).sort();
    assert.deepEqual(inL(got), inL(want), "in the outline, the same, shapes and all");
    assert.ok(r.copy.shapes >= 1, "the copy's huge shapes, kept");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
