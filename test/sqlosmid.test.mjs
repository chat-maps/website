// osm_id(place) (#705): the id within() would use for a place, by the search alone (the
// reader's placeId), not its outline. The tables over a fake reader.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
const PLACES = { kitchener: "r2062153", waterloo: "r2062154" };
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const asked = [];
installTables(sqlite3, db, (q) => {
  if (q.begin || q.ahead) return { declined: true };
  asked.push(q);
  if (q.placeId != null) return { osm: PLACES[q.placeId.trim().toLowerCase()] ?? null };
  if (q.place) return { outline: { osm: PLACES[q.place.toLowerCase()], geometry: BOX, label: q.place } };
  // (A relation by its id: osm = osm_id(…).)
  if (q.relation != null) {
    const fields = q.fields, row = { osm: `r${q.relation}`, name: "Kitchener", tags: '{"boundary":"administrative"}', x: -8048000, y: 4345000 };
    const cols = {}, text = {}, enc = new TextEncoder();
    for (const f of fields) {
      if (f === "x" || f === "y") { cols[f] = Int32Array.of(row[f]); continue; }
      const v = String(row[f] ?? "");
      cols[f] = [v];
      const bytes = enc.encode(v);
      text[f] = { bytes, starts: Int32Array.of(0, bytes.length + 1) };
    }
    return { n: 1, cols, text, areas: 1, read: 1, unit: "area", done: true, scan: null };
  }
  throw new Error(`unexpected: ${JSON.stringify(q)}`);
}, []);
const one = (sql) => db.selectValue(sql);

test("osm_id: a name's id, by the search alone, asked once", () => {
  asked.length = 0;
  assert.equal(one("select osm_id('Kitchener')"), "r2062153");
  assert.equal(one("select osm_id(' kitchener ')"), "r2062153");
  assert.deepEqual(asked, [{ placeId: "Kitchener" }]);
});

test("osm_id: an id is its own; a name that finds nothing, a shape, a circle and null: null", () => {
  asked.length = 0;
  assert.equal(one("select osm_id('R9483390')"), "r9483390");
  assert.equal(one("select osm_id('Nowhere')"), null);
  assert.equal(one(`select osm_id('${JSON.stringify(BOX)}')`), null);
  assert.equal(one("select osm_id(around(json_object('type', 'Point', 'coordinates', json_array(-80.5, 43.4)), 100))"), null);
  assert.equal(one("select osm_id(null)"), null);
  assert.deepEqual(asked.map((q) => q.placeId), ["Nowhere"]);
});

test("osm_id: a place within() has read already: its outline's id, no search", () => {
  asked.length = 0;
  assert.equal(one("select within(json_object('type', 'Point', 'coordinates', json_array(-80.5, 43.4)), 'Waterloo')"), 1);
  assert.equal(one("select osm_id('Waterloo')"), "r2062154");
  assert.deepEqual(asked.map((q) => Object.keys(q)[0]), ["place"]);
});

test("osm_id: pois' osm = osm_id(place), a relation by its id, with no box", () => {
  asked.length = 0;
  assert.equal(one("select name from pois where osm = osm_id('Kitchener')"), "Kitchener");
  assert.equal(asked.find((q) => q.relation != null)?.relation, 2062153);
});

test("pois' osm: its text as it is, handed over with no string made", () => {
  assert.equal(one("select osm from pois where osm = osm_id('Kitchener')"), "r2062153");
  assert.equal(one("select count(distinct osm) from pois where osm = osm_id('Kitchener')"), 1);
});
