// The SQL page's names table's plan (js/sql/tables.js): a row for each name that matches,
// each once (#564).
import test from "node:test";
import assert from "node:assert/strict";
import { TABLES } from "../js/sql/tables.js";

const like = (v) => [{ op: "like", v }];
// Which rows of a batch (the reader's columns) a plan keeps, as their alias.
const kept = (plan, rows) => {
  const cols = {};
  for (const k of ["name", "also", "kind", "x", "y", "osm"]) cols[k] = rows.map((r) => r[k] ?? "");
  return rows.filter((_, i) => plan.test({ cols }, i)).map((r) => r.also || r.name);
};
const at = { kind: "amenity=cafe", x: "-8050000", y: "4345000" };

test("names by alias: a row for each of a thing's names that match, not one per thing", () => {
  const p = TABLES.names.plan({ alias: like("tim%") });
  assert.deepEqual(kept(p, [
    { name: "Tim Hortons", ...at, osm: "n1" },
    { name: "Tim Hortons", also: "Tim Hortons Express", ...at, osm: "n1" },
    { name: "Tim Hortons", ...at, osm: "n2" },
  ]), ["Tim Hortons", "Tim Hortons Express", "Tim Hortons"]);
});

test("names by '%word%': a row read under two of its words, once; two things alike, both", () => {
  const p = TABLES.names.plan({ alias: like("%library%") });
  const bar = { name: "Library Hotel Library Bar", ...at };
  assert.deepEqual(kept(p, [{ ...bar, osm: "n1" }, { ...bar, osm: "n1" }, { ...bar, osm: "n2" }]), [bar.name, bar.name]);
  assert.deepEqual(kept(p, [bar, bar, { ...bar, x: "-8040000" }]), [bar.name, bar.name]); // (no ids)
});

test("names has alias_key and osm columns", () => {
  assert.equal(TABLES.names.cols.alias_key, "TEXT");
  assert.equal(TABLES.names.cols.osm, "TEXT");
});

test("osm: names' from base 36, pois' as OSM has it", async () => {
  const { textOf } = await import("../js/sql/tables.js");
  assert.equal(textOf("names", "osm", "r1871t"), `r${parseInt("1871t", 36)}`);
  assert.equal(textOf("pois", "osm", "r2062153"), "r2062153");
  assert.equal(textOf("pois", "osm", ""), null);
  assert.equal(textOf("names", "alias_key", "5"), "old_name");
});
