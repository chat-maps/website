// The SQL page's strip of examples (js/sqlpage/strip.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STRIP, stripIndex } from "../js/sqlpage/strip.js";
import { EXAMPLES, thumbOf } from "../js/sqlpage/examples.js";

test("every card is an example, with a picture that exists", () => {
  for (const x of STRIP) {
    const ex = EXAMPLES.find((e) => e.label === x.label);
    assert.ok(ex, x.label);
    assert.ok(thumbOf(ex), x.label); // (its picture: the example's own)
    assert.ok(x.name);
  }
});

test("a query is its card's while it is the example's SQL", () => {
  const ex = EXAMPLES.find((e) => e.label === STRIP[2].label);
  assert.equal(stripIndex(ex.sql, EXAMPLES), 2);
  assert.equal(stripIndex(`  ${ex.sql}\n`, EXAMPLES), 2);
  assert.equal(stripIndex(ex.sql + " limit 1", EXAMPLES), -1);
});

test("a visit with no query is an empty box, nothing run; the strip's there, the Underground first", () => {
  assert.match(STRIP[0].label, /London Underground/);
  const js = readFileSync(new URL("../js/sqlpage/sql.js", import.meta.url), "utf8");
  // (Only the benchmark loads one.)
  assert.match(js, /else if \(location\.hash === "#bench"\) load\(EXAMPLES\.find\(\(e\) => e\.label === STRIP\[0\]\.label\)\)/);
  assert.match(js, /location\.hash === "#bench" \? bench\(\) : \$\("sql"\)\.value\.trim\(\) && run\(\)/);
  const html = readFileSync(new URL("../sql.html", import.meta.url), "utf8");
  for (const id of ["strip", "strip-cards", "strip-x", "strip-open"]) assert.match(html, new RegExp(`id="${id}"`));
});

test("typing a query, or opening the help, shrinks the strip", () => {
  const js = readFileSync(new URL("../js/sqlpage/sql.js", import.meta.url), "utf8");
  assert.match(js, /addEventListener\("input", \(\) => \{[^}]*leftStrip\(\);/);
  assert.match(js, /const help = \(page\) => \{ leftStrip\(\);/);
  assert.match(js, /leftStrip = \(\) => \{ if \(!\$\("strip"\)\.classList\.contains\("shrunk"\)\) shrink\(true\); \};/);
});
