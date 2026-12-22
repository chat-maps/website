// SPDX-License-Identifier: AGPL-3.0-only
// A way or node by its id, anywhere (#798: js/sql/tables.js pois.plan's byId), as a
// relation's: a relation's members joined with no box or tag, each looked up by its id.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables, TABLES } = await import("../js/sql/tables.js");

const feats = {
  r1: { tags: { type: "route", route: "bus", ref: "7" }, members: JSON.stringify([{ osm: "w11", role: "" }, { osm: "n12", role: "stop" }, { osm: "w99", role: "" }]) },
  w11: { tags: { highway: "primary", name: "King St" } },
  n12: { tags: { highway: "bus_stop", name: "Central" } },
};
function batch(rows, fields) {
  const cols = {}, text = {}, enc = new TextEncoder();
  for (const f of fields) {
    const vals = rows.map((r) => (f === "tags" ? JSON.stringify(r.tags) : f === "name" ? r.tags.name ?? "" : String(r[f] ?? "")));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, areas: 1, read: 1, unit: "way", done: true, scan: null };
}
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const reads = [];
installTables(sqlite3, db, (q) => {
  if (q.begin || q.ahead) return { declined: true };
  reads.push(q);
  assert.ok(q.byId && !q.bbox, JSON.stringify(q));
  const f = feats[q.byId];
  return batch(f ? [{ ...f, osm: q.byId }] : [], q.fields);
}, []);

test("pois.plan: osm = 'w…' or 'n…' with no box, by its id (#798), as a relation's", () => {
  for (const id of ["r9940", "w11", "n12"]) assert.equal(TABLES.pois.plan({ osm: [{ op: "eq", v: id }] }, null, null, ["osm"]).byId, id);
  assert.equal(TABLES.pois.plan({ osm: [{ op: "eq", v: "x1" }] }, null, null, ["osm"]), null);
});

test("a relation's members, joined with no box: each by its id", () => {
  const rows = db.exec({ sql: `select m.value ->> 'role', w.osm, w.tags ->> 'highway' from pois r, json_each(r.members) m join pois w on w.osm = m.value ->> 'osm' where r.osm = 'r1' order by w.osm`, rowMode: "array", returnValue: "resultRows" });
  assert.deepEqual(rows, [["stop", "n12", "bus_stop"], ["", "w11", "primary"]]);
  assert.deepEqual(reads.map((q) => q.byId), ["r1", "w11", "n12", "w99"]);
});
