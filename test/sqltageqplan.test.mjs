// The spellings of a tag test tageq.js rewrites (#867): each as SQLite has it, and each
// read as its tag (the reader's rule has it), not every feature in the box.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");
const { tagEqAsTagIs } = await import("../js/sql/tageq.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
// Town halls, cafés and parks, some with a leisure tag too.
const feats = [];
for (let i = 0; i < 90; i++) {
  const tags = { amenity: ["townhall", "cafe", "library"][i % 3] };
  if (i % 4 === 1) tags.leisure = "park";
  if (i % 5 === 2) delete tags.amenity, (tags.leisure = "pitch");
  feats.push({ osm: `w${i}`, lon: -80.5 + (i % 30) * 0.001, lat: 43.4 + Math.floor(i / 30) * 0.001, tags });
}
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
const reads = [];
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: BOX, label: q.place } };
  if (q.begin || q.ahead) return { declined: true };
  reads.push(q);
  const [w, s, e, n] = q.bbox;
  const out = feats.filter((f) => f.lon >= w && f.lon <= e && f.lat >= s && f.lat <= n && q.rules.some((r) => Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v)))).map((f) => ({ ...f, kind: Object.entries(f.tags).map(([k, v]) => `${k}=${v}`)[0] }));
  return batch(out, q.fields);
}, []);
db.exec("create table ref(osm text, tags text)");
for (const f of feats) db.exec({ sql: "insert into ref values (?, ?)", bind: [f.osm, JSON.stringify(f.tags)] });
const rows = (sql) => db.exec({ sql, rowMode: "array", returnValue: "resultRows" });

const W = "within(geom, 'K')";
const CASES = [
  [`(tags ->> 'amenity') = 'townhall'`, "amenity", "townhall"],
  [`'townhall' = tags ->> 'amenity'`, "amenity", "townhall"],
  [`json_extract(tags, '$.amenity') = 'townhall'`, "amenity", "townhall"],
  [`tags ->> 'leisure' is not null`, "leisure", "*"],
  [`(tags ->> 'leisure') notnull`, "leisure", "*"],
  [`json_extract(tags, '$.leisure') not null`, "leisure", "*"],
];
// (Each its own place: a read the table keeps isn't read again.)
for (const [n, [cond, k, v]] of CASES.entries()) {
  const W = `within(geom, 'K${n}')`;
  test(`${cond}: as SQLite's, and read as ${k}=${v}`, () => {
    reads.length = 0;
    const got = rows(tagEqAsTagIs(`select osm from pois where ${cond} and ${W} order by osm`));
    assert.deepEqual(got, rows(`select osm from ref where ${cond} order by osm`));
    assert.ok(got.length > 0);
    assert.ok(reads.length > 0 && reads.every((q) => q.rules.every((r) => r[k] === v)), JSON.stringify(reads.map((q) => q.rules)));
  });
}

test("in a select's columns and under not: as SQLite's", () => {
  for (const sql of [
    `select osm, tags ->> 'leisure' is not null, 'park' = tags ->> 'leisure' from pois where ${W} order by osm`,
    `select osm from pois where not (tags ->> 'leisure') notnull and ${W} order by osm`,
    `select osm from pois where not json_extract(tags, '$.leisure') = 'park' and ${W} order by osm`,
  ]) assert.deepEqual(rows(tagEqAsTagIs(sql)), rows(sql.replace("from pois", "from ref").replace(` and ${W}`, "").replace(` where ${W}`, "")), sql);
});
