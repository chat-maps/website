// The spellings of a tag test tageq.js rewrites (#867): each as SQLite has it, and each
// read as its tag (the reader's rule has it), not every feature in the box.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js, imported by tables.js's imports, is a worker)
const { installTables, tagIs } = await import("../js/sql/tables.js");
const { tagEqAsTagIs, tagTestsAsTagCol, tagsRewritten } = await import("../js/sql/tageq.js");

const BOX = { type: "Polygon", coordinates: [[[-80.6, 43.3], [-80.3, 43.3], [-80.3, 43.6], [-80.6, 43.6], [-80.6, 43.3]]] };
// Town halls, cafés and parks, some with a leisure tag too.
const feats = [];
for (let i = 0; i < 90; i++) {
  const tags = { amenity: ["townhall", "cafe", "library"][i % 3] };
  if (i % 4 === 1) tags.leisure = "park";
  if (i % 5 === 2) delete tags.amenity, (tags.leisure = "pitch");
  if (i % 6 === 5) tags.craft = "brewery";
  if (i % 9 === 4) tags.microbrewery = "yes";
  feats.push({ osm: `w${i}`, lon: -80.5 + (i % 30) * 0.001, lat: 43.4 + Math.floor(i / 30) * 0.001, tags });
}
// (Every kind's read: a feature's kind its rule's key's, if it has it, else its first tag's,
// as reader.js kindOf.)
const kindOf = (tags, rules) => { const k = rules.flatMap((r) => Object.keys(r)).find((x) => tags[x] != null) ?? Object.keys(tags)[0]; return k && `${k}=${tags[k]}`; };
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
  const [w, s, e, n] = q.bbox || [-180, -90, 180, 90]; // (a tag alone, anywhere: no box)
  // (A tag's read: its kind that tag, as the by-kind copy files it.)
  const [rk, rv] = Object.entries(q.rules[0])[0] || [];
  const out = feats.filter((f) => f.lon >= w && f.lon <= e && f.lat >= s && f.lat <= n && q.rules.some((r) => Object.entries(r).every(([k, v]) => f.tags[k] != null && (v === "*" || f.tags[k] === v)))).map((f) => ({ ...f, kind: rk && !q.anyKind ? `${rk}=${f.tags[rk]}` : kindOf(f.tags, q.rules) }));
  return batch(out, q.fields);
}, []);
db.exec("create table ref(osm text, tags text)");
for (const f of feats) db.exec({ sql: "insert into ref values (?, ?)", bind: [f.osm, JSON.stringify(f.tags)] });
const rows = (sql, bind) => db.exec({ sql, bind, rowMode: "array", returnValue: "resultRows" });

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

// The rest of #867, with #868: in (…), an or of tests, and a parameter, as pois' _tag.
const ran = (sql, bind) => { reads.length = 0; return db.exec({ sql: tagsRewritten(db, sql), bind, rowMode: "array", returnValue: "resultRows" }); };
const refOf = (sql) => sql.replace(/from pois/g, "from ref").replace(/ and within\(geom, '\w+'\)/g, "").replace(/ where within\(geom, '\w+'\)/g, "");
const MANY = [
  [`tags ->> 'amenity' in ('townhall', 'library')`, ["amenity=library", "amenity=townhall"]],
  [`(tags ->> 'amenity' = 'townhall' or tags ->> 'amenity' = 'cafe')`, ["amenity=cafe", "amenity=townhall"]],
  // (A brewery with both: once.)
  [`(tags ->> 'craft' = 'brewery' or 'yes' = tags ->> 'microbrewery')`, ["craft=brewery", "microbrewery=yes"]],
  [`(tags ->> 'craft' in ('brewery') or json_extract(tags, '$.leisure') in ('park', 'pitch'))`, ["craft=brewery", "leisure=park", "leisure=pitch"]],
  // (Is not null: the key with any value, #1021. A park with a brewery: once.)
  [`(tags ->> 'amenity' = 'townhall' or tags ->> 'leisure' is not null)`, ["amenity=townhall", "leisure=*"]],
  [`(tags ->> 'craft' is not null or (tags ->> 'leisure') notnull or json_extract(tags, '$.microbrewery') not null)`, ["craft=*", "leisure=*", "microbrewery=*"]],
];
for (const [n, [cond, tags]] of MANY.entries()) {
  test(`${cond}: as SQLite's, a read a tag, each feature once`, () => {
    const sql = `select osm from pois where ${cond} and within(geom, 'M${n}') order by osm`;
    assert.match(tagsRewritten(db, sql), /_tag in/);
    const got = ran(sql);
    assert.deepEqual(got, rows(refOf(sql)));
    assert.ok(got.length > 0);
    assert.deepEqual(reads.map((q) => Object.entries(q.rules[0]).map(([k, v]) => `${k}=${v}`)[0]).sort(), tags);
  });
}

// A key or value pois' tags read as something else (#1021): '*' any value, '~x' a part of a
// ;-list, '' none, a key with ~ in it. Left as SQLite's ->>, alone or or'd.
test("a value of *, ~… or '', or a key with ~: as SQLite's, not as a tag", () => {
  const odd = [{ amenity: "*" }, { shop: "~x" }, { amenity: "" }, { "a~b": "1" }, { vending: "milk;cheese" }];
  for (const [i, tags] of odd.entries()) {
    const f = { osm: `n${i}`, lon: -80.5, lat: 43.45, tags };
    feats.push(f);
    db.exec({ sql: "insert into ref values (?, ?)", bind: [f.osm, JSON.stringify(tags)] });
  }
  try {
    for (const [n, cond] of [
      `tags ->> 'amenity' = '*'`, `(tags ->> 'amenity' = '*' or tags ->> 'leisure' = 'park')`,
      `(tags ->> 'shop' = '~x' or tags ->> 'leisure' = 'park')`, `(tags ->> 'vending' = '~cheese' or tags ->> 'leisure' = 'park')`,
      `(tags ->> 'amenity' = '' or tags ->> 'leisure' = 'park')`, `tags ->> 'a~b' is not null`, `(tags ->> 'a~b' is not null or tags ->> 'leisure' = 'park')`,
    ].entries()) {
      const sql = `select osm from pois where ${cond} and within(geom, 'O${n}') order by osm`;
      // (Its first test, the odd one: as it was.)
      assert.ok(tagsRewritten(db, sql).includes(cond.replace(/^\(/, "").split(" or ")[0]), sql);
      assert.deepEqual(ran(sql), rows(refOf(sql)), sql);
    }
  } finally {
    feats.splice(-odd.length);
    db.exec("delete from ref where osm like 'n%'");
  }
});

test("an or SQLite splits itself (has_tag, MULTI-INDEX OR): each feature once, by its osm", () => {
  const sql = `select osm from pois where (has_tag(tags, 'craft') or has_tag(tags, 'leisure')) and within(geom, 'S') order by osm`;
  const plan = db.exec({ sql: "explain query plan " + tagsRewritten(db, sql), rowMode: "array", returnValue: "resultRows" }).map((r) => r[3]).join(" ");
  assert.match(plan, /MULTI-INDEX OR/);
  const got = ran(sql);
  assert.deepEqual(got, rows(`select osm from ref where (tags ->> 'craft' is not null or tags ->> 'leisure' is not null) order by osm`));
  assert.ok(got.length > 0);
});

test("an or of tag tests with no box: each read anywhere, as the test alone is (#1021)", () => {
  for (const [n, cond] of [
    `(tags ->> 'amenity' = 'townhall' or tags ->> 'amenity' = 'cafe')`,
    `(tags ->> 'craft' is not null or tags ->> 'microbrewery' is not null)`,
  ].entries()) {
    const sql = `select osm from pois where ${cond} order by osm`;
    assert.match(tagsRewritten(db, sql), /_tag in/);
    const got = ran(sql);
    assert.deepEqual(got, rows(refOf(sql)), sql);
    assert.ok(got.length > 0);
    assert.ok(reads.length > 0 && reads.every((q) => q.bbox == null), JSON.stringify(reads.map((q) => q.bbox)));
  }
});

test("= a parameter: as SQLite's, read as its tag; a number, as SQLite's (none)", () => {
  const sql = `select osm from pois where tags ->> 'amenity' = :v and within(geom, 'P') order by osm`;
  assert.deepEqual(ran(sql, { ":v": "library" }), rows(refOf(sql), { ":v": "library" }));
  assert.deepEqual(reads.map((q) => q.rules), [[{ amenity: "library" }]]);
  assert.deepEqual(ran(sql.replace("'P'", "'P2'"), { ":v": 5 }), []);
  assert.deepEqual(ran(sql.replace("'P'", "'P3'"), { ":v": null }), []);
});

test("not, or with something else, a select's column: left as they are, as SQLite's", () => {
  for (const sql of [
    `select osm from pois where not tags ->> 'amenity' in ('townhall', 'cafe') and within(geom, 'K') order by osm`,
    `select osm from pois where (tags ->> 'amenity' = 'townhall' or tags ->> 'leisure' is null) and within(geom, 'K') order by osm`,
    `select osm, tags ->> 'amenity' in ('townhall', 'cafe') from pois where within(geom, 'K') order by osm`,
  ]) {
    assert.equal(tagTestsAsTagCol(sql), sql);
    assert.deepEqual(ran(sql), rows(refOf(sql)), sql);
  }
});

test("a table with no _tag (a CTE's tags): run as it was", () => {
  const sql = `with t as (select osm, tags from pois where within(geom, 'C')) select osm from t where tags ->> 'amenity' in ('townhall', 'cafe') order by osm`;
  assert.notEqual(tagTestsAsTagCol(sql), sql);
  assert.equal(tagsRewritten(db, sql), tagEqAsTagIs(sql));
  assert.deepEqual(ran(sql), rows(`select osm from ref where tags ->> 'amenity' in ('townhall', 'cafe') order by osm`));
});

test("a join: each outer row's in, its features each once", () => {
  const sql = `select a.osm, count(*) from pois a join pois b on (b.tags ->> 'craft' = 'brewery' or b.tags ->> 'microbrewery' = 'yes') and within(b.geom, 'J') where a.tags ->> 'amenity' in ('townhall', 'library') and within(a.geom, 'J') group by a.osm order by a.osm`;
  assert.deepEqual(ran(sql), rows(`select a.osm, count(*) from ref a join ref b on (b.tags ->> 'craft' = 'brewery' or b.tags ->> 'microbrewery' = 'yes') where a.tags ->> 'amenity' in ('townhall', 'library') group by a.osm order by a.osm`));
});

test("osm_summary: a feature's first tag of a kind key", () => {
  assert.deepEqual(rows(`select osm_summary('{"building":"public","amenity":"townhall","name":"x"}'), osm_summary('{"name":"x"}'), osm_summary(null)`), [["amenity=townhall", null, null]]);
});

test("two tests of one table's tags: one its _tag, the other as SQLite has it", () => {
  const sql = `select osm from pois where tags ->> 'amenity' in ('townhall', 'library') and tags ->> 'leisure' in ('park', 'pitch') and within(geom, 'T2') order by osm`;
  assert.equal((tagsRewritten(db, sql).match(/_tag in/g) || []).length, 1);
  const got = ran(sql);
  assert.deepEqual(got, rows(refOf(sql)));
  assert.ok(got.length > 0);
});

test("one _tag a table, but each subquery's its own", () => {
  const sql = `with a as materialized (select osm from pois where tags ->> 'amenity' in ('townhall', 'library') and within(geom, 'S1')), b as materialized (select osm from pois where tags ->> 'leisure' in ('park', 'pitch') and within(geom, 'S1')) select * from a union all select * from b order by 1`;
  assert.equal((tagsRewritten(db, sql).match(/_tag in/g) || []).length, 2);
  assert.deepEqual(ran(sql), rows(`select osm from ref where tags ->> 'amenity' in ('townhall', 'library') union all select osm from ref where tags ->> 'leisure' in ('park', 'pitch') order by 1`));
});

test("tag_is: ->>'s =, NULL where the key isn't there", () => {
  const t = JSON.stringify({ amenity: "cafe", n: 5, o: { a: 1 } });
  assert.equal(tagIs(t, "amenity=cafe"), 1);
  assert.equal(tagIs(t, "amenity=bar"), 0);
  assert.equal(tagIs(t, "shop=bakery"), null);
  assert.equal(tagIs(null, "amenity=cafe"), null);
  assert.equal(tagIs(t, "n=5"), 0); // (5 = '5': not in SQLite)
  assert.equal(tagIs(t, 'o={"a":1}'), 1);
  // (No =: the key's there, as ->> is not null: 1 or 0, never NULL.)
  assert.equal(tagIs(t, "amenity"), 1);
  assert.equal(tagIs(t, "shop"), 0);
  assert.equal(tagIs(JSON.stringify({ a: null }), "a"), 0);
  assert.equal(tagIs(null, "amenity"), 0);
});

// tag_is skips reading the JSON when the key isn't in its text: the same answers as SQLite's
// ->> all the same, a key inside a value or escaped in the text included.
test("tag_is: as SQLite's ->>, its quick way included", () => {
  const texts = [
    JSON.stringify({ amenity: "cafe" }), JSON.stringify({ note: "shop here", amenity: "cafe" }), JSON.stringify({ name: "amenity" }),
    '{"\\u0073hop":"bakery"}', JSON.stringify({ 'a"b': "x" }), JSON.stringify({ shop: null }), "{}", "[1,2]", "5", JSON.stringify({ oneway: "yes" }),
  ];
  const tests = ["shop=bakery", "shop", "amenity=cafe", "amenity", 'a"b=x', 'a"b', "oneway=yes", "oneway=no", "name=amenity"];
  for (const t of texts) for (const x of tests) {
    const [k, v] = x.split("=");
    const path = `$."${k.replaceAll('"', '\\"')}"`;
    const want = db.selectValue(v == null ? "select json_extract(?, ?) is not null" : "select json_extract(?, ?) = ?", v == null ? [t, path] : [t, path, v]);
    assert.equal(tagIs(t, x), want ?? null, `${t} ${x}`);
  }
});

// An or of places (#1028): SQLite reads each side by itself, and tests the tag again.
test("a tag in one place or another: each place's read by its tag, the rows as in each", () => {
  const conds = [
    [`tags ->> 'amenity' = 'cafe'`, ["amenity=cafe"]],
    [`tags ->> 'leisure' is not null`, ["leisure=*"]],
    [`has_tag(tags, 'amenity=cafe')`, ["amenity=cafe"]],
    [`has_tag(pois.tags, 'leisure')`, ["leisure=*"]],
    [`tags ->> 'amenity' in ('cafe', 'library')`, ["amenity=cafe", "amenity=library"]],
    [`(tags ->> 'amenity' = 'cafe' or tags ->> 'craft' is not null)`, ["amenity=cafe", "craft=*"]],
  ];
  for (const [n, [cond, tags]] of conds.entries()) {
    // (Two boxes that overlap: what's in both, once.)
    const A = `(lon between -80.6 and -80.4855 and lat between 43.3 and ${43.5 + n / 1000})`, B = `(lon between -80.4905 and -80.3 and lat between 43.3 and ${43.5 + n / 1000})`;
    for (const places of [`(${A} or ${B})`, `(within(geom, 'OA${n}') or within(geom, 'OB${n}'))`]) {
      for (const sql of [`select osm from pois where ${cond} and ${places} order by osm`, `select osm from pois where ${places} and ${cond} order by osm`]) {
        const got = ran(sql);
        // (Every feature's in a box, or the other: the places' tests off, plain SQLite's rows.)
        assert.deepEqual(got, rows(`select osm from ref pois where ${cond} order by osm`), sql);
        assert.ok(got.length > 0);
        assert.ok(reads.every((q) => tags.includes(Object.entries(q.rules[0]).map((e) => e.join("="))[0])), `${sql}: ${JSON.stringify(reads.map((q) => q.rules))}`);
      }
    }
  }
});

test("no or of places: a tag's = as before", () => {
  assert.equal(tagTestsAsTagCol(`select 1 from pois where tags ->> 'a' = 'b' and (name = 'x' or name = 'y') and within(geom, 'K')`), `select 1 from pois where tags ->> 'a' = 'b' and (name = 'x' or name = 'y') and within(geom, 'K')`);
});

test("_tag read by none: an error, not no rows", () => {
  assert.throws(() => rows(`select _tag from pois where tag_is(tags, 'amenity=cafe') and within(geom, 'N')`), /can't be read by its tag/);
});

test("_tag of a key that's no kind's (brand): the tag index's, as has_tag's (#1028)", async () => {
  const { TABLES } = await import("../js/sql/tables.js");
  const big = [-95, 41, -74, 57];
  assert.deepEqual(TABLES.pois.plan({ _tag: [{ op: "eq", v: "brand=X" }] }, big), TABLES.pois.plan({ tags: [{ op: "has_tag", v: "brand=X" }] }, big));
  assert.deepEqual(TABLES.pois.plan({ _tag: [{ op: "eq", v: "brand=X" }] }, big).tagged, ["brand", "X"]);
});

test("a part of a list in one place or another (#1028): each place's read by it, as has_tag's", async () => {
  const { TABLES } = await import("../js/sql/tables.js");
  const big = [-95, 41, -74, 57];
  // (One key a kind's, one not.)
  for (const [n, tag] of ["sport~skiing", "vending~cheese"].entries()) {
    assert.deepEqual(TABLES.pois.plan({ _tag: [{ op: "eq", v: tag }] }, big), TABLES.pois.plan({ tags: [{ op: "has_tag", v: tag }] }, big));
    ran(`select osm from pois where has_tag(tags, '${tag}') and (within(geom, 'PA${n}') or within(geom, 'PB${n}'))`);
    const [k, v] = [tag.split("~")[0], `~${tag.split("~")[1]}`];
    assert.ok(reads.length > 0 && reads.every((q) => q.rules.length === 1 && q.rules[0][k] === v), JSON.stringify(reads.map((q) => q.rules)));
  }
});
