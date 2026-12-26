// pois' shapes for later (#860): every row's shape made (and a feature's huge shape, or a
// relation's made from its members, read) only for the rows whose shape SQLite reads. The map's data's side
// (js/goblin/index.js query's later, shapesFor), the reader's (js/sql/reader.js
// laterRows), and the tables' (js/sql/tables.js laterOf), over a fake reader.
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
const { forTests } = await import("../js/sql/reader.js");
const { installTables } = await import("../js/sql/tables.js");
const { shapesAsBin } = await import("../js/sql/shapesql.js");
const { neat, toBin } = await import("../js/sql/shapebin.js");

// A lake of 4000 points (a huge shape), a bus route of ten ways (its shape from them), and
// a café, all with their points in the box.
const ring = [];
for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([-80.5 + 0.2 * Math.cos(a), 43.5 + 0.1 * Math.sin(a)]); }
ring.push(ring[0]);
const ways = Array.from({ length: 10 }, (_, i) => ({ t: "w", id: 100 + i, tags: { highway: "primary" }, g: { type: "LineString", coordinates: [[-80.9 + i * 0.08, 43.4], [-80.82 + i * 0.08, 43.4]] } }));
const records = [
  { t: "w", id: 9, tags: { natural: "water", name: "Lake" }, p: [-80.5, 43.5], b: [-80.7, 43.4, -80.3, 43.6], g: { type: "Polygon", coordinates: [ring] } },
  { t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Route" }, p: [-80.5, 43.4], b: [-80.9, 43.4, -80.1, 43.4], m: ways.map((w) => ["w", w.id, ""]) },
  ...ways,
  { t: "n", id: 1, tags: { amenity: "cafe", name: "Café" }, p: [-80.45, 43.45] },
];

test("sql later: the reader's rows the same, their shapes read only when asked for", async () => {
  const dir = mkdtempSync(join(tmpdir(), "later-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    let mapFetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const local = mapFetch;
    // (Opened here, its reads counted from the query's on: forTests.mapFetch.)
    const fresh = async () => { mapFetch = local; const g = await openGoblin("base", { fetch: (u, o) => mapFetch(u, o) }); mapFetch = (u, o) => forTests.mapFetch(u, o); return g; };
    globalThis.fetch = local;
    const q = { rules: [{ natural: "water" }, { route: "bus" }, { amenity: "cafe" }], bbox: [-80.6, 43.38, -80.4, 43.52], fields: ["osm", "x", "y", "shape", "area"] };
    const cells = (chunk, f) => new TextDecoder().decode(chunk.cols[f].bytes).split("\u0001");
    forTests.use(await fresh());
    const now = (await forTests.pois(q)).chunks[0], nowRead = forTests.spent();
    forTests.use(await fresh());
    const res = await forTests.pois({ ...q, later: true }), later = res.chunks[0], laterRead = forTests.spent();
    const osm = cells(later, "osm");
    assert.deepEqual(osm, cells(now, "osm"));
    assert.deepEqual([...later.cols.x], [...now.cols.x], "the same points");
    assert.deepEqual([...later.cols.y], [...now.cols.y]);
    const rowOf = (id) => osm.indexOf(id);
    assert.ok(later.cols.later.every((v) => v === 1), "every row's shape for later");
    assert.ok(cells(later, "shape").every((v) => v === ""));
    assert.ok(laterRead < nowRead, `less read (${laterRead} < ${nowRead})`);
    // The lake's and the route's, asked for: as they were read whole.
    const rows = [rowOf("w9"), rowOf("r7"), rowOf("n1")];
    const got = await forTests.laterRows({ later: later.later, rows, fields: ["shape", "area"] });
    const back = got.chunks[0];
    assert.deepEqual(got.fields, ["shape", "area"]);
    assert.deepEqual(cells(back, "shape"), rows.map((i) => cells(now, "shape")[i]));
    assert.deepEqual(cells(back, "area"), rows.map((i) => cells(now, "area")[i]));
    assert.ok(JSON.parse(cells(back, "shape")[0]).coordinates[0].length > 3000, "the lake's whole shape");
    assert.equal(cells(back, "shape")[1], "", "the route's: none, the build having made no shape of it (#1090): null, its point its x and y");
    // Not for intersects(): its rows are kept by their shapes.
    forTests.use(await fresh());
    assert.ok(!(await forTests.pois({ ...q, ring: true, later: true })).chunks[0].later);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The tables over a fake reader: six roads, four with their shapes for later.
const line = (x) => ({ type: "LineString", coordinates: [[x, 43.4], [x + 0.01, 43.41], [x + 0.02, 43.4]] });
const feats = Array.from({ length: 6 }, (_, i) => ({ osm: `w${i}`, kind: "highway=primary", x: -80.45 + i * 0.001, y: 43.45, g: line(-80.5 + i * 0.01), area: String(1000 * (i + 1)), later: i % 3 !== 0 }));
const enc = new TextEncoder(), asks = [];
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const PLACE = { type: "Polygon", coordinates: [[[-81, 43], [-80, 43], [-80, 44], [-81, 44], [-81, 43]]] };
const valueOf = (f, k) => (k === "shape" ? JSON.stringify(neat(f.g)) : k === "shape_bin" ? [...toBin(f.g)] : k === "area" ? f.area : String(f[k] ?? ""));
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: PLACE, label: q.place } };
  if (q.rows) {
    asks.push(q.rows);
    const cols = {};
    let bin = null;
    for (const k of q.fields) {
      if (k !== "shape_bin") { cols[k] = q.rows.map((i) => valueOf(feats[i], k)); continue; }
      const each = q.rows.map((i) => valueOf(feats[i], k)), starts = new Int32Array(each.length + 1);
      each.forEach((b, j) => (starts[j + 1] = starts[j] + b.length));
      bin = { starts, ints: Int32Array.from(each.flat()) };
    }
    return { n: q.rows.length, cols, text: {}, bin };
  }
  assert.equal(q.later, true, "the tables ask for later");
  const cols = { later: Int32Array.from(feats, (f) => (f.later ? 1 : 0)) }, text = {};
  let bin = null;
  for (const f of q.fields) {
    if (f === "x" || f === "y") { cols[f] = Int32Array.from(feats, (r) => Math.round(r[f] * 1e7)); continue; }
    if (f === "shape_bin") {
      const each = feats.map((r) => (r.later ? [] : valueOf(r, f))), starts = new Int32Array(feats.length + 1);
      each.forEach((b, i) => (starts[i + 1] = starts[i] + b.length));
      bin = { starts, ints: Int32Array.from(each.flat()) };
      continue;
    }
    const vals = feats.map((r) => (r.later && ["shape", "area"].includes(f) ? "" : valueOf(r, f)));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(feats.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[feats.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: feats.length, cols, text, bin, later: 5, areas: 1, read: 1, unit: "box", done: true, scan: null };
}, []);
const run = (sql) => { asks.length = 0; return db.exec({ sql, rowMode: "array", returnValue: "resultRows" }); };
const HERE = "has_tag(tags, 'highway') and within(geom, 'K')";

test("sql later: a row's shape and size_m2 as if read with it, asked for as SQLite reads them", () => {
  const rows = run(`select osm, shape, size_m2 from pois where ${HERE} order by osm`);
  assert.deepEqual(rows, feats.map((f) => [f.osm, JSON.stringify(neat(f.g)), +f.area]));
  assert.deepEqual(asks.flat().sort(), [1, 2, 4, 5], "each later row asked for once");
  // (shape_bin, the shape functions' own: the same answers.)
  const sql = `select osm, line_length(shape) from pois where ${HERE} order by osm`;
  assert.notEqual(shapesAsBin(sql), sql);
  assert.deepEqual(run(shapesAsBin(sql)), run(sql));
});

test("sql later: a limit's rows' shapes, and few past them", () => {
  run(`select osm, shape from pois where ${HERE} limit 2`);
  // (The second row's, and at most the next later one's: held, from memory, as many rows
  // as the limit asks, so none past them.)
  assert.equal(asks.length, 1);
  assert.equal(asks[0][0], 1, "the second row's");
  assert.ok(asks[0].length <= 2, "at most one past them");
  // Not asked for, its shape not read: no ask.
  run(`select osm, size_m2 > 0 from pois where ${HERE} and osm = 'w0'`);
  assert.deepEqual(asks, []);
});
