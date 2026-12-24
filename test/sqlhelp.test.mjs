// The SQL page's help (js/sqlpage/help.js): its examples' labels, its tables' columns as
// tables.js has them, and what it marks as deciding what's read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLES } from "../js/sqlpage/examples.js";
import { TABLES as HELP, PAGE_EXAMPLES, NEAREST, READS, readSpans } from "../js/sqlpage/help.js";
import { TABLES, JUNCTIONS } from "../js/sql/tables.js";

test("every example is on exactly one of the help's pages", () => {
  const pages = [...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example];
  const twice = pages.filter((l, i) => pages.indexOf(l) !== i);
  assert.deepEqual([...new Set(twice)], []);
  assert.deepEqual(EXAMPLES.map((e) => e.label).filter((l) => !pages.includes(l)), []);
});

test("every example the help names is one (renamed, it would drop out of the help unsaid)", () => {
  const labels = new Set(EXAMPLES.map((e) => e.label));
  assert.deepEqual([...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example].filter((l) => !labels.has(l)), []);
});

test("the help's tables have tables.js's columns, and mark its pushed ones", () => {
  for (const [t, d] of Object.entries({ ...TABLES, junctions: JUNCTIONS })) {
    const cols = HELP[t].cols.flatMap(([c]) => c.split(/,\s*/));
    assert.deepEqual(cols.sort(), Object.keys(d.cols).sort(), t);
    // (Not a hidden column's: pois' _tag, the page's own, #868.)
    assert.deepEqual(HELP[t].cols.filter((c) => c[2] === "read").map((c) => c[0]).sort(), d.pushed.filter((c) => !(c in (d.hidden || {}))).sort(), t);
  }
});

const marked = (sql) => readSpans(sql).map(([a, b]) => sql.slice(a, b));
test("readSpans: a table's pushed columns, within(), has_tag(), nearest() and lon/lat ranges", () => {
  assert.deepEqual(marked(`select * from pois where tags ->> 'amenity' = 'cafe' and within(geom, around(x, 3)) and json_extract(tags, '$.a') = 'b'`), ["tags ->> 'amenity' = 'cafe'", "within(geom, around(x, 3))", "json_extract(tags, '$.a') = 'b'"]);
  assert.deepEqual(marked(`select * from addresses where number = :n and street like 'king%' and city = 'X' and lon between -80.6 and -80.4`), ["number = :n", "street like 'king%'", "lon between -80.6 and -80.4"]);
  assert.deepEqual(marked(`select * from pois where has_tag(tags, 'brand=X') and tags ->> 'a' = 'b' and name = 'Y'`), ["has_tag(tags, 'brand=X')", "tags ->> 'a' = 'b'"]);
  // (Not in a comment.)
  assert.deepEqual(marked(`-- within(geom, 'x') from names\nselect * from pois where tags ->> 'a' = 'b'`), ["tags ->> 'a' = 'b'"]);
  // (A comma in the select list, then from: the table still found.)
  assert.deepEqual(marked(`select name, shape\nfrom pois\nwhere tags ->> 'a' = 'b'`), ["tags ->> 'a' = 'b'"]);
});
test("readSpans: intersects() with pois' shape first (#719); the other way round, or another column, not", () => {
  assert.deepEqual(marked(`select * from pois where tags ->> 'a' = 'b' and intersects(shape, 'Seattle, WA')`), ["tags ->> 'a' = 'b'", "intersects(shape, 'Seattle, WA')"]);
  assert.deepEqual(marked(`select * from pois r, pois n where r.tags ->> 'a' = 'b' and intersects(r.shape, outline(n.osm))`), ["r.tags ->> 'a' = 'b'", "intersects(r.shape, outline(n.osm))"]);
  assert.deepEqual(marked(`select * from pois where tags ->> 'a' = 'b' and intersects(outline('K'), shape)`), ["tags ->> 'a' = 'b'"]);
  assert.deepEqual(marked(`select * from pois where tags ->> 'a' = 'b' and intersects(geom, 'K')`), ["tags ->> 'a' = 'b'"]);
  assert.deepEqual(marked(`select * from junctions where tags ->> 'a' = 'b' and intersects(shape, 'K')`), ["tags ->> 'a' = 'b'"]);
});
test("readSpans: in a join, each column by its table's alias", () => {
  assert.deepEqual(marked(`select * from names n, addresses a where n.name = 'X' and within(n.geom, 'K') and a.number = '35' and a.street = 'Y' and n.kind = 'z'`),
    ["n.name = 'X'", "within(n.geom, 'K')", "a.number = '35'", "a.street = 'Y'"]);
  assert.deepEqual(marked(`select * from pois n left join pois p on p.tags ->> 'leisure' = 'playground' and within(p.geom, n.shape) where n.tags ->> 'a' = 'b'`),
    ["p.tags ->> 'leisure' = 'playground'", "within(p.geom, n.shape)", "n.tags ->> 'a' = 'b'"]);
  // (json_each's alias and nearest()'s are no table's: m.value isn't marked; nearest() is.)
  assert.deepEqual(marked(`select * from pois h left join nearest('highway=bus_stop', h.geom) n, json_each(h.members) m where h.tags ->> 'a' = 'b' and m.value = 'x' and n.name = 'y'`),
    ["nearest('highway=bus_stop', h.geom)", "h.tags ->> 'a' = 'b'"]);
  assert.deepEqual(marked(`select * from junctions j where j.tags ->> 'a' = 'b' and within(j.geom, 'K') and j.name = 'X'`), ["j.tags ->> 'a' = 'b'", "within(j.geom, 'K')"]);
  // (Not in a having clause: checked after the read. Its subquery's where, after it, is.)
  assert.deepEqual(marked(`select node from junctions where tags ->> 'a' is not null group by node having count(*) = 1 and tags ->> 'a' in ('b') order by node`), ["tags ->> 'a' is not null"]);
  assert.deepEqual(marked(`select * from pois p where p.tags ->> 'a' = 'b' and p.osm in (select j.way from junctions j where j.tags ->> 'c' = 'd' group by j.way having j.tags ->> 'e' = 'f') and p.tags ->> 'g' = 'h'`), ["p.tags ->> 'a' = 'b'", "j.tags ->> 'c' = 'd'", "p.tags ->> 'g' = 'h'"]);
  // (Unqualified, with two tables: whose isn't said.)
  assert.deepEqual(marked(`select * from names, addresses where name = 'X' and number = '1'`), []);
});
test("readSpans: a tag test's spellings, pois' and junctions'", () => {
  assert.deepEqual(marked(`select * from pois where tags ->> 'a' in ('b', 'c') and tags ->> 'd' = :v and name = 'x'`), ["tags ->> 'a' in ('b', 'c')", "tags ->> 'd' = :v"]);
  assert.deepEqual(marked(`select * from pois p where (p.tags ->> 'a') = 'b' and json_extract(p.tags, '$.c') is not null`), ["(p.tags ->> 'a') = 'b'", "json_extract(p.tags, '$.c') is not null"]);
  assert.deepEqual(marked(`select * from junctions where (tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`), ["tags ->> 'highway' = 'footway'", "tags ->> 'railway' = 'platform'"]);
  // (Not names': no tags; nor a test the read isn't by.)
  assert.deepEqual(marked(`select * from names n, pois p where n.tags ->> 'a' = 'b' and p.tags ->> 'a' like 'b%' and p.tags ->> 'c' <> 'd'`), []);
});
test("readSpans: in a subquery or a union, the one table's", () => {
  assert.deepEqual(marked(`select * from (select * from pois where tags ->> 'a' = 'b' union all select * from pois where tags ->> 'c' = 'd')`), ["tags ->> 'a' = 'b'", "tags ->> 'c' = 'd'"]);
  assert.deepEqual(marked(`select 1 from pois h where h.tags ->> 'a' = 'b' and not exists (select 1 from pois s where s.tags ->> 'c' = 'd' and within(s.geom, around(h.geom, 8)))`),
    ["h.tags ->> 'a' = 'b'", "s.tags ->> 'c' = 'd'", "within(s.geom, around(h.geom, 8))"]);
});

test("every example is on a help page (else no one sees it)", () => {
  const shown = new Set([...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example]);
  assert.deepEqual(EXAMPLES.map((e) => e.label).filter((l) => !shown.has(l)), []);
});

test("examples: a label each, once; shows is map or chart; a map one selects a shape, geom, or lon and lat", () => {
  const labels = EXAMPLES.map((e) => e.label);
  assert.equal(new Set(labels).size, labels.length);
  for (const e of EXAMPLES) {
    assert.ok(e.label && e.sql, e.label);
    if (e.shows) assert.ok(["map", "chart"].includes(e.shows), e.label);
    // (geom only as selected, before a from: every within(geom, …) has it.)
    if (e.shows === "map") assert.match(e.sql.replace(/--[^\n]*/g, ""), /\bshape\b|\bgeom\b[^]*\bfrom\b|\blon\b[^]*\blat\b/, e.label);
  }
});

test("the styling page names each column the map reads (js/sqlpage/layers.js)", async () => {
  const { STYLING } = await import("../js/sqlpage/help.js");
  const { KNOBS } = await import("../js/sqlpage/layers.js");
  assert.deepEqual(STYLING.map(([c]) => c).sort(), ["layer", "color", ...Object.keys(KNOBS), "label"].sort());
});

test("every example that shows a map or chart has its picture (tools/sqlthumbs.mjs), each its own", async () => {
  const { existsSync } = await import("node:fs");
  const { thumbOf } = await import("../js/sqlpage/examples.js");
  const pics = [...EXAMPLES, READS].filter((e) => e.shows).map(thumbOf);
  assert.equal(new Set(pics).size, pics.length);
  assert.deepEqual(pics.filter((p) => !existsSync(new URL(".." + p, import.meta.url))), []);
  assert.equal(thumbOf({ label: "a table", sql: "select 1" }), null);
});

test("Try it's link opens the SQL page with the example in it: its query, its parameters, its budget", async () => {
  const { tryUrl } = await import("../js/sqlpage/help.js");
  for (const ex of EXAMPLES) {
    const url = new URL(tryUrl(ex), "https://x");
    assert.equal(url.pathname, "/sql");
    const hash = new URLSearchParams(url.hash.slice(1));
    assert.equal(hash.get("sql"), ex.sql, ex.label);
    for (const [k, v] of Object.entries(ex.params || {})) assert.equal(hash.get(k), v, ex.label);
    assert.equal(hash.get("budget"), ex.budget ? String(ex.budget) : null, ex.label);
  }
});

test("the help as a page of its own (/sql/help) is made by help.js, as the modal is", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../sql/help.html", import.meta.url), "utf8"), /<script type="module" src="\/js\/sqlpage\/helppage\.js"><\/script>/);
  assert.match(readFileSync(new URL("../js/sqlpage/helppage.js", import.meta.url), "utf8"), /renderHelpPage\(/);
});
