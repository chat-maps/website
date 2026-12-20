// The SQL page's names table's plan (js/sql/tables.js): a thing once, by its id where the
// index has them (#564), else by its name, kind and point.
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

test("names by alias: a thing once, by its id; two things alike at one point, both", () => {
  const p = TABLES.names.plan({ alias: like("tim%") });
  assert.ok(p.need.includes("osm"));
  assert.deepEqual(kept(p, [
    { name: "Tim Hortons", ...at, osm: "n1" },
    { name: "Tim Hortons", also: "Tim Hortons Express", ...at, osm: "n1" }, // its other name: once
    { name: "Tim Hortons", ...at, osm: "n2" }, // another, at the same point
  ]), ["Tim Hortons", "Tim Hortons"]);
});

test("names by alias, an index without ids: a thing once by its name, kind and point", () => {
  const p = TABLES.names.plan({ alias: like("tim%") });
  assert.deepEqual(kept(p, [{ name: "Tim Hortons", ...at }, { name: "Tim Hortons", also: "Tim Hortons Express", ...at }, { name: "Tim Hortons", ...at, x: "-8040000" }]), ["Tim Hortons", "Tim Hortons"]);
});

test("names has alias_tag and osm columns", () => {
  assert.equal(TABLES.names.cols.alias_tag, "TEXT");
  assert.equal(TABLES.names.cols.osm, "TEXT");
});
