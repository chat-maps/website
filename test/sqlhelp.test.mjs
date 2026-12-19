// The SQL page's help (js/sql/help.js): its examples' labels, its tables' columns as
// tables.js has them, and what it marks as deciding what's read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLES } from "../js/sql/examples.js";
import { TABLES as HELP, PAGE_EXAMPLES, NEAREST, readSpans } from "../js/sql/help.js";
import { TABLES } from "../js/sql/tables.js";

test("every example the help names is one (renamed, it would drop out of the help unsaid)", () => {
  const labels = new Set(EXAMPLES.map(([l]) => l));
  assert.deepEqual([...Object.values(PAGE_EXAMPLES).flat(), NEAREST.example].filter((l) => !labels.has(l)), []);
});

test("the help's tables have tables.js's columns, and mark its pushed ones", () => {
  for (const [t, d] of Object.entries(TABLES)) {
    const cols = HELP[t].cols.flatMap(([c]) => c.split(/,\s*/));
    assert.deepEqual(cols.sort(), Object.keys(d.cols).sort(), t);
    assert.deepEqual(HELP[t].cols.filter((c) => c[2] === "read").map((c) => c[0]).sort(), [...d.pushed].sort(), t);
  }
});

const marked = (sql, pushed) => readSpans(sql, pushed).map(([a, b]) => sql.slice(a, b));
test("readSpans: a table's pushed columns, within(), has_tag() and lon/lat ranges", () => {
  assert.deepEqual(marked(`select * from pois where kind = 'amenity=cafe' and within(geom, around(x, 3)) and json_extract(tags, '$.a') = 'b'`, ["kind"]), ["kind = 'amenity=cafe'", "within(geom, around(x, 3))"]);
  assert.deepEqual(marked(`select * from addresses where number = :n and street like 'king%' and lon between -80.6 and -80.4`, ["number", "street"]), ["number = :n", "street like 'king%'", "lon between -80.6 and -80.4"]);
  assert.deepEqual(marked(`select * from pois where has_tag(tags, 'brand=X') and kind = 'a=b'`, ["kind"]), ["has_tag(tags, 'brand=X')", "kind = 'a=b'"]);
  // (Not in a comment; not for a join, nor a subquery: which table is whose isn't said.)
  assert.deepEqual(marked(`-- within(geom, 'x')\nselect * from pois where kind = 'a=b'`, ["kind"]), ["kind = 'a=b'"]);
  assert.deepEqual(marked(`-- counts from the map's data\nselect * from tag_counts where key = 'amenity'`, ["key"]), ["key = 'amenity'"]);
  assert.deepEqual(marked(`select * from pois n, pois c where n.kind = 'a=b'`, ["kind"]), []);
  assert.deepEqual(marked(`select * from (select * from pois where kind = 'a=b')`, ["kind"]), []);
});
