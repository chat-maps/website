// nearest() over a wide radius (#858): its cells grow with the circle, so a search that
// has to go far for something sparse asks the reader a few times, not once per 1 km cell
// (a 100 km circle had been tens of thousands of requests). And it finds what it did.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");

// Hospitals: one 52 km east of the point, two further; cafés: a grid near it.
const feats = [
  { osm: "n1", lon: 0.47, lat: 0, tags: { amenity: "hospital", name: "far" } },
  { osm: "n2", lon: 0.9, lat: 0.1, tags: { amenity: "hospital", name: "further" } },
  { osm: "n3", lon: -1.5, lat: 0.2, tags: { amenity: "hospital", name: "furthest" } },
];
for (let i = 0; i < 400; i++) feats.push({ osm: `n${100 + i}`, lon: -0.01 + (i % 20) * 0.001, lat: -0.01 + Math.floor(i / 20) * 0.001, tags: { amenity: "cafe", name: `c${i}` } });

function batch(rows, fields) {
  const cols = {}, text = {}, enc = new TextEncoder();
  for (const f of fields) {
    if (f === "x" || f === "y") { cols[f] = Int32Array.from(rows, (r) => Math.round((f === "x" ? r.lon : r.lat) * 1e7)); continue; }
    const vals = rows.map((r) => (f === "tags" ? JSON.stringify(r.tags) : f === "name" ? r.tags.name ?? "" : String(r[f] ?? "")));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, areas: 1, read: 1, unit: "area", done: true, scan: null };
}
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const scans = [];
let asks = 0;
installTables(sqlite3, db, (q) => {
  if (q.begin || q.ahead) return { declined: true };
  asks++;
  const [w, s, e, n] = q.bbox;
  const out = [];
  for (const f of feats) {
    if (f.lon < w || f.lon > e || f.lat < s || f.lat > n) continue;
    for (const r of q.rules) if (Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v))) { const k = Object.keys(r)[0]; out.push({ ...f, kind: `${k}=${f.tags[k]}` }); }
  }
  return batch(out, q.fields);
}, scans);
const PT = JSON.stringify({ type: "Point", coordinates: [0, 0] });
const run = (sql) => { asks = 0; scans.length = 0; return db.exec({ sql, bind: [PT], rowMode: "array", returnValue: "resultRows" }); };

test("nearest(): something sparse 52 km off, in a 100 km circle, in a few reads", () => {
  const rows = run("select name, round(distance / 1000) from nearest('amenity=hospital', ?, 1, 100000)");
  assert.deepEqual(rows, [["far", 52]]);
  assert.ok(asks < 500, `${asks} reads`);
});

test("nearest(): k of them, nearest first; none past metres", () => {
  assert.deepEqual(run("select name from nearest('amenity=hospital', ?, 3, 300000)").map((r) => r[0]), ["far", "further", "furthest"]);
  assert.deepEqual(run("select name from nearest('amenity=hospital', ?, 3, 50000)"), []);
});

test("nearest(): close by, the same as every one's distance, sorted", () => {
  const got = run("select name from nearest('amenity=cafe', ?, 25, 2000)").map((r) => r[0]);
  const all = feats.filter((f) => f.tags.amenity === "cafe").map((f) => [f.tags.name, Math.hypot(f.lon, f.lat)]).sort((a, b) => a[1] - b[1]).slice(0, 25).map((x) => x[0]);
  assert.deepEqual(new Set(got), new Set(all));
});

// A query's cells kept for the next (a grid's rerun asked the reader for each again): the
// same answers, no reads.
test("nearest(): run again, its cells from the last run, no reads", () => {
  const sql = "select osm, name, round(distance) from nearest('amenity=cafe', ?, 5, 2000) order by 3, 1";
  const first = run(sql), n = asks;
  assert.ok(n > 0);
  assert.deepEqual(run(sql), first);
  assert.equal(asks, 0);
  // (Another kind's: read.)
  run("select osm, name from nearest('amenity=hospital', ?, 1, 100000)");
  assert.ok(asks > 0);
});
