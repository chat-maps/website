// A region's cut with the by-kind copy (#1060): its blocks that meet the region, from the
// build's list for cuts (kinds.cut.N.bin), kept where the build has them, and trees made over
// them (goblin-rs kindscut). Kind queries on the cut read the copy and find what the build does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpackSync } from "../../tools/goblin/pack.mjs";
import { openGoblin } from "../../js/goblin/index.js";
import { decodeRoot } from "../../js/goblin/kindsroot.js";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { layerFilter } from "../../js/shared/filters.js";
import { openEngine } from "../../js/sqlwasm/engine.js";
import { openSql } from "../../tools/sql/index.mjs";
import { folderFetch } from "../goblin.helper.mjs";
import { built, cutter } from "./cut.helper.mjs";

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
  let c;
  try {
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records }], { kinds: { BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "8000" } });
    assert.ok(JSON.parse(readFileSync(join(out, "index.json"))).kinds.cut.parts.length > 1, "the list in parts");
    const region = [-80.5, 43.0, -79.0, 44.0], cut = join(dir, "cut");
    c = await cutter(out);
    const blocks = ({ notes }) => +/\((\d+) blocks of its copy/.exec(notes)[1], kept = blocks(await c.cut(region, cut, "--no-names", "--kind-index"));
    assert.ok(kept > 0, "a copy");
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
      const all = "create temp table a as select area(shape) a from pois where tags ->> 'leisure' = 'park'; ", top = (t) => `select area(shape) a from ${t} order by a desc limit 5`;
      const { rows } = await sql.query(top("pois where tags ->> 'leisure' = 'park'"));
      assert.equal(rows.length, 5);
      assert.deepEqual(rows, (await sql.query(`${all}select a from a order by a desc limit 5`)).rows);
      // (And longest, #1267: the cut's root says each ref's, as the build's does.)
      const r = decodeRoot(unpackSync(readFileSync(join(cut, "kinds.root.bin"))));
      assert.ok(r.refs.every((x) => Number.isInteger(x[12])) && r.refs.some((x) => x[12] > 0));
      const long = "select line_length(shape) m from pois where tags ->> 'leisure' = 'park'";
      assert.deepEqual((await sql.query(`${long} order by m desc limit 5`)).rows, (await sql.query(long)).rows.sort((x, y) => y[0] - x[0]).slice(0, 5));
      assert.deepEqual((await sql.query(top("pois where tags ->> 'leisure' = 'park' and lon between 0 and 1 and lat between 0 and 1"))).rows, [], "outside the region");
      // A block in the copy's root itself, as a small cut's are: its huge shapes too.
      assert.ok(decodeRoot(unpackSync(readFileSync(join(cut, "kinds.root.bin")))).refs.some((r) => r[4] === 0 && r[5].some((b) => b[1] === 7001)), "the garden's, in the root");
      assert.deepEqual(Object.keys(index.kindKeys).sort(), ["buildings", "points", "roads"]);
      const garden = await sql.query("select osm, json_array_length(shape, '$.coordinates[0]') from pois where tags ->> 'leisure' = 'garden' order by area(shape) desc limit 5");
      assert.deepEqual(garden.rows.map((r) => r.map(String)), [["w7001", "3001"]]);
      // Its tag index (#1053), of its own blocks: a tag of no kind, anywhere, as the records have it.
      const { files } = JSON.parse(readFileSync(join(cut, "region.json")));
      assert.ok(tags.parts.every((_, i) => files[`tags.${i}.bin`]) && !existsSync(join(cut, "tags.root.in")));
      const reads = [], engine = openEngine(new WebAssembly.Module(readFileSync(new URL("../../js/sqlwasm/furfle_sql.wasm", import.meta.url))), (wants) => wants.map(([f, at, n]) => (reads.push(f), readFileSync(join(cut, f)).subarray(at ?? 0, n == null ? undefined : at + n))));
      const inside = ({ tags, g }) => { if (tags.access !== "private") return false; const [x, y] = g.coordinates[0][0]; return x > region[0] && x < region[2] && y > region[1] && y < region[3]; };
      const { rows: hers } = engine.query("select osm, name, lon, lat from pois where has_tag(tags, 'access=private')");
      const want = records.filter(inside).map((r) => `${r.t}${r.id}`);
      assert.ok(want.length > 0 && want.every((id) => hers.some(([osm]) => osm === id)), `${want} of ${hers}`);
      assert.ok(reads.includes("tags.0.bin") && reads.some((f) => /^kinds\.\d+\.pack$/.test(f)), reads.join(" "));
      // Its features by their OSM ids (#1053), by files of its own: as its tiles have them.
      assert.ok(["ways", "nodes", "relations"].every((k) => index[k].parts.every((_, i) => files[`${k}.${i}.bin`])) && !existsSync(join(cut, "ids.in.json")));
      const every = engine.query("select osm, name, tags, lon, lat from pois where lon between -180 and 180 order by osm").rows;
      assert.ok(!index.members && !c.asked.some(([f]) => f.includes("/members.")), "members.bin: the build's alone");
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
    assert.ok(kept < 900 && fullBlocks > 0);
    // A rerun reads its blocks from the disk.
    c.asked.length = 0;
    assert.equal(blocks(await c.cut(region, cut, "--no-names", "--kind-index")), kept);
    assert.equal(c.asked.filter(([f]) => /kinds\.\d+\.pack/.test(f)).length, 0, "no block read again");
  } finally {
    c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a cut has no by-kind copy unless asked (--kind-index), and answers the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-nocopy-"));
  let c;
  try {
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records }], { kinds: { BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "8000" } });
    const region = [-80.5, 43.0, -79.0, 44.0], bare = join(dir, "bare"), kinds = join(dir, "kinds");
    c = await cutter(out);
    await c.cut(region, bare, "--no-names");
    assert.equal(c.asked.filter(([f]) => /\/kinds\.|\/tags\.\d+\.bin/.test(f)).length, 0, "nothing of the copy read");
    assert.equal(JSON.parse(readFileSync(join(bare, "index.json"))).kinds, undefined);
    assert.ok(!existsSync(join(bare, "kinds.root.bin")));
    await c.cut(region, kinds, "--no-names", "--kind-index");
    const a = await openSql({ cut: bare }), b = await openSql({ cut: kinds });
    try {
      for (const q of ["select osm from pois where tags ->> 'amenity' = 'cafe' order by osm", "select osm from pois where tags ->> 'leisure' = 'park' order by osm", "select tags ->> 'amenity', count(*) from pois group by 1 order by 1"]) {
        const x = (await a.query(q)).rows;
        assert.ok(x.length > 0, q);
        assert.deepEqual(x, (await b.query(q)).rows, q);
      }
    } finally { await a.close(); await b.close(); }
  } finally {
    c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// A place's cut whose copy block holds a huge park in a tile the cut hasn't (#1059): its box in
// the cut's boxes, its tile outside the outline, its block (one for the kind) meeting the outline.
test("region: a cut's copy keeps the huge shapes its blocks list, or their outline alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-copy-big-"));
  let c;
  try {
    const at = { A: [565, 750], B: [566, 750], C: [565, 749], E: [566, 749] };
    const circle = (cx, cy, r) => { const c = []; for (let i = 0; i < 3000; i++) { const a = (2 * Math.PI * i) / 3000; c.push([Math.round((cx + r * Math.cos(a)) * 1e6) / 1e6, Math.round((cy + 0.7 * r * Math.sin(a)) * 1e6) / 1e6]); } c.push(c[0]); return c; };
    const tiles = Object.entries(at).map(([k, cell], i) => {
      const bbox = boxOf(11, ...cell), [x, y] = bbox;
      const records = [0, 1, 2].map((j) => ({ t: "w", id: 100 * (i + 1) + j, tags: { leisure: "park", name: `${k} park ${j}` }, g: square(x + 0.05 + 0.03 * j, y + 0.03, 0.01) }));
      if (k === "B") records.push({ t: "r", id: 7001, tags: { type: "multipolygon", leisure: "park", name: "Big B Park" }, p: [x + 0.09, y + 0.12], b: [x + 0.04, y + 0.085, x + 0.14, y + 0.155], g: { type: "Polygon", coordinates: [circle(x + 0.09, y + 0.12, 0.05)] } });
      return { tip: i + 1, zoom: 11, bbox, records };
    });
    const out = await built(dir, tiles, { kinds: { CUT_KB: "0.5" } });
    // (An L: A, and C and E over it, less B.)
    const rects = [[-80.68, 43.2, -80.51, 43.44], [-80.68, 43.33, -80.34, 43.44]];
    const L = [[[-80.68, 43.2], [-80.51, 43.2], [-80.51, 43.33], [-80.34, 43.33], [-80.34, 43.44], [-80.68, 43.44], [-80.68, 43.2]]];
    const cutDir = join(dir, "cut");
    c = await cutter(out, { outline: { osm: "r1", name: "Ell", geometry: { type: "Polygon", coordinates: L } } });
    assert.match((await c.cut("r1", cutDir, "--no-names", "--kind-index")).said, / features, 3 tiles, /, "not B's");
    const index = JSON.parse(readFileSync(join(cutDir, "index.json")));
    const park = { boxes: index.region.boxes, bbox: index.region.bbox, filter: layerFilter({ tags: { leisure: "park" } }) };
    // (folderFetch: a range the cut hasn't is an error.)
    const cut = await openGoblin("cut", { fetch: await folderFetch(cutDir, "cut") });
    const whole = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    const got = await cut.query(park), want = await whole.query(park);
    assert.ok(got.stats.kinds, "by the copy");
    const big = (fc) => fc.features.find((f) => f.id === "relation/7001");
    assert.ok(big(want) && big(got), "the huge park, from the copy");
    const meets = (b) => rects.some((r) => b[0] <= r[2] && b[2] >= r[0] && b[1] <= r[3] && b[3] >= r[1]);
    const around = (g) => { let b = [180, 90, -180, -90]; JSON.stringify(g.coordinates, (k, v) => { if (Array.isArray(v) && typeof v[0] === "number") b = [Math.min(b[0], v[0]), Math.min(b[1], v[1]), Math.max(b[2], v[0]), Math.max(b[3], v[1])]; return v; }); return b; };
    const inL = (fc) => fc.features.filter((f) => meets(around(f.geometry))).map((f) => `${f.id} ${JSON.stringify(f.geometry).length}`).sort();
    assert.deepEqual(inL(got), inL(want), "in the outline, the same, shapes and all");
  } finally {
    c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// What's in a tile or a block at the region's edge and misses the region isn't kept (tools/furfle
// src/trim.rs): a count is the same by the copy, the tag index or the tiles, and what's left is as it was.
test("region: a cut has no neighbours, however it's read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-trim-"));
  let c, sql, whole;
  try {
    // (Links and members, to be told anew where a record between them is gone.)
    const linked = records.map((r, i) => (r.t === "w" && i % 5 === 0 ? { ...r, pa: [9000 + i, 9500 + i] } : r));
    linked.push({ t: "r", id: 9900, tags: { type: "site", name: "Pair" }, p: [-79.7, 43.3], b: [-79.8, 43.2, -79.6, 43.4], m: [["w", 1, "inner"], ["n", 2, ""]] });
    // (Long routes over its edge, each one's own point well past it: some of the tile's blocks have no others.)
    for (let i = 0; i < 200; i++) {
      const x = -83.9 + (i % 20) * 0.01, y = 41.6 + Math.floor(i / 20) * 0.01;
      linked.push({ t: "r", id: 20000 + 37 * i, tags: { type: "route", route: "bus", name: `Over ${(i * 7919) % 1000}` }, p: [x + 1.75, y + 1.75], b: [x, y, x + 3.5, y + 3.5], m: [["w", 1 + i, ""]] });
    }
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records: linked }], { kinds: { BLOCK_KB: "1", CUT_KB: "0.5" }, block: 500 });
    // (A triangle: half its box is outside it. Its sides are at no record's own.)
    const ring = [[-80.53, 43.02], [-79.05, 43.02], [-79.05, 44.01], [-80.53, 43.02]], cut = join(dir, "cut");
    c = await cutter(out, { outline: { osm: "r1", name: "Tri", geometry: { type: "Polygon", coordinates: [ring] } } });
    await c.cut("r1", cut, "--kind-index");
    // In it: the records whose box meets it, its south-east corner under the long side.
    const box = (r) => r.b ?? (r.g ? [0, 1].map((k) => Math.min(...r.g.coordinates.flat(r.g.type === "Polygon" ? 1 : 0).map((p) => p[k]))).concat([0, 1].map((k) => Math.max(...r.g.coordinates.flat(r.g.type === "Polygon" ? 1 : 0).map((p) => p[k])))) : [...r.p, ...r.p]);
    const meets = (r) => { const [w, s, e, n] = box(r); return e >= -80.53 && w <= -79.05 && n >= 43.02 && s <= 44.01 && Math.max(s, 43.02) <= 43.02 + ((Math.min(e, -79.05) + 80.53) * 0.99) / 1.48; };
    const want = linked.filter(meets), of = (k, v) => want.filter((r) => (v ? r.tags[k] === v : k in r.tags)).length;
    assert.ok(want.length > 20 && want.length < linked.length / 2, `${want.length} of ${linked.length}`);
    sql = await openSql({ cut });
    assert.deepEqual((await sql.query("select region, region_osm from meta")).rows, [["Tri", "r1"]]);
    // (All of it: a cut with nothing outside it.)
    await c.cut([-90, 41, -70, 48], join(dir, "all"), "--kind-index");
    whole = await openSql({ cut: join(dir, "all") });
    assert.equal((await whole.query("select count(*) from pois where lon between -180 and 180")).rows[0][0], linked.length);
    const count = async (where) => (await sql.query(`select count(*) from pois where ${where}`)).rows[0][0], any = "lon between -180 and 180";
    assert.equal(await count(any), want.length);
    for (const [k, v] of [["leisure", "park"], ["amenity", "cafe"], ["amenity", "library"], ["access", "private"], ["route", "bus"]]) {
      assert.equal(await count(`tags ->> '${k}' = '${v}'`), of(k, v), `${k}=${v}, by the copy or the index`);
      assert.equal(await count(`${any} and tags ->> '${k}' || '' = '${v}'`), of(k, v), `${k}=${v}, by the tiles`);
    }
    // (By its id: one kept, one gone.)
    const by = async (s, ids) => (await s.query(`select osm, name, tags, area(shape), lon, lat, shape, members, parents from pois where osm in (${ids.map((i) => `'${i}'`)}) order by osm`)).rows;
    const mine = want.map((r) => `${r.t}${r.id}`);
    assert.deepEqual(await by(sql, mine), await by(whole, mine));
    assert.deepEqual(await by(sql, linked.filter((r) => !meets(r)).slice(0, 5).map((r) => `${r.t}${r.id}`)), []);
    // And the map's reader, by the copy and by the tiles.
    const map = await openGoblin("cut", { fetch: await folderFetch(cut, "cut") }), bbox = [-90, 40, -70, 50];
    for (const f of [layerFilter({ tags: { leisure: "park" } }), (t) => t.leisure === "park"]) {
      assert.equal((await map.query({ bbox, filter: f })).features.length, of("leisure", "park"));
    }
  } finally {
    await sql?.close();
    await whole?.close();
    c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
