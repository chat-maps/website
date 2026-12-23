// A join's inner read made again and again with only its = values changing (#650: a
// route's members against Kitchener's streets, `not exists (… w.name = k.name)`): read
// once (twice with a limit), then kept and looked up (js/sql/tables.js memoFor). The tables over a fake
// reader, each query's answer checked against the same rows in a plain SQLite table.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables } = await import("../js/sql/tables.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
const feats = [];
for (let i = 0; i < 300; i++) feats.push({ osm: `w${i}`, lon: -80.5 + (i % 30) * 0.001, lat: 43.4 + Math.floor(i / 30) * 0.001, tags: { highway: i % 3 ? "residential" : "primary", ...(i % 11 ? { name: `St ${i % 50}` } : {}) } });
for (let i = 0; i < 40; i++) feats.push({ osm: `n${1000 + i}`, lon: -80.49 + i * 0.001, lat: 43.405, tags: { amenity: "fast_food", name: `St ${i * 2}` } });
// (A route, its members some of the ways and a node.)
feats.push({ osm: "r1", lon: -80.45, lat: 43.45, tags: { route: "bus", name: "1" }, members: JSON.stringify([...Array(60)].map((_, k) => ({ osm: `w${k * 5}`, role: "" })).concat([{ osm: "n1003", role: "stop" }])) });

// The reader's answer to a pois read: the features in the box with the rules' tags, a row
// for each rule (its first key: the row's kind), as reader.js answerRows writes a batch.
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
let refuseWhole = false; // (A read of highway=primary without a limit: over budget.)
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: BOX, label: q.place } };
  if (q.begin || q.ahead) return { declined: true };
  assert.ok(q.rules, JSON.stringify(q));
  reads.push(q);
  if (refuseWhole && !q.limit && q.rules[0].highway === "primary") throw new Error("over budget: this query needs at least 9 MB, over its 5 MB budget");
  const [w, s, e, n] = q.bbox;
  const out = [];
  for (const f of feats) {
    if (f.lon < w || f.lon > e || f.lat < s || f.lat > n) continue;
    for (const r of q.rules) if (Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v))) { const k = Object.keys(r)[0]; out.push({ ...f, kind: `${k}=${f.tags[k]}` }); }
  }
  return batch(out, q.fields);
}, scans);
// The same rows, a plain table (every feature is inside BOX: within() is always true).
db.exec("create table ref(kind text, name text, osm text, members text)");
for (const f of feats) for (const [k, v] of Object.entries(f.tags)) if (k !== "name") db.exec({ sql: "insert into ref values (?, ?, ?, ?)", bind: [`${k}=${v}`, f.tags.name ?? null, f.osm, f.members ?? "[]"] });
// (pois' kind is its hidden _tag now, #868: the read's tag, as kind was. a.kind's value, a
// row's own: osm_summary(a.tags). Its like: has_tag's key.)
const asTag = (sql) => sql.replace("b.kind = a.kind", "b._tag = osm_summary(a.tags)").replace(/\b(\w+\.)?kind like '([^=']+)=%'/g, (_, a, k) => `has_tag(${a || ""}tags, '${k}')`).replace(/\b(\w+\.)?kind\b/g, "$1_tag");
const run = (sql) => { scans.length = 0; reads.length = 0; return db.exec({ sql: asTag(sql), rowMode: "array", returnValue: "resultRows" }); };
const asRef = (sql) => sql.replace(/\bpois\b/g, "ref").replace(/\s+and\s+within\(\w+\.geom, 'K'\)/g, "");

const QUERIES = {
  "a route's members, by osm": `select w.name, count(*) from pois r, json_each(r.members) m join pois w on w.osm = json_extract(m.value, '$.osm') and w.kind like 'highway=%' and within(w.geom, 'K') where r.kind = 'route=bus' and within(r.geom, 'K') group by w.name order by 1`,
  "not exists, by name": `select k.name from pois k where k.kind = 'amenity=fast_food' and within(k.geom, 'K') and not exists (select 1 from pois w where w.kind like 'highway=%' and within(w.geom, 'K') and w.name = k.name) order by 1`,
  "a count a row, by name": `select k.osm, (select count(*) from pois w where w.kind = 'highway=residential' and within(w.geom, 'K') and w.name = k.name) from pois k where k.kind = 'amenity=fast_food' and within(k.geom, 'K') order by 1`,
  "the same tag both sides, by osm and name": `select count(*) from pois a join pois b on b.osm = a.osm and b.name = a.name and b.kind like 'highway=%' and within(b.geom, 'K') where a.kind like 'highway=%' and within(a.geom, 'K')`,
  "by kind, which decides the read": `select a.osm, (select count(*) from pois b where b.kind = a.kind and within(b.geom, 'K')) from pois a where a.kind like 'highway=%' and within(a.geom, 'K') order by 1`,
  "exists, by name": `select k.osm, exists (select 1 from pois w where w.kind = 'highway=primary' and within(w.geom, 'K') and w.name = k.name) from pois k where k.kind = 'amenity=fast_food' and within(k.geom, 'K') order by 1`,
  "exists, by osm (SQLite's limit 1)": `select k.osm, exists (select 1 from pois w where w.kind = 'highway=primary' and within(w.geom, 'K') and w.osm = 'w' || (cast(substr(k.osm, 2) as int) - 1000)) from pois k where k.kind = 'amenity=fast_food' and within(k.geom, 'K') order by 1`,
  "not exists, the same tag both sides, by name": `select k.osm from pois k where k.kind = 'highway=primary' and within(k.geom, 'K') and not exists (select 1 from pois w where w.kind = 'highway=primary' and within(w.geom, 'K') and w.name = k.name and w.osm <> k.osm) order by 1`,
  "a self-join by name": `select a.osm, count(*) from pois a join pois b on b.name = a.name and b.osm <> a.osm and b.kind = 'highway=primary' and within(b.geom, 'K') where a.kind = 'highway=primary' and within(a.geom, 'K') group by a.osm order by 1`,
};

for (const [label, sql] of Object.entries(QUERIES)) {
  test(`join memo: ${label}: the same rows as a plain table's`, () => {
    const want = db.exec({ sql: asRef(sql), rowMode: "array", returnValue: "resultRows" });
    assert.ok(want.length, "the reference has rows");
    assert.deepEqual(run(sql), want);
    // (Again: a new query, its memo afresh, the same rows.)
    assert.deepEqual(run(sql), want);
  });
}

test("join memo: the inner read is made once, then looked up", () => {
  run(QUERIES["a route's members, by osm"]);
  // (The route, then the streets once: 61 members.)
  assert.equal(reads.length, 2);
  const inner = scans.find((s) => s.key === "highway=*");
  assert.equal(inner.times, 61);
  assert.equal(inner.held, true);
  run(QUERIES["not exists, by name"]);
  assert.equal(reads.length, 2);
  // (exists by a name: no limit taken, kept as any other.)
  run(QUERIES["exists, by name"]);
  assert.equal(reads.length, 2);
  assert.equal(reads.filter((q) => q.limit).length, 0);
  // (exists by an osm: SQLite's limit 1, the same read each time; whole from the second, and kept.)
  run(QUERIES["exists, by osm (SQLite's limit 1)"]);
  assert.equal(reads.length, 3);
  assert.equal(reads.filter((q) => q.limit).length, 1);
  // (A kind's = decides the read: one for each kind, then each kept.)
  run(QUERIES["by kind, which decides the read"]);
  assert.equal(new Set(reads.slice(1).map((q) => JSON.stringify(q.rules))).size, 2);
});

test("join memo: an inner read whose box is the outer row's isn't kept", () => {
  const sql = `select k.osm, count(w.osm) from pois k left join pois w on w.kind like 'highway=%' and within(w.geom, around(k.geom, 50)) where k.kind = 'amenity=fast_food' and within(k.geom, 'K') group by k.osm`;
  const rows = run(sql);
  assert.equal(rows.length, 40);
  assert.equal(reads.length, 41);
});

test("join memo: a limited read whose whole is over budget: limited each time, as before", () => {
  const sql = QUERIES["exists, by osm (SQLite's limit 1)"];
  const want = run(sql);
  refuseWhole = true;
  try {
    assert.deepEqual(run(sql), want);
    assert.equal(reads.filter((q) => !q.limit).length, 2); // (the outer, and the one refused)
    assert.equal(reads.filter((q) => q.limit).length, 40);
  } finally { refuseWhole = false; }
});

test("join memo: a query by a name takes no limit, so it reads as it did", () => {
  const rows = run(`select osm from pois where kind = 'highway=primary' and within(geom, 'K') and name = 'St 3' limit 5`);
  assert.deepEqual(rows, db.exec({ sql: `select osm from ref where kind = 'highway=primary' and name = 'St 3' limit 5`, rowMode: "array", returnValue: "resultRows" }));
  assert.equal(reads.length, 1);
  assert.equal(reads[0].limit, undefined);
});

test("a join's = NULL (an outer row with no kind) matches nothing: no read, no error", () => {
  const rows = run(`with h(osm, kind) as (values ('w1', 'highway=residential'), ('w2', null)) select h.osm, p.osm from h, pois p where p.kind = h.kind and within(p.geom, 'K') and p.osm = h.osm`);
  assert.deepEqual(rows, [["w1", "w1"]]);
  assert.equal(reads.length, 1);
  assert.deepEqual(run(`select osm from pois where kind = null and within(geom, 'K')`), []);
  assert.equal(reads.length, 0);
});
