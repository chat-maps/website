// SPDX-License-Identifier: AGPL-3.0-only
// SQL from code and a terminal (#726): tools/sql/index.mjs and cli.mjs, on a region's cut in
// a folder and on a build read over HTTP: the same answers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { cutRegion, cutNames, folderFetch } from "../tools/goblin/region.mjs";
import { openSql, toCSV } from "../tools/sql/index.mjs";
import { goblin, goblinRs, cellFile } from "./goblin.helper.mjs";

const CLI = fileURLToPath(new URL("../tools/sql/cli.mjs", import.meta.url));
const REGION = [-80.6, 43.3, -80.4, 43.5];
const boxOf = ([w, s, e, n]) => JSON.stringify({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
// 40 cafés in the region, 30 far from it.
const cafes = (id, lon, lat, n) => Array.from({ length: n }, (_, i) => ({ t: "n", id: id + i, tags: { amenity: "cafe", name: `Café ${id + i}` }, p: [lon + (i % 10) * 0.005, lat + Math.floor(i / 10) * 0.005] }));
let dir, cut, server, url, asked = 0;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sqlcli-"));
  cut = join(dir, "cut");
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  const tiles = [{ tip: 1, zoom: 12, bbox: REGION, rs: cafes(1, -80.55, 43.35, 40) }, { tip: 2, zoom: 12, bbox: [10, 50, 10.2, 50.2], rs: cafes(1001, 10.05, 50.05, 30) }];
  for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.gz`), gzipSync(JSON.stringify(t.rs)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map(({ rs, ...t }) => ({ ...t, features: rs.length })) }));
  goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
  const build = await folderFetch(join(dir, "out"), "base");
  const places = { "https://h/latest.json": Buffer.from(JSON.stringify({ url: "https://h/places-1.bin", cells: "cells-1.bin", source: "osm", timestamp: "t" })), "https://h/cells-1.bin": cellFile(["r1\tKitchener\t8\tOntario, Canada\t-80.56,43.37,0.16,0.11\t40\t50"]) };
  const fetch = async (u, init) => {
    if (!places[u]) return build(u, init);
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
    return m ? new Response(places[u].subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(places[u]);
  };
  await cutRegion("base", REGION, cut, { fetch, places: "https://h/latest.json", boundaries: null });
  cutNames(cut, REGION, { bin: goblinRs() });
  // (The whole build, by range, as the bucket serves it; its name index the cut's.)
  server = createServer((req, res) => {
    asked++;
    const path = new URL(req.url, "http://x").pathname, file = path.startsWith("/names/") ? join(cut, path) : join(dir, "out", path);
    if (!existsSync(file)) return res.writeHead(404).end();
    const all = readFileSync(file), m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
    const part = m ? all.subarray(+m[1], +m[2] + 1) : all;
    res.writeHead(m ? 206 : 200, { "content-length": part.length }).end(part);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.closeAllConnections(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const CAFES = "select osm, name, geom from pois where tags ->> 'amenity' = :kind and within(geom, :box) order by osm";
const cli = (args, input) => new Promise((done) => {
  const p = execFile(process.execPath, [CLI, ...args], (e, out, err) => done({ code: e?.code ?? 0, out, err }));
  p.stdin.end(input ?? "");
});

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

test("sql api: a cut's places, by name, from its own place index", async () => {
  const sql = await openSql({ cut });
  try { assert.deepEqual((await sql.query("select osm_id('Kitchener'), osm_id('Berlin')")).rows, [["r1", null]]); } finally { await sql.close(); }
});

test("sql cli: csv, json, geojson; a query from stdin; errors on stderr, exit 1", async () => {
  const args = ["--cut", cut, "--param", "kind=cafe", "--param", `box=${boxOf(REGION)}`];
  const q = `${CAFES} limit 2`;
  const [csv, json, geo, stdin, bad, format, none, noShape] = await Promise.all([
    cli([...args, q]), cli([...args, "--format", "json", q]), cli([...args, "--format", "geojson", q]), cli([...args, "-"], q),
    cli(["--cut", cut, "select nope"]), cli(["--format", "xml", "select 1"]), cli([]), cli(["--cut", cut, "--format", "geojson", "select 1 as a"]),
  ]);
  const rows = json.out.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.osm), ["n1", "n10"]);
  assert.equal(csv.out, toCSV(["osm", "name", "geom"], rows.map((r) => [r.osm, r.name, r.geom])));
  assert.equal(stdin.out, csv.out);
  assert.match(csv.err, /^2 rows · [\d.]+ s · [\d.]+ MB read\n$/);
  const fc = JSON.parse(geo.out);
  assert.deepEqual(fc.features.map((f) => [f.properties.name, f.geometry.type]), [["Café 1", "Point"], ["Café 10", "Point"]]);
  for (const [r, why] of [[bad, /^no such column: nope\n$/], [format, /csv, json or geojson/], [none, /^usage:/], [noShape, /no shapes/]]) {
    assert.deepEqual([r.code, r.out], [1, ""]);
    assert.match(r.err, why);
  }
});
