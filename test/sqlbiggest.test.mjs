// pois' order by size_m2 desc with a kind and a limit (#856): the biggest rows first, from
// the by-kind copy's blocks that may have them (its refs say the most their rows' can be:
// goblin-rs kinds most_size; js/goblin/index.js biggest), not every row read and sorted.
// The reader's side (js/sql/reader.js pois' biggest) over a build, and the tables' (js/sql/
// tables.js: the order SQLite's, consumed) over a fake reader.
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
const { forTests, sizeOf } = await import("../js/sql/reader.js");
const { tagsRewritten } = await import("../js/sql/tageq.js");
const { installTables } = await import("../js/sql/tables.js");

// 400 lakes of every size over a few degrees, one of them huge (4000 points: its shape read
// apart), and as many parks.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const circle = (x, y, r, n) => Array.from({ length: n + 1 }, (_, i) => [x + r * Math.cos((i % n) / n * 2 * Math.PI), y + 0.7 * r * Math.sin((i % n) / n * 2 * Math.PI)]);
const box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const records = [];
for (let i = 0; i < 800; i++) {
  const x = -81.8 + 2.6 * rand(), y = 42.2 + 2.6 * rand(), r = 0.0005 * 2 ** (8 * rand());
  const ring = circle(x, y, r, i === 5 ? 4000 : 8);
  records.push({ t: "w", id: 1000 + i, tags: i % 2 ? { leisure: "park", name: `Park ${i}` } : { natural: "water", water: "lake", name: `Lake ${i}` }, p: [x, y], b: box(ring), g: { type: "Polygon", coordinates: [ring] } });
}

const build = (kinds) => {
  const dir = mkdtempSync(join(tmpdir(), "biggest-"));
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
  const out = join(dir, "out");
  goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
  // (Small blocks and pieces: many of each, as a country's are.)
  if (kinds) goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, JOBS: "1", BLOCK_KB: "1", DIR_KB: "0.5", ROOT: "4", TOP: "4", CAP: "1", CAP_BLOCK: "1", CELL_MAX: "2000" }, stdio: "ignore" });
  const fetch = async (url, opts) => {
    const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  // (Opened with its own reads, then its reads counted as a query's: forTests.mapFetch.)
  let via = fetch;
  const open = async (o = {}) => { via = fetch; const g = await openGoblin("base", { fetch: (u, x) => via(u, x), ...o }); via = (u, x) => forTests.mapFetch(u, x); return g; };
  globalThis.fetch = fetch;
  return { dir, open };
};
const cells = (chunk, f) => new TextDecoder().decode(chunk.cols[f].bytes).split("\u0001");

test("sql biggest: the biggest lakes first, as every lake sorted, from fewer of the copy's blocks", async () => {
  const { dir, open } = build(true);
  try {
    // (The copy, both: one tile here, which a real box's thousands aren't. Its blocks
    // counted, not its bytes: here they're near enough to be read in one.)
    const blocks = new Set();
    const fresh = async () => {
      const g = await open({ kinds: 0, choose: false }), query = g.query;
      g.query = async (q) => { const fc = await query.call(g, q); for (const [label] of fc.stats.reads) if (/\|kb\d+$/.test(label)) blocks.add(label); return fc; };
      return g;
    };
    const q = { rules: [{ natural: "water", water: "lake" }], bbox: [-82, 42, -79, 45], fields: ["osm", "area"], later: true };
    forTests.use(await fresh());
    const all = (await forTests.pois(q)).chunks[0], allBlocks = blocks.size;
    blocks.clear();
    // (Every lake's size: its huge one's, the build's, the same as its shape's.)
    const sizes = cells(all, "osm").map((osm, i) => [osm, +cells(all, "area")[i]]);
    const want = sizes.sort((a, b) => b[1] - a[1] || 0);
    assert.equal(want.length, 400);
    forTests.use(await fresh());
    let res = await forTests.pois({ ...q, biggest: true, limit: 5 });
    const firstBlocks = blocks.size;
    const got = [];
    const take = (r) => { const c = r.chunks[0]; cells(c, "osm").forEach((osm, i) => osm && got.push([osm, +cells(c, "area")[i]])); };
    take(res);
    assert.ok(got.length >= 5, `at least the limit (${got.length})`);
    assert.deepEqual(got.map(([, s]) => s), want.slice(0, got.length).map(([, s]) => s), "the biggest, in order");
    assert.ok(firstBlocks <= 8 && allBlocks > 20, `few of the copy's blocks for them (${firstBlocks} of every lake's ${allBlocks})`);
    // And the rest, when SQLite asks: every lake once, all in order.
    while (!res.done) { res = await forTests.more({ scan: res.scan }); take(res); }
    assert.deepEqual(got.map(([, s]) => s), want.map(([, s]) => s));
    assert.equal(new Set(got.map(([osm]) => osm)).size, 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sql biggest: two kinds at once (#880), the biggest of either first, each once", async () => {
  const { dir, open } = build(true);
  try {
    const q = { rules: [{ natural: "water" }, { leisure: "park" }], bbox: [-82, 42, -79, 45], fields: ["osm", "area"], later: true };
    forTests.use(await open({ kinds: 0, choose: false }));
    const all = (await forTests.pois(q)).chunks[0];
    const want = cells(all, "osm").map((osm, i) => [osm, +cells(all, "area")[i]]).sort((a, b) => b[1] - a[1]);
    assert.equal(want.length, 800);
    forTests.use(await open({ kinds: 0, choose: false }));
    let res = await forTests.pois({ ...q, biggest: true, limit: 5 });
    const got = [];
    const take = (r) => { const c = r.chunks[0]; cells(c, "osm").forEach((osm, i) => osm && got.push([osm, +cells(c, "area")[i]])); };
    take(res);
    assert.ok(got.length >= 5);
    while (!res.done) { res = await forTests.more({ scan: res.scan }); take(res); }
    assert.deepEqual(got.map(([, s]) => s), want.map(([, s]) => s), "every lake and park, biggest first");
    assert.equal(new Set(got.map(([osm]) => osm)).size, 800, "each once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sql biggest: without a by-kind copy, every row read, then in that order", async () => {
  const { dir, open } = build(false);
  try {
    forTests.use(await open());
    const res = await forTests.pois({ rules: [{ leisure: "park" }], bbox: [-82, 42, -79, 45], fields: ["osm", "area"], later: true, biggest: true, limit: 3 });
    assert.equal(res.done, true);
    const sizes = cells(res.chunks[0], "area").map(Number);
    assert.equal(sizes.length, 400);
    assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The tables: a fake reader whose rows come in the order it says. Order by size_m2 desc
// with a kind and a limit: its order, asked for as biggest. Any other order: SQLite's.
const enc = new TextEncoder(), asks = [];
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const feats = [["w1", 50], ["w2", 900], ["w3", 10], ["w4", 300]];
const PLACE = { type: "Polygon", coordinates: [[[-81, 43], [-80, 43], [-80, 44], [-81, 44], [-81, 43]]] };
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: PLACE, label: q.place } };
  asks.push(q);
  // (Biggest first, if asked; else as they are.)
  const rows = q.biggest ? [...feats].sort((a, b) => b[1] - a[1]) : feats;
  const cols = { x: Int32Array.from(rows, () => -805000000), y: Int32Array.from(rows, () => 434500000) }, text = {};
  for (const f of q.fields) {
    if (f === "x" || f === "y") continue;
    const vals = rows.map(([osm, size]) => (f === "osm" ? osm : f === "area" ? String(size) : f === "kind" ? "natural=water" : ""));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, areas: 1, read: 1, unit: "box", done: true, scan: null };
}, []);
const run = (sql) => { asks.length = 0; return db.exec({ sql: tagsRewritten(db, sql), rowMode: "array", returnValue: "resultRows" }); };
const HERE = "tags ->> 'natural' = 'water' and within(geom, 'K')";

test("sql biggest: order by size_m2 desc with a kind and a limit, the reader's order", () => {
  assert.deepEqual(run(`select osm, size_m2 from pois where ${HERE} order by size_m2 desc limit 3`), [["w2", 900], ["w4", 300], ["w1", 50]]);
  assert.equal(asks.filter((q) => q.rules).length, 1);
  assert.ok(asks.find((q) => q.rules).biggest, "asked for biggest");
  // (Without a limit SQLite can say, the same: a condition of SQLite's own, so the limit
  // isn't said, or no limit at all.)
  assert.deepEqual(run(`select osm, size_m2 from pois where ${HERE} and length(osm) > 0 order by size_m2 desc limit 3`), [["w2", 900], ["w4", 300], ["w1", 50]]);
  assert.ok(asks.find((q) => q.rules).biggest, "asked for biggest, with a condition of SQLite's");
  assert.deepEqual(run(`select osm, size_m2 from pois where ${HERE} order by size_m2 desc`), [["w2", 900], ["w4", 300], ["w1", 50], ["w3", 10]]);
  // (Not ascending, nor by another column: SQLite sorts, as ever.)
  for (const order of ["size_m2 limit 3", "size_m2 + 0 desc limit 3", "osm desc limit 3"]) {
    const rows = run(`select osm, size_m2 from pois where ${HERE} order by ${order}`);
    assert.ok(!asks.find((q) => q.rules)?.biggest, order);
    assert.equal(rows.length, /limit/.test(order) ? 3 : 4, order);
  }
  assert.deepEqual(run(`select osm from pois where ${HERE} order by size_m2 limit 2`), [["w3"], ["w1"]]);
  // (An in's, #880: its values at once, one read of them all, biggest first.)
  for (const where of ["tags ->> 'natural' in ('water', 'wetland')", "(tags ->> 'natural' = 'water' or tags ->> 'natural' = 'wetland')"]) {
    assert.deepEqual(run(`select osm, size_m2 from pois where ${where} and within(geom, 'K') order by size_m2 desc limit 3`), [["w2", 900], ["w4", 300], ["w1", 50]], where);
    const q = asks.filter((x) => x.rules);
    assert.equal(q.length, 1, `one read (${where})`);
    assert.ok(q[0].biggest, `biggest (${where})`);
    assert.deepEqual(q[0].rules, [{ natural: "water" }, { natural: "wetland" }], where);
  }
  // (Without the order: a value at a time, as before.)
  run(`select osm from pois where tags ->> 'natural' in ('water', 'wetland') and within(geom, 'K')`);
  assert.equal(asks.filter((x) => x.rules).length, 2, "an in's, a value at a time");
});

test("sql biggest: anywhere, by a kind key's tag, the world's biggest first, as that kind", () => {
  // (Not by the tag index's blocks: they're in its order, not the sizes', and SQLite would
  // take them as sorted.)
  assert.deepEqual(run(`select osm, size_m2 from pois where tags ->> 'natural' = 'water' order by size_m2 desc limit 3`), [["w2", 900], ["w4", 300], ["w1", 50]]);
  const q = asks.find((x) => x.rules);
  assert.ok(q.biggest, "asked for biggest");
  assert.ok(!q.tagged, "as the kind, not by the tag index");
  assert.deepEqual(q.bbox, [-180, -90, 180, 90]);
});
