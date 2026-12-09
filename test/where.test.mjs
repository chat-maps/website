// Tests for js/core/where.js: filters on a layer's fields. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isFilter, filterTest, opsFor, describeFilter, addFilter } from "../js/core/where.js";
import { withoutExcluded, emptySpec, pluginLayer } from "../js/core/spec.js";
import { toDoc, fromDoc } from "../js/core/mapdoc.js";

const money = (v) => `$${v / 1000}k`;
const FIELDS = [
  { key: "sheet.c5", prop: "_sheet.c5", label: "Date sold" },
  { key: "sheet.c7", prop: "_sheet.c7", label: "Price", type: "number", format: money },
  { key: "sheet.c16", prop: "_sheet.c16", label: "Beds", type: "number" },
  { key: "sheet.c12", prop: "_sheet.c12", label: "scenario", classes: [{ value: "us", label: "us" }, { value: "either", label: "either" }, { value: "none", label: "blank" }], missing: "none" },
  { key: "census.csd", label: "municipality", value: (p) => p.csd },
];
const row = (sold, price, beds, scenario) => ({ "_sheet.c5": sold, "_sheet.c7": price, "_sheet.c16": beds, "_sheet.c12": scenario });
const ROWS = [row(undefined, 950000, 3, "us"), row("2026-03-16", 1050000, 3, "us"), row(undefined, 1200000, 4, "either"), row(undefined, 800000, 2, undefined), row("", undefined, 3, "us")];
const pick = (where) => { const t = filterTest(where, FIELDS); return ROWS.map((r, i) => (t(r) ? i : null)).filter((i) => i !== null); };

test("where: blank and has a value", () => {
  assert.deepEqual(pick([{ field: "sheet.c5", op: "blank" }]), [0, 2, 3, 4], "not sold yet: no Date sold (an empty cell counts as none)");
  assert.deepEqual(pick([{ field: "sheet.c5", op: "set" }]), [1]);
});

test("where: numbers at least and at most; no number doesn't pass", () => {
  assert.deepEqual(pick([{ field: "sheet.c16", op: ">=", value: 3 }]), [0, 1, 2, 4]);
  assert.deepEqual(pick([{ field: "sheet.c7", op: "<=", value: 1000000 }]), [0, 3]);
});

test("where: a category's values", () => {
  assert.deepEqual(pick([{ field: "sheet.c12", op: "in", value: ["us"] }]), [0, 1, 4]);
  assert.deepEqual(pick([{ field: "sheet.c12", op: "in", value: ["us", "either"] }]), [0, 1, 2, 4]);
});

test("where: filters together, and a field read by value()", () => {
  assert.deepEqual(pick([{ field: "sheet.c5", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c7", op: "<=", value: 1000000 }]), [0]);
  const t = filterTest([{ field: "census.csd", op: "in", value: ["Victoria"] }], FIELDS);
  assert.equal(t({ csd: "Victoria" }), true);
  assert.equal(t({ csd: "Saanich" }), false);
});

test("where: a field the layer doesn't have yet, or a broken filter, keeps everything", () => {
  assert.equal(filterTest([{ field: "sheet.c99", op: "blank" }], FIELDS), null);
  assert.equal(filterTest([{ field: "sheet.c7", op: ">=" }], FIELDS), null, "no number");
  assert.equal(filterTest([], FIELDS), null);
  assert.equal(isFilter({ field: "sheet.c7", op: "~", value: 1 }), false);
  assert.equal(isFilter({ field: "sheet.c12", op: "in", value: [] }), false);
  assert.equal(isFilter({ field: "sheet.c5", op: "blank" }), true);
});

test("where: what a field can be filtered by, and filters as words", () => {
  assert.deepEqual(opsFor(FIELDS[1]), [">=", "<=", "blank", "set"]);
  assert.deepEqual(opsFor(FIELDS[3]), ["in", "blank", "set"]);
  assert.deepEqual(opsFor(FIELDS[0]), ["blank", "set"]);
  assert.equal(describeFilter({ field: "sheet.c5", op: "blank" }, FIELDS[0]), "Date sold: blank");
  assert.equal(describeFilter({ field: "sheet.c7", op: "<=", value: 1100000 }, FIELDS[1]), "Price ≤ $1100k");
  assert.equal(describeFilter({ field: "sheet.c16", op: ">=", value: 3 }, FIELDS[2]), "Beds ≥ 3");
  assert.equal(describeFilter({ field: "sheet.c12", op: "in", value: ["us", "either"] }, FIELDS[3]), "scenario: us or either");
});

test("where: a new filter replaces its like on the same field", () => {
  let w = addFilter([], { field: "sheet.c5", op: "blank" });
  w = addFilter(w, { field: "sheet.c7", op: "<=", value: 1e6 });
  w = addFilter(w, { field: "sheet.c7", op: ">=", value: 5e5 });
  w = addFilter(w, { field: "sheet.c7", op: "<=", value: 9e5 });
  w = addFilter(w, { field: "sheet.c5", op: "set" });
  assert.deepEqual(w, [{ field: "sheet.c7", op: ">=", value: 5e5 }, { field: "sheet.c7", op: "<=", value: 9e5 }, { field: "sheet.c5", op: "set" }]);
});

test("where: a layer's features without those its filters leave out, counting those in the area", () => {
  const f = (i, props) => ({ type: "Feature", properties: { "@type": "sheet", "@id": `r${i}`, ...props }, geometry: { type: "Point", coordinates: [0, 0] } });
  const fc = { type: "FeatureCollection", features: [f(1, row(undefined)), f(2, row("2026-01-01")), f(3, { ...row("2026-01-02"), _outside: true })] };
  const out = withoutExcluded(fc, [], null, filterTest([{ field: "sheet.c5", op: "blank" }], FIELDS));
  assert.deepEqual(out.features.map((x) => x.properties["@id"]), ["r1"]);
  assert.equal(out._filtered, 1, "the one outside the area isn't counted");
  assert.equal(withoutExcluded(out).features.length, 3, "all of them, to filter again");
});

test("where: saved with the map, broken ones left out", () => {
  const spec = emptySpec();
  const l = pluginLayer({ plugin: "sheet", id: "1abcdefghijklmnopqrstuvwxyz" }, { label: "Houses" });
  l.where = [{ field: "sheet.c5", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c12", op: "in", value: ["us"] }];
  spec.layers.push(l);
  const doc = JSON.parse(JSON.stringify(toDoc(spec)));
  assert.deepEqual(fromDoc(doc).layers[0].where, l.where);
  doc.layers[0].where.push({ field: "sheet.c7", op: "<=", value: "lots" }, "junk");
  assert.deepEqual(fromDoc(doc).layers[0].where, l.where);
  delete l.where;
  assert.equal(toDoc(spec).layers[0].where, undefined);
});
