// The SQL page's help (js/sqlpage/help.js): its examples' labels, and what it marks as
// deciding what's read. (Its tables' columns: test/sqltables.test.mjs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLES } from "../js/sqlpage/examples.js";
import { PAGE_EXAMPLES, NEAREST, READS, readSpans } from "../js/sqlpage/help.js";
import { STRIP } from "../js/sqlpage/strip.js";

test("every example is on exactly one of the help's pages", () => {
  const pages = [...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example];
  const twice = pages.filter((l, i) => pages.indexOf(l) !== i);
  assert.deepEqual([...new Set(twice)], []);
  // (Or on none, if it's in the strip instead: a showcase, sqlstrip.test.mjs.)
  const strip = new Set(STRIP.map((e) => e.label));
  assert.deepEqual(EXAMPLES.map((e) => e.label).filter((l) => !pages.includes(l) && !strip.has(l)), []);
});

test("every example the help names is one (renamed, it would drop out of the help unsaid)", () => {
  const labels = new Set(EXAMPLES.map((e) => e.label));
  assert.deepEqual([...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example].filter((l) => !labels.has(l)), []);
});

const marked = (sql) => readSpans(sql).map(([a, b]) => sql.slice(a, b));
test("readSpans: a table's pushed columns, within(), has_tag(), nearest() and lon/lat ranges", () => {
  assert.deepEqual(marked(`select * from pois where tags ->> 'amenity' = 'cafe' and within(geom, around(x, 3)) and json_extract(tags, '$.a') = 'b'`), ["tags ->> 'amenity' = 'cafe'", "within(geom, around(x, 3))", "json_extract(tags, '$.a') = 'b'"]);
  assert.deepEqual(marked(`select * from pois where has_tag(tags, 'brand=X') and tags ->> 'a' = 'b' and name = 'Y'`), ["has_tag(tags, 'brand=X')", "tags ->> 'a' = 'b'", "name = 'Y'"]);
  assert.deepEqual(marked(`select * from pois where name match 'tim hort*' and names match 'yyz' and address match '35 dekay' and tags ->> 'a' = 'b'`), ["name match 'tim hort*'", "names match 'yyz'", "address match '35 dekay'", "tags ->> 'a' = 'b'"]);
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
});
test("readSpans: distance() under a number, either way round, and dwithin(), of a table's geom or shape (#1394)", () => {
  assert.deepEqual(marked("select 1 from pois a, pois b where distance(a.geom, b.geom) < 300"), ["distance(a.geom, b.geom) < 300"]);
  assert.deepEqual(marked("select 1 from pois c where 200 >= distance(c.geom, :at)"), ["200 >= distance(c.geom, :at)"]);
  assert.deepEqual(marked("select 1 from pois d where dwithin(d.geom, :r, 100)"), ["dwithin(d.geom, :r, 100)"]);
  assert.deepEqual(marked("select distance(a.geom, b.geom) from pois a, pois b where distance(a.geom, b.geom) > 10"), []);
});
test("readSpans: in a join, each column by its table's alias", () => {
  assert.deepEqual(marked(`select * from pois n, pois c where n.name = 'X' and within(n.geom, 'K') and c.name match 'y' and n.popularity = 1`),
    ["n.name = 'X'", "within(n.geom, 'K')", "c.name match 'y'"]);
  assert.deepEqual(marked(`select * from pois n left join pois p on p.tags ->> 'leisure' = 'playground' and within(p.geom, n.shape) where n.tags ->> 'a' = 'b'`),
    ["p.tags ->> 'leisure' = 'playground'", "within(p.geom, n.shape)", "n.tags ->> 'a' = 'b'"]);
  // (json_each's alias and nearest()'s are no table's: m.value isn't marked; nearest() is.)
  assert.deepEqual(marked(`select * from pois h left join nearest('highway=bus_stop', h.geom) n, json_each(h.members) m where h.tags ->> 'a' = 'b' and m.value = 'x' and n.name = 'y'`),
    ["nearest('highway=bus_stop', h.geom)", "h.tags ->> 'a' = 'b'"]);
  assert.deepEqual(marked(`select * from pois j where j.tags ->> 'a' = 'b' and within(j.geom, 'K') and j.name = 'X'`), ["j.tags ->> 'a' = 'b'", "within(j.geom, 'K')", "j.name = 'X'"]);
  // (Not in a having clause: checked after the read. Its subquery's where, after it, is.)
  assert.deepEqual(marked(`select name from pois where tags ->> 'a' is not null group by name having count(*) = 1 and tags ->> 'a' in ('b') order by name`), ["tags ->> 'a' is not null"]);
  assert.deepEqual(marked(`select * from pois p where p.tags ->> 'a' = 'b' and p.osm in (select j.osm from pois j where j.tags ->> 'c' = 'd' group by j.osm having j.tags ->> 'e' = 'f') and p.tags ->> 'g' = 'h'`), ["p.tags ->> 'a' = 'b'", "j.tags ->> 'c' = 'd'", "p.tags ->> 'g' = 'h'"]);
});
test("readSpans: a tag test's spellings, pois'", () => {
  assert.deepEqual(marked(`select * from pois where tags ->> 'a' in ('b', 'c') and tags ->> 'd' = :v and name = 'x'`), ["tags ->> 'a' in ('b', 'c')", "tags ->> 'd' = :v", "name = 'x'"]);
  assert.deepEqual(marked(`select * from pois p where (p.tags ->> 'a') = 'b' and json_extract(p.tags, '$.c') is not null`), ["(p.tags ->> 'a') = 'b'", "json_extract(p.tags, '$.c') is not null"]);
  assert.deepEqual(marked(`select * from pois where (tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`), ["tags ->> 'highway' = 'footway'", "tags ->> 'railway' = 'platform'"]);
  // (Nor a test the read isn't by.)
  assert.deepEqual(marked(`select * from pois p where p.tags ->> 'a' like 'b%' and p.tags ->> 'c' <> 'd'`), []);
});
test("readSpans: in a subquery or a union, the one table's", () => {
  assert.deepEqual(marked(`select * from (select * from pois where tags ->> 'a' = 'b' union all select * from pois where tags ->> 'c' = 'd')`), ["tags ->> 'a' = 'b'", "tags ->> 'c' = 'd'"]);
  assert.deepEqual(marked(`select 1 from pois h where h.tags ->> 'a' = 'b' and not exists (select 1 from pois s where s.tags ->> 'c' = 'd' and within(s.geom, around(h.geom, 8)))`),
    ["h.tags ->> 'a' = 'b'", "s.tags ->> 'c' = 'd'", "within(s.geom, around(h.geom, 8))"]);
});

test("every example is on a help page or in the strip (else no one sees it)", () => {
  const shown = new Set([...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example, ...STRIP.map((e) => e.label)]);
  assert.deepEqual(EXAMPLES.map((e) => e.label).filter((l) => !shown.has(l)), []);
});

test("examples: a label each, once; shows is map; a map one selects a shape, geom, lon and lat, or an outline()", () => {
  const labels = EXAMPLES.map((e) => e.label);
  assert.equal(new Set(labels).size, labels.length);
  for (const e of EXAMPLES) {
    assert.ok(e.label && e.sql, e.label);
    if (e.shows) assert.equal(e.shows, "map", e.label);
    // (geom only as selected, before a from: every within(geom, …) has it. Or an outline(), drawn
    // whatever its column's called. Or select * (after others or not): pois's columns, its shape among them.)
    if (e.shows === "map") assert.match(e.sql.replace(/--[^\n]*/g, ""), /\bshape\b|\bgeom\b[^]*\bfrom\b|\blon\b[^]*\blat\b|^select\s+outline\(|^select\s+(?:[^\n]*,\s*)?\*\s+from\s+pois\b/, e.label);
  }
});

test("the styling page names each column the map reads (js/sqlpage/layers.js)", async () => {
  const { STYLING } = await import("../js/sqlpage/help.js");
  const { KNOBS } = await import("../js/sqlpage/layers.js");
  assert.deepEqual(STYLING.map(([c]) => c).sort(), ["layer", "color", ...Object.keys(KNOBS), "label"].sort());
});

test("every example that shows a map has its picture (tools/sqlthumbs.mjs), each its own", async () => {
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

test("what's checked after the read: each other condition, in yellow; a like from a wildcard is one", async () => {
  const { afterSpans } = await import("../js/sqlpage/help.js");
  const after = (sql) => afterSpans(sql).map(([a, b]) => sql.slice(a, b));
  assert.deepEqual(marked("select name from pois where tags ->> 'a' = 'b' and name like '%coffee%'"), ["tags ->> 'a' = 'b'"]);
  assert.deepEqual(after("select name from pois where tags ->> 'a' = 'b' and name like '%coffee%'"), ["name like '%coffee%'"]);
  assert.deepEqual(after("select 1 from pois where popularity between 1 and 2 or (lon > 3 and tags is not null) group by name having count(*) > 1 order by 1"), ["popularity between 1 and 2", "(lon > 3 and tags is not null)", "count(*) > 1"]);
  assert.deepEqual(after("select 1 from pois a join pois b on shared_node_count(a.osm, b.osm) > 0 and a.lat > b.lat -- and x = 'where y'"), ["a.lat > b.lat"]);
});
