// pois' order by popularity desc with a kind (#869): the most popular rows first, from the
// by-kind copy's blocks that may have them (its refs say the most "@pop" their rows have:
// goblin-rs kinds with QRANK; js/goblin/index.js biggest, by "pop"), not every row read and
// sorted. The reader's side over a build; the tables' over a fake reader.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
globalThis.postMessage = () => {};
const { openGoblin } = await import("../js/goblin/index.js");
const { forTests, popOf } = await import("../js/sql/reader.js");
const { tagsRewritten } = await import("../js/sql/tageq.js");
const { installTables } = await import("../js/sql/tables.js");
const { filterFor } = await import("../js/shared/filters.js");

// 400 museums over a few degrees, most with a wikidata item of some rank, and as many parks.
let seed = 11;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const records = [], csv = ["Entity,QRank"];
for (let i = 0; i < 800; i++) {
  const museum = i % 2 === 0, q = 100 + i;
  const tags = museum ? { tourism: "museum", name: `Museum ${i}` } : { leisure: "park", name: `Park ${i}` };
  if (i % 10 !== 0) { tags.wikidata = `Q${q}`; csv.push(`Q${q},${Math.round(10 ** (1 + 6 * rand()))}`); }
  records.push({ t: "n", id: 1000 + i, tags, p: [-81.8 + 2.6 * rand(), 42.2 + 2.6 * rand()] });
}
// And buildings, one with a kind's key: the copy holds some of theirs (covers), none a museum.
for (let i = 0; i < 200; i++) {
  const x = -81.8 + 2.6 * rand(), y = 42.2 + 2.6 * rand(), d = 0.0002;
  records.push({ t: "w", id: 5000 + i, tags: { building: "yes", ...(i ? {} : { power: "substation" }) }, g: { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } });
}

const build = (qrank) => {
  const dir = mkdtempSync(join(tmpdir(), "popular-"));
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
  writeFileSync(join(dir, "qrank.csv"), csv.join("\n") + "\n");
  const out = join(dir, "out"), env = { ...process.env, JOBS: "1" };
  if (qrank) env.QRANK = join(dir, "qrank.csv"); else delete env.QRANK;
  goblin(["themed", join(dir, "src"), out], { env, stdio: "ignore" });
  // (Small blocks and pieces: many of each, as a country's are.)
  goblin(["kinds", join(dir, "src"), out], { env: { ...env, BLOCK_KB: "1", DIR_KB: "0.5", ROOT: "4", TOP: "4", CAP: "1", CAP_BLOCK: "1", CELL_MAX: "2000" }, stdio: "ignore" });
  const asked = [];
  const fetch = async (url, opts) => {
    asked.push(url.slice("base/".length).split("?")[0]);
    const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  let via = fetch;
  const open = async (o = {}) => { via = fetch; const g = await openGoblin("base", { fetch: (u, x) => via(u, x), ...o }); via = (u, x) => forTests.mapFetch(u, x); return g; };
  globalThis.fetch = fetch;
  return { dir, open, asked };
};
const cells = (chunk, f) => new TextDecoder().decode(chunk.cols[f].bytes).split("\u0001");

test("sql popular: the most popular museums first, as every museum sorted, from fewer of the copy's blocks", async () => {
  const { dir, open } = build(true);
  try {
    const blocks = new Set();
    const fresh = async () => {
      const g = await open({ kinds: 0, choose: false }), query = g.query;
      g.query = async (q) => { const fc = await query.call(g, q); for (const [label] of fc.stats.reads) if (/\|kb\d+$/.test(label)) blocks.add(label); return fc; };
      return g;
    };
    const q = { rules: [{ tourism: "museum" }], bbox: [-82, 42, -79, 45], fields: ["osm", "flags"], later: true };
    forTests.use(await fresh());
    const all = (await forTests.pois(q)).chunks[0], allBlocks = blocks.size;
    blocks.clear();
    const want = cells(all, "osm").map((osm, i) => [osm, +cells(all, "flags")[i] >> 2]).sort((a, b) => b[1] - a[1]);
    assert.equal(want.length, 400);
    assert.ok(want[0][1] > 30 && want.at(-1)[1] === 0, `ranks from QRank (${want[0][1]} .. ${want.at(-1)[1]})`);
    forTests.use(await fresh());
    let res = await forTests.pois({ ...q, biggest: "pop", limit: 5 });
    const firstBlocks = blocks.size;
    const got = [];
    const take = (r) => { const c = r.chunks[0]; cells(c, "osm").forEach((osm, i) => osm && got.push([osm, +cells(c, "flags")[i] >> 2])); };
    take(res);
    assert.ok(got.length >= 5, `at least the limit (${got.length})`);
    assert.deepEqual(got.map(([, p]) => p), want.slice(0, got.length).map(([, p]) => p), "the most popular, in order");
    assert.ok(firstBlocks <= 8 && allBlocks > 20, `few of the copy's blocks for them (${firstBlocks} of every museum's ${allBlocks})`);
    while (!res.done) { res = await forTests.more({ scan: res.scan }); take(res); }
    assert.deepEqual(got.map(([, p]) => p), want.map(([, p]) => p));
    assert.equal(new Set(got.map(([osm]) => osm)).size, 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sql popular: a page's first query reads only the by-kind copy, no ranks and no tiles", async () => {
  const { dir, asked } = build(true);
  try {
    const covers = JSON.parse(readFileSync(join(dir, "out/kinds.json"))).covers;
    assert.ok(covers.buildings?.includes("power") && !covers.buildings.includes("tourism"), JSON.stringify(covers));
    // (The map's data not opened yet: before, the name index's ranks were read for it.)
    forTests.cold("base");
    const res = await forTests.pois({ rules: [{ tourism: "museum" }], bbox: [-82, 42, -79, 45], fields: ["osm", "flags"], later: true, biggest: "pop", limit: 5 });
    assert.ok(res.chunks[0].n >= 5);
    assert.deepEqual([...new Set(asked)].filter((f) => f !== "index.json" && !f.startsWith("kinds.")), [], "no building's a museum, as the build says: no tiles asked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sql popular: a copy built without QRANK can't say, so the walk is none", async () => {
  const { dir, open } = build(false);
  try {
    const g = await open({ kinds: 0, choose: false });
    const walk = await g.biggest({ bbox: [-82, 42, -79, 45], filter: filterFor(["rules", [{ tourism: "museum" }]]), points: true, tagsApart: true }, popOf, "pop");
    assert.equal(walk, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The tables: order by popularity desc with a tag, asked for as biggest by "pop".
const enc = new TextEncoder(), asks = [];
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const feats = [["n1", 5], ["n2", 60], ["n3", 0], ["n4", 31]];
const PLACE = { type: "Polygon", coordinates: [[[-81, 43], [-80, 43], [-80, 44], [-81, 44], [-81, 43]]] };
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: PLACE, label: q.place } };
  asks.push(q);
  const rows = q.biggest === "pop" ? [...feats].sort((a, b) => b[1] - a[1]) : feats;
  const cols = { x: Int32Array.from(rows, () => -805000000), y: Int32Array.from(rows, () => 434500000) }, text = {};
  for (const f of q.fields) {
    if (f === "x" || f === "y") continue;
    const vals = rows.map(([osm, pop]) => (f === "osm" ? osm : f === "flags" ? String(pop << 2) : f === "area" ? "1" : ""));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, areas: 1, read: 1, unit: "box", done: true, scan: null };
}, []);
const run = (sql) => { asks.length = 0; return db.exec({ sql: tagsRewritten(db, sql), rowMode: "array", returnValue: "resultRows" }); };

test("sql popular: order by popularity desc with a tag, the reader's order", () => {
  for (const where of ["tags ->> 'tourism' = 'museum' and within(geom, 'K')", "tags ->> 'tourism' = 'museum'"]) {
    assert.deepEqual(run(`select osm, popularity from pois where ${where} order by popularity desc limit 3`), [["n2", 60], ["n4", 31], ["n1", 5]], where);
    assert.equal(asks.find((q) => q.rules)?.biggest, "pop", where);
  }
  // (An in's, as #880's by size: all its values at once.)
  assert.deepEqual(run(`select osm, popularity from pois where tags ->> 'tourism' in ('museum', 'gallery') and within(geom, 'K') order by popularity desc limit 3`), [["n2", 60], ["n4", 31], ["n1", 5]]);
  assert.equal(asks.find((q) => q.rules)?.biggest, "pop", "an in's");
  // (By size, as before; ascending, SQLite's.)
  run(`select osm from pois where tags ->> 'tourism' = 'museum' and within(geom, 'K') order by size_m2 desc limit 3`);
  assert.equal(asks.find((q) => q.rules).biggest, true);
  assert.deepEqual(run(`select osm from pois where tags ->> 'tourism' = 'museum' and within(geom, 'K') order by popularity limit 2`), [["n3"], ["n1"]]);
  assert.ok(!asks.find((q) => q.rules).biggest);
});
