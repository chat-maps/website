// pois' name is not null and name <> … (#855): the table's to test, so a limit with them
// reaches the read (SQLite hands a table its limit only when every condition is the
// table's). Each answer checked against the same rows in a plain SQLite table.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
// Lakes, most unnamed; a few named, one "Mud Lake" twice.
const feats = [];
for (let i = 0; i < 200; i++) feats.push({ osm: `w${i}`, lon: -80.5 + (i % 20) * 0.001, lat: 43.4 + Math.floor(i / 20) * 0.001, tags: { water: "lake", ...(i % 7 === 3 ? { name: i % 2 ? "Mud Lake" : `Lake ${i}` } : {}) } });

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
const scans = [], reads = [];
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: BOX, label: q.place } };
  if (q.begin || q.ahead) return { declined: true };
  reads.push(q);
  const [w, s, e, n] = q.bbox;
  const out = feats.filter((f) => f.lon >= w && f.lon <= e && f.lat >= s && f.lat <= n && q.rules.some((r) => Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v)))).map((f) => ({ ...f, kind: `water=${f.tags.water}` }));
  return batch(out, q.fields);
}, scans);
db.exec("create table ref(kind text, name text, osm text)");
for (const f of feats) db.exec({ sql: "insert into ref values (?, ?, ?)", bind: [`water=${f.tags.water}`, f.tags.name ?? null, f.osm] });
// (pois' kind is its hidden _tag now, #868: the read's tag, as kind was. a.kind's value, a
// row's own: osm_summary(a.tags). Its like: has_tag's key.)
const asTag = (sql) => sql.replace("b.kind = a.kind", "b._tag = osm_summary(a.tags)").replace(/\b(\w+\.)?kind like '([^=']+)=%'/g, (_, a, k) => `has_tag(${a || ""}tags, '${k}')`).replace(/\b(\w+\.)?kind\b/g, "$1_tag");
const run = (sql) => { scans.length = 0; reads.length = 0; return db.exec({ sql: asTag(sql), rowMode: "array", returnValue: "resultRows" }); };
const asRef = (sql) => sql.replace(/\bpois\b/g, "ref").replace(/\s+and\s+within\(\w*\.?geom, 'K'\)/g, "");

const QUERIES = [
  "select osm, name from pois where kind = 'water=lake' and within(geom, 'K') and name is not null order by osm",
  "select osm from pois where kind = 'water=lake' and within(geom, 'K') and name <> '' order by osm",
  "select osm from pois where kind = 'water=lake' and within(geom, 'K') and name <> 'Mud Lake' order by osm",
  "select count(*), count(name) from pois where kind = 'water=lake' and within(geom, 'K') and name is not null and name <> 'Mud Lake'",
  "select count(*) from pois where kind = 'water=lake' and within(geom, 'K') and name is null",
  // (A join's <>, the outer row's name: as SQLite's.)
  "select a.osm, count(*) from pois a join pois b on b.kind = 'water=lake' and within(b.geom, 'K') and b.name <> a.name where a.kind = 'water=lake' and within(a.geom, 'K') and a.name is not null group by a.osm order by a.osm",
];
for (const sql of QUERIES) {
  test(`name tests, as SQLite's: ${sql.slice(0, 90)}`, () => {
    assert.deepEqual(run(sql), db.exec({ sql: asRef(sql), rowMode: "array", returnValue: "resultRows" }));
  });
}

test("a limit with name is not null reaches the read, and the rows are named", () => {
  const rows = run("select osm, name from pois where kind = 'water=lake' and within(geom, 'K') and name is not null limit 5");
  assert.equal(rows.length, 5);
  assert.ok(rows.every(([, n]) => n), JSON.stringify(rows));
  assert.equal(reads[0].limit, 5, JSON.stringify(reads[0]));
});

test("<> NULL matches nothing, and reads nothing", () => {
  assert.deepEqual(run("select osm from pois where kind = 'water=lake' and within(geom, 'K') and name <> null"), []);
  assert.equal(reads.length, 0);
});
