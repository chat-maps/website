// junctions by tags (#868): tags ->> and has_tag read the ways of the tag, and an or of
// two keys' tags (rewritten as _tag in, tageq.js) gives a way that has both once, as
// plain SQLite does.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");
const { tagsRewritten } = await import("../js/sql/tageq.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
// Ways, each with two arms at a node of its own and one at node 1, shared.
const TAGS = [{ highway: "footway", railway: "platform" }, { highway: "footway" }, { railway: "platform" }, { highway: "primary" }, { railway: "platform", highway: "footway", name: "P2" }];
const ways = TAGS.map((tags, i) => ({ osm: `w${i}`, tags, arms: [[1, -80.5, 43.4, 0, 1, 90], [100 + i, -80.5 + i * 0.001, 43.41, 1, 0, 270]] }));
function batch(rows, fields) {
  const cols = {}, text = {}, enc = new TextEncoder();
  for (const f of fields) {
    const vals = rows.map((r) => (f === "tags" ? JSON.stringify(r.tags) : f === "arms" ? JSON.stringify(r.arms) : f === "name" ? r.tags.name ?? "" : String(r[f] ?? "")));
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
  const [rk] = Object.entries(q.rules[0])[0] || [];
  const out = ways.filter((f) => q.rules.some((r) => Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v)))).map((f) => ({ ...f, kind: rk ? `${rk}=${f.tags[rk]}` : "" }));
  return batch(out, q.fields);
}, []);
db.exec("create table ref(node text, way text, tags text)");
for (const w of ways) for (const [id] of w.arms) db.exec({ sql: "insert into ref values (?, ?, ?)", bind: [`n${id}`, w.osm, JSON.stringify(w.tags)] });
const rows = (sql) => db.exec({ sql, rowMode: "array", returnValue: "resultRows" });
const ran = (sql) => { reads.length = 0; return rows(tagsRewritten(db, sql)); };

for (const [n, cond] of [
  `(tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`,
  `tags ->> 'highway' in ('footway', 'primary')`,
  `tags ->> 'highway' = 'footway'`,
  `has_tag(tags, 'railway')`,
].entries()) {
  test(`junctions where ${cond}: as SQLite's, read by its tags`, () => {
    const sql = `select node, way from junctions where ${cond} and within(geom, 'J${n}') order by node, way`;
    const got = ran(sql);
    assert.deepEqual(got, rows(`select node, way from ref where ${cond} order by node, way`));
    assert.ok(got.length > 0);
    assert.ok(reads.length > 0 && reads.every((q) => Object.keys(q.rules[0]).length), JSON.stringify(reads.map((q) => q.rules)));
    // (Ways' ids, to drop a repeat, only for two keys' tags: not asked for, else.)
    const [[count]] = ran(`select count(*) from junctions where ${cond} and within(geom, 'C${n}')`);
    assert.equal(count, got.length);
    assert.equal(reads.some((q) => q.fields.includes("osm")), n === 0, JSON.stringify(reads.map((q) => q.fields)));
  });
}

test("junctions: a join's inner or, each outer row afresh", () => {
  const sql = `select a.way, count(*) from junctions a join junctions b on b.node = a.node and (b.tags ->> 'highway' = 'footway' or b.tags ->> 'railway' = 'platform') and within(b.geom, 'JJ') where a.tags ->> 'highway' = 'primary' and within(a.geom, 'JJ') group by a.way`;
  assert.deepEqual(ran(sql), rows(`select a.way, count(*) from ref a join ref b on b.node = a.node and (b.tags ->> 'highway' = 'footway' or b.tags ->> 'railway' = 'platform') where a.tags ->> 'highway' = 'primary' group by a.way`));
});

test("junctions in one place or another, #1028: every row once, read by its tags", () => {
  // (Each arm on one side of -80.4995, or, node 1's and w0's, in both boxes.)
  const west = "(lon between -80.6 and -80.4995 and lat between 43.3 and 43.6)", east = "(lon between -80.5005 and -80.3 and lat between 43.3 and 43.6)", far = "(lon between -80.4995 and -80.3 and lat between 43.3 and 43.6)";
  for (const cond of [`tags ->> 'highway' = 'footway'`, `has_tag(tags, 'railway')`, `tags ->> 'highway' in ('footway', 'primary')`, `(tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`]) for (const place of [`(${west} or ${east})`, `(${west} or ${far})`, `(${far} or ${west})`]) {
    const sql = `select node, way from junctions where ${cond} and ${place} order by node, way`, want = rows(`select node, way from ref where ${cond} order by node, way`);
    assert.deepEqual(ran(sql), want, sql);
    assert.ok(reads.every((q) => Object.keys(q.rules[0]).length), sql);
    // (No way's id asked for, by the query: the rowids', read for them.)
    assert.deepEqual(ran(sql.replace("node, way", "count(*)").replace(" order by node, way", "")), [[want.length]], sql);
  }
});

test("junctions: an or of two keys' tags after one of them alone, its read held: a way with both, once", () => {
  ran(`select node, way from junctions where tags ->> 'highway' in ('footway', 'primary') and within(geom, 'H')`);
  ran(`select node, way from junctions where tags ->> 'railway' in ('platform') and within(geom, 'H')`);
  const cond = `(tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`;
  assert.deepEqual(ran(`select node, way from junctions where ${cond} and within(geom, 'H') order by node, way`), rows(`select node, way from ref where ${cond} order by node, way`));
});
