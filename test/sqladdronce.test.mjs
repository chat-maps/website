// The SQL page's addresses: an address a row (#1019). The index has a row for each number
// an address stands for ("54-56": 54, 56 and 54-56; "404;406": each), so a number finds
// it (names search); a read of a box has each address once all the same.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");
const { houseNumbers, norm } = await import("../js/shared/filters.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
const addrs = [
  { number: "54-56", street: "Queen Street North", lon: -80.49, lat: 43.44 },
  { number: "404;406", street: "King Street", lon: -80.5, lat: 43.45 },
  { number: "35", street: "Dekay Street", lon: -80.51, lat: 43.46 },
  // (Another address with the same number and street, elsewhere: its own row.)
  { number: "35", street: "Dekay Street", lon: -80.52, lat: 43.47 },
];
// (The index's rows: one a number, as the names build writes them, its key "number street".)
const indexRows = addrs.flatMap((a) => houseNumbers(a.number).map((n) => ({ ...a, key: `${n} ${norm(a.street).trim()}` })));
function batch(rows, fields) {
  const cols = {}, text = {}, enc = new TextEncoder();
  for (const f of fields) {
    if (f === "x" || f === "y") { cols[f] = Int32Array.from(rows, (r) => Math.round((f === "x" ? r.lon : r.lat) * 1e7)); continue; }
    const vals = rows.map((r) => String(r[f] ?? ""));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, areas: 1, read: 1, unit: "cell", done: true, scan: null };
}
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: BOX, label: q.place } };
  if (q.begin || q.ahead || q.towns) return q.towns ? { towns: {} } : { declined: true };
  assert.ok(String(q.table).startsWith("addr"), JSON.stringify(q));
  return batch(indexRows.filter((r) => r.key.startsWith(q.prefix ?? "")), q.fields);
}, []);
const rows = (sql) => db.exec({ sql, rowMode: "array", returnValue: "resultRows" });

test("addresses in a box: a row an address, a range's or a list's too", () => {
  assert.equal(indexRows.length, 7);
  assert.deepEqual(rows("select number, street from addresses where within(geom, 'K') order by street, number"), [
    ["35", "Dekay Street"], ["35", "Dekay Street"], ["404;406", "King Street"], ["54-56", "Queen Street North"],
  ]);
  assert.deepEqual(rows("select count(*) from addresses where within(geom, 'K')"), [[4]]);
});

test("addresses by number: as tagged (the table's =), a range's too (#1019), each address once", () => {
  // (54-56's row for 56 is read, but its number is 54-56: not = '56', as before.)
  assert.deepEqual(rows("select number from addresses where number = '56' and within(geom, 'K')"), []);
  assert.deepEqual(rows("select number from addresses where number = '54-56' and within(geom, 'K')"), [["54-56"]]);
  assert.deepEqual(rows("select number, lon from addresses where number = '35' and within(geom, 'K') order by 2"), [["35", -80.52], ["35", -80.51]]);
  assert.deepEqual(rows("select number from addresses where number in ('54-56', '35') and within(geom, 'K') order by 1"), [["35"], ["35"], ["54-56"]]);
});

test("addresses: number like, any pattern, as SQLite's (#1036)", () => {
  assert.deepEqual(rows("select number from addresses where number like '%-%' and within(geom, 'K')"), [["54-56"]]);
  assert.deepEqual(rows("select number from addresses where number like '4%' and within(geom, 'K')"), [["404;406"]]);
  assert.deepEqual(rows("select number from addresses where (number like '%;%' or number like '%-%') and within(geom, 'K') order by 1"), [["404;406"], ["54-56"]]);
});
