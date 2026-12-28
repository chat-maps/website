// SPDX-License-Identifier: AGPL-3.0-only
// The SQL engine from code (#726): tools/sql/index.mjs, on a region's cut in a folder and on a
// build read over HTTP: the same answers. (From a terminal: tools/sql-rs, its own tests.)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, cpSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSql } from "../../tools/sql/index.mjs";
import { openEngine } from "../../js/sqlwasm/engine.js";
import { boxOf as gridBox } from "../../js/goblin/tilesbin.js";
import { goblin, served } from "../goblin.helper.mjs";
import { built, cutter } from "./cut.helper.mjs";

const REGION = [-80.6, 43.3, -80.4, 43.5];
const boxOf = ([w, s, e, n]) => JSON.stringify({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
// 40 cafés in the region, 30 far from it.
const cafes = (id, lon, lat, n) => Array.from({ length: n }, (_, i) => ({ t: "n", id: id + i, tags: { amenity: "cafe", name: `Café ${id + i}` }, p: [lon + (i % 10) * 0.005, lat + Math.floor(i / 10) * 0.005] }));
let dir, cut, server, url, asked = 0, live = "";

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sqlapi-"));
  cut = join(dir, "cut");
  const out = await built(dir, [{ tip: 1, zoom: 8, bbox: gridBox(8, 70, 93), records: cafes(1, -80.55, 43.35, 40) }, { tip: 2, zoom: 8, bbox: gridBox(8, 135, 86), records: cafes(1001, 10.05, 50.05, 30) }]);
  // (A real build's index says where its data's from: the table meta.)
  const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
  writeFileSync(join(out, "index.json"), JSON.stringify({ ...index, source: { ...index.source, revision: 125226, timestamp: "2026-12-26T01:00:00.000Z" }, built: { commit: "abc123", dirty: false } }));
  const c = await cutter(out, { places: ["r1\tKitchener\t8\tOntario, Canada\t-80.56,43.37,0.16,0.11\t40\t50"] });
  try { await c.cut(REGION, cut); } finally { c.close(); }
  // (The whole build, by range, as the bucket serves it; its name index the cut's.)
  server = createServer((req, res) => {
    asked++;
    const path = new URL(req.url, "http://x").pathname, site = /^\/site\/goblin\/planet-(names-)?\d+(\/.*)$/.exec(path);
    if (path === "/live.js") return res.writeHead(200).end(live);
    const file = site ? (site[1] ? join(cut, "names", site[2]) : join(dir, "out", site[2])) : path.startsWith("/names/") ? join(cut, path) : join(dir, "out", path);
    if (!existsSync(file)) return res.writeHead(404).end();
    const all = readFileSync(file), m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
    const part = m ? all.subarray(+m[1], +m[2] + 1) : all;
    res.writeHead(m ? 206 : 200, { "content-length": part.length, ...(m && { "content-range": `bytes ${m[1]}-${+m[1] + part.length - 1}/${all.length}` }) }).end(part);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.closeAllConnections(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const CAFES = "select osm, name, geom from pois where tags ->> 'amenity' = :kind and within(geom, :box) order by osm";

test("sql api: a cut and the build it's of, the same rows; the cut with nothing asked of a server", async () => {
  const params = { kind: "cafe", box: boxOf(REGION) };
  const web = await openSql({ goblin: url, names: `${url}/names` });
  try {
    const a = await web.query(CAFES, { params });
    assert.equal(a.rows.length, 40);
    assert.deepEqual(a.columns, ["osm", "name", "geom"]);
    assert.ok(a.bytes > 0 && a.requests > 0 && web.box === null);
    const local = await openSql({ cut });
    try {
      assert.deepEqual(local.box, REGION);
      const before = asked;
      assert.deepEqual((await local.query(CAFES, { params })).rows, a.rows);
      assert.deepEqual((await local.query("select count(*) from names where name like 'café%'")).rows, [[40]]);
      // (Past the cut: what's in it.)
      assert.equal((await local.query(CAFES, { params: { ...params, box: boxOf([-90, 40, 20, 60]) } })).rows.length, 40);
      assert.equal(asked, before);
      assert.equal((await web.query(CAFES, { params: { ...params, box: boxOf([-90, 40, 20, 60]) } })).rows.length, 70);
    } finally { await local.close(); }
  } finally { await web.close(); }
});

test("sql api: queries at once wait their turn, an error is its own query's; parameters, the budget, close", async () => {
  const sql = await openSql({ cut });
  try {
    const r = await Promise.allSettled([sql.query("select 1"), sql.query("select nope"), sql.query("select :a", { params: { a: "x" } }), sql.query("select :a"), sql.query("select @a", { params: { a: 1 } })]);
    assert.deepEqual(r.map((x) => x.value?.rows ?? x.reason.message), [[[1]], "no such column: nope", [["x"]], "no value for :a", "parameters are written :name, not @a"]);
  } finally { await sql.close(); }
  await assert.rejects(sql.query("select 1"), /closed/);
  const web = await openSql({ goblin: url, names: `${url}/names` });
  try {
    await assert.rejects(web.query(CAFES, { params: { kind: "cafe", box: boxOf(REGION) }, budget: 0.00001 }), (e) => e.overBudget && /^over budget/.test(e.message));
    assert.deepEqual((await web.query("select 2")).rows, [[2]]);
  } finally { await web.close(); }
  await assert.rejects(openSql({ cut: join(dir, "src") }), /not a region's cut/);
});

test("sql api: meta, a row of the data itself: a build's, and a cut's own", async () => {
  const meta = async (sql) => { const { columns, rows } = await sql.query("select * from meta"); assert.equal(rows.length, 1); return Object.fromEntries(columns.map((c, i) => [c, rows[0][i]])); };
  const same = { osm_timestamp: "2026-12-26T01:00:00.000Z", osm_revision: 125226, build_commit: "abc123", format: "goblin-15" };
  const web = await openSql({ goblin: url, names: `${url}/names`, cache: 0 }), local = await openSql({ cut });
  try {
    assert.deepEqual(await meta(web), { ...same, build: url.split("/").pop(), region: null, region_osm: null, region_bbox: null, cut_made: null });
    const { build, cut_made, ...rest } = await meta(local), { region } = JSON.parse(readFileSync(join(cut, "index.json"), "utf8"));
    assert.deepEqual(rest, { ...same, region: null, region_osm: null, region_bbox: REGION.join(",") });
    assert.deepEqual([build, cut_made], [region.of.split("/").pop(), region.made]);
    assert.ok(build && Math.abs(Date.now() - Date.parse(cut_made)) < 600000);
    // (With a table's rows: once each.)
    assert.deepEqual((await local.query("select count(*), min(date(m.osm_timestamp)) from pois p, meta m where p.tags ->> 'amenity' = 'cafe'")).rows, [[40, "2026-12-26"]]);
  } finally { await web.close(); await local.close(); }
});

test("sql api: a cut's places, by name, from its own place index", async () => {
  const sql = await openSql({ cut });
  try { assert.deepEqual((await sql.query("select osm_id('Kitchener'), osm_id('Berlin')")).rows, [["r1", null]]); } finally { await sql.close(); }
});

test("sql api: a cut with no name index: its map's data and places, and what needs names says so", async () => {
  const bare = join(dir, "bare");
  cpSync(cut, bare, { recursive: true, filter: (f) => f !== join(cut, "names") });
  const params = { kind: "cafe", box: boxOf(REGION) };
  const [sql, whole] = await Promise.all([openSql({ cut: bare }), openSql({ cut })]);
  try {
    assert.equal(sql.source.guid, "g");
    for (const q of [CAFES, "select osm, popularity from pois where tags ->> 'amenity' = :kind and within(geom, :box) order by popularity desc, osm limit 3", "select osm_id('Kitchener'), count(*) from pois where tags ->> 'amenity' = :kind and within(geom, :box)"])
      assert.deepEqual((await sql.query(q, { params })).rows, (await whole.query(q, { params })).rows, q);
    for (const q of ["select name from names where name like 'café%'", "select * from addresses where number = '5' and street = 'King Street'", "select * from crossings where a like 'king%' and b like 'weber%'"])
      await assert.rejects(sql.query(q), /need a name index, and this region's cut has none/, q);
    // (And goes on after one.)
    assert.equal((await sql.query(CAFES, { params })).rows.length, 40);
  } finally { await Promise.all([sql.close(), whole.close()]); }
  // Added after: there.
  goblin(["names", bare, join(bare, "names")], { env: { ...process.env, BBOX: REGION.join(","), AREAS: "", CROSSINGS: "tiles" }, stdio: "ignore" });
  const again = await openSql({ cut: bare });
  try { assert.deepEqual((await again.query("select count(*) from names where name like 'café%'")).rows, [[40]]); } finally { await again.close(); }
});

test("sql api: the live build as the site says; its reads kept for the next run, free (#1049)", async () => {
  const says = (n) => { live = `// (…)\nexport const LIVE_GOBLIN = "planet-${n}";\nexport const LIVE_NAMES = "planet-names-${n}";\n`; };
  const params = { kind: "cafe", box: boxOf(REGION) }, cacheFile = join(dir, "cache/sql.db");
  const run = async (opts = {}, q = {}) => {
    const sql = await openSql({ site: `${url}/site`, live: `${url}/live.js`, cacheFile, ...opts });
    try { return { build: sql.build, ...(await sql.query(CAFES, { params, ...q })) }; } finally { await sql.close(); }
  };
  says(1);
  const first = await run();
  assert.deepEqual([first.build, first.rows.length, first.kept], ["planet-1", 40, 0]);
  assert.ok(first.bytes > 0);
  let before = asked;
  const again = await run({}, { budget: 1e-9 }); // (nothing read from the network: no budget needed)
  assert.deepEqual([again.rows, again.bytes, again.requests, again.kept], [first.rows, 0, 0, first.bytes]);
  assert.equal(asked - before, 0, "not even which build is live, asked less than an hour ago");
  // (Which was live, asked `ago` seconds ago.)
  const LIVE_FILE = join(dir, "cache/live.json");
  const askedAgo = (ago) => writeFileSync(LIVE_FILE, JSON.stringify({ ...JSON.parse(readFileSync(LIVE_FILE)), at: Math.floor(Date.now() / 1000) - ago }));
  assert.deepEqual(readdirSync(join(dir, "cache")).filter((f) => f.startsWith("live")), ["live.json"]);
  // (What's kept isn't in a plan either: a tag with no kind, planned before it's read.)
  const any = "select osm from pois where has_tag(tags, 'amenity=cafe') and within(geom, :box) order by osm";
  const tag = async (budget) => { const sql = await openSql({ site: `${url}/site`, live: `${url}/live.js`, cacheFile: join(dir, "cache/tag.db") }); try { return await sql.query(any, { params, budget }); } finally { await sql.close(); } };
  await assert.rejects(tag(1e-9), /over budget/);
  const planned = await tag(5);
  assert.equal(planned.rows.length, 40);
  const free = await tag(1e-9);
  assert.deepEqual([free.rows, free.bytes], [planned.rows, 0]);
  // (Not kept: read again.)
  assert.deepEqual([(await run({ cache: 0 })).bytes, (await run({ cache: 0 })).kept], [first.bytes, 0]);
  // A new build live: read, and the last one's deleted.
  says(2);
  askedAgo(3500);
  assert.equal((await run()).build, "planet-1");
  assert.equal((await run({ cache: 0 })).build, "planet-2", "nothing kept: asked");
  askedAgo(3700);
  const next = await run();
  assert.deepEqual([next.build, next.rows, next.bytes, next.kept], ["planet-2", first.rows, first.bytes, 0]);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(cacheFile);
  assert.deepEqual(db.prepare("select distinct substr(path, 1, instr(substr(path, 8), '/') + 6) as b from files order by 1").all().map((r) => r.b), ["goblin/planet-2", "goblin/planet-names-2"]);
  db.close();
  // (An older one, asked for by name: read, kept.)
  assert.deepEqual([(await run({ goblin: "planet-1" })).build, (await run({ goblin: "planet-1", names: "planet-names-2" })).bytes], ["planet-1", 0]);
  // The site not saying: its last answer; none, this checkout's own names.
  live = "";
  askedAgo(9999);
  assert.deepEqual([(await run()).build, JSON.parse(readFileSync(LIVE_FILE)).live], ["planet-2", ["planet-2", "planet-names-2"]], "its last answer, however old");
  writeFileSync(LIVE_FILE, "{ half");
  const { LIVE_GOBLIN } = await import("../../js/shared/live.js");
  await assert.rejects(run(), /HTTP 404/);
  assert.match(LIVE_GOBLIN, /^planet-/);
  before = asked;
  assert.equal((await run({ goblin: "planet-1", names: "planet-names-2" })).kept, first.bytes);
  assert.equal(asked, before);
});

test("sql api: a live build in a format this checkout can't read: update it; one asked for by name, its own error", async () => {
  live = 'export const LIVE_GOBLIN = "planet-3";\nexport const LIVE_NAMES = "planet-names-3";\n';
  const index = join(dir, "out/index.json"), was = readFileSync(index);
  writeFileSync(index, JSON.stringify({ ...JSON.parse(was), format: "goblin-99" }));
  const fails = async (opts) => {
    const sql = await openSql({ site: `${url}/site`, live: `${url}/live.js`, cache: 0, ...opts });
    try { return (await sql.query(CAFES, { params: { kind: "cafe", box: boxOf(REGION) } }).catch((e) => e)).message; } finally { await sql.close(); }
  };
  try {
    assert.match(await fails({}), /^the live data \(planet-3, planet-names-3\) is in a newer format than this checkout reads: update it/);
    assert.match(await fails({ goblin: "planet-3" }), /format goblin-99/);
  } finally { writeFileSync(index, was); }
});

test("sql api: a cut gone through some tiles at a time, asked again: the same rows, and then from memory", async () => {
  // (Twelve tiles, more than are held at once.)
  const tiles = Array.from({ length: 12 }, (_, i) => {
    const bbox = gridBox(8, 68 + (i % 4), 92 + Math.floor(i / 4)), at = (n) => [bbox[0] + 0.1 + n * 0.01, bbox[1] + 0.1];
    return { tip: i + 1, zoom: 8, bbox, records: [...Array(20).keys()].map((n) => ({ t: "n", id: i * 100 + n + 1, tags: { amenity: "cafe", name: `Café ${n}` }, p: at(n) })) };
  });
  const build = await served(tiles), whole = join(dir, "twelve");
  try {
    const all = [Math.min(...tiles.map((t) => t.bbox[0])), Math.min(...tiles.map((t) => t.bbox[1])), Math.max(...tiles.map((t) => t.bbox[2])), Math.max(...tiles.map((t) => t.bbox[3]))];
    const c = await cutter(build.dir);
    try { await c.cut(all, whole, "--no-names"); } finally { c.close(); }
    // (The engine itself: what it asks for, before what reads.js has of it.)
    const reads = [], wasm = new WebAssembly.Module(readFileSync(new URL("../../js/sqlwasm/furfle_sql.wasm", import.meta.url)));
    const sql = openEngine(wasm, (wants) => wants.map(([f, at, n]) => (reads.push(f), readFileSync(join(whole, f)).subarray(at ?? 0, n == null ? undefined : at + n))));
    const q = "select osm, name, lon, lat from pois where tags ->> 'amenity' = 'cafe'", first = sql.query(q).rows;
    assert.equal(first.length, 240);
    assert.deepEqual(sql.query(q).rows, first);
    reads.length = 0;
    assert.deepEqual(sql.query(q).rows, first);
    assert.deepEqual(sql.query("select count(*) from pois where tags ->> 'amenity' = 'cafe'").rows, [[240]]);
    assert.deepEqual(reads, []);
    // (Bounds at a row's own point, the engine's to test alone: as SQLite does, each way, with a + that hides them.)
    const [, , lon, lat] = first[130], held = (v) => (v === lat || v === lon);
    assert.ok(first.some((r) => held(r[2])) && first.some((r) => held(r[3])));
    for (const w of [`lat > ${lat}`, `lat >= ${lat}`, `lat < ${lat}`, `lat <= ${lat}`, `lon > ${lon}`, `lon >= ${lon}`, `lon < ${lon}`, `${lon} >= lon`, `lat = ${lat}`, `lat > ${lat} and lat < ${lat}`, `lon >= ${lon} and lon <= ${lon}`, "lat > null", "lat > -200 and lon < 200"]) {
      const n = (w) => sql.query(`select count(*) from pois where tags ->> 'amenity' = 'cafe' and ${w}`).rows[0][0], hid = w.replace(/\b(lat|lon)\b/g, "+$1");
      assert.equal(n(w), n(hid), w);
      assert.equal(sql.query(`select count(*) from pois where lat > -200 and ${w}`).rows[0][0], n(hid), `no tag: ${w}`);
    }
    // (Text: a number, as it is to a real column. A + would have it text.)
    assert.deepEqual(["lat > '1'", "lat < '1'"].map((w) => sql.query(`select count(*) from pois where tags ->> 'amenity' = 'cafe' and ${w}`).rows[0][0]), [240, 0]);
  } finally { build.close(); }
});
