// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's autocomplete (#500, js/sql/complete.js): what it offers where, and what
// it puts in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contextAt, wordsFor, placeText, insert, TABLES, COLUMNS, FUNCTIONS } from "../js/sql/complete.js";
import { TABLES as REAL, JUNCTIONS } from "../js/sql/tables.js";

// (The cursor where | is.)
const at = (s) => contextAt(s.replace("|", ""), s.indexOf("|"));

test("sql complete: its tables, columns and functions are tables.js's", () => {
  for (const t of Object.keys(REAL)) {
    assert.ok(TABLES.includes(t), t);
    assert.deepEqual(COLUMNS[t], Object.keys(REAL[t].cols), t);
  }
  assert.deepEqual(COLUMNS.junctions, Object.keys(JUNCTIONS.cols));
  const src = readFileSync(new URL("../js/sql/tables.js", import.meta.url), "utf8");
  const made = [...src.matchAll(/createFunction\("([a-z_]+)"|raw\("([a-z_]+)"|name: "([a-z_]+)", arity/g)].map((m) => m[1] || m[2] || m[3]);
  assert.deepEqual([...new Set(made)].sort(), [...FUNCTIONS].sort());
});

test("sql complete: a place inside within(), intersects(), outline() and osm_id()'s quotes", () => {
  const q = "select * from pois where within(geom, '";
  assert.deepEqual(at(`${q}Wat|`), { kind: "place", prefix: "Wat", from: q.length - 1, to: q.length + 3, closed: false });
  assert.deepEqual(at(`${q}Wat|erloo') limit 5`), { kind: "place", prefix: "Wat", from: q.length - 1, to: q.length + 9, closed: true });
  assert.equal(at("select outline('Kitch|')").prefix, "Kitch");
  assert.equal(at("select osm_id('Par|')").prefix, "Par");
  assert.equal(at("select * from pois where intersects(shape, 'Seat|')").prefix, "Seat");
  // (A ' in it, doubled.)
  assert.equal(at("select outline('Val-d''O|')").prefix, "Val-d'O");
  // (Not another argument, nor another function's string, nor after the closing quote.)
  assert.equal(at("select within('Wat|', geom)"), null);
  assert.equal(at("select * from pois where name = 'Wat|'"), null);
  assert.equal(at("select * from pois where has_tag(tags, 'amen|')"), null);
  assert.equal(at("select outline('Kitchener')|"), null);
  // (A call inside the place's: still within()'s second.)
  assert.equal(at("select * from pois where within(centroid(geom), 'Wat|')").prefix, "Wat");
});

test("sql complete: a word as it's typed, its query's tables' columns first", () => {
  assert.deepEqual(at("select * from pois where wi|"), { kind: "word", prefix: "wi", from: 25, to: 27 });
  assert.equal(at("select * from pois where wi| and x").prefix, "wi", "in the middle too");
  assert.equal(at("select * from pois where w|ithin"), null, "only at a word's end");
  assert.equal(at("select p.na| from pois p"), null, "not after a dot");
  assert.deepEqual(wordsFor("wi"), ["within", "with"]);
  assert.deepEqual(wordsFor("si", "select * from pois"), ["size_m2"]);
  assert.equal(wordsFor("st", "select * from addresses")[0], "street");
  assert.equal(wordsFor("na", "select * from names")[0], "name");
  assert.ok(!wordsFor("within").includes("within"), "not the word typed whole");
  assert.deepEqual(wordsFor("WI"), ["within", "with"], "any case");
  assert.deepEqual(wordsFor(""), []);
});

test("sql complete: a place put in as within() would find it, else by its id", async () => {
  const places = {
    Waterloo: { osm: "r1", name: "Waterloo", context: "Wallonia, Belgium" },
    "Waterloo, Ontario": { osm: "r2", name: "Waterloo", context: "Ontario, Canada" },
    Kitchener: { osm: "r3", name: "Kitchener", context: "Ontario, Canada" },
  };
  const search = async (q) => (places[q] ? [places[q]] : []);
  assert.equal(await placeText({ osm: "r3", name: "Kitchener", context: "Ontario, Canada" }, search), "Kitchener");
  assert.equal(await placeText({ osm: "r2", name: "Waterloo", context: "Ontario, Canada" }, search), "Waterloo, Ontario");
  assert.equal(await placeText({ osm: "r9", name: "Waterloo", context: "Iowa, United States" }, search), "r9");
  assert.deepEqual(insert("select outline('Wat", contextAt("select outline('Wat", 19), "Waterloo, Ontario"), { sql: "select outline('Waterloo, Ontario'", pos: 34 });
  assert.deepEqual(insert("select outline('Wat') x", contextAt("select outline('Wat') x", 19), "Val-d'Or"), { sql: "select outline('Val-d''Or') x", pos: 26 });
  assert.deepEqual(insert("select * from pois where wi", contextAt("select * from pois where wi", 27), "within"), { sql: "select * from pois where within", pos: 31 });
});
