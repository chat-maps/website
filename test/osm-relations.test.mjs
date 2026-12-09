import { test } from "node:test";
import assert from "node:assert/strict";
import { closeGaps, oplUnescape, parseOplRelation } from "../tools/osm-relations.mjs";

test("oplUnescape decodes %hex% escapes", () => {
  assert.equal(oplUnescape("Ilha%20%da%20%Eva"), "Ilha da Eva");
  assert.equal(oplUnescape("%13d3%x"), "Ꮣx");
  assert.equal(oplUnescape("a%2c%b"), "a,b");
});

test("parseOplRelation reads tags and members", () => {
  const r = parseOplRelation(
    "r4139 v86 dV c187 t2026-08-06T01:44:52Z i44 uw Tadmin_level=9,boundary=administrative,name=Nord%20%schwaben Mw207@outer,w15@inner,n74@label,n74@admin_centre,r9@subarea",
  );
  assert.equal(r.id, 4139);
  assert.deepEqual(r.tags, { admin_level: "9", boundary: "administrative", name: "Nord schwaben" });
  assert.deepEqual(r.members, [
    { type: "w", ref: 207, role: "outer" },
    { type: "w", ref: 15, role: "inner" },
    { type: "n", ref: 74, role: "label" },
    { type: "n", ref: 74, role: "admin_centre" },
    { type: "r", ref: 9, role: "subarea" },
  ]);
});

test("parseOplRelation copes with no tags, no members, and non-relations", () => {
  assert.deepEqual(parseOplRelation("r5 v1 dV c1 t2020-01-01T00:00:00Z i1 u T M"), { id: 5, tags: {}, members: [] });
  assert.equal(parseOplRelation("w5 v1 dV c1 t2020-01-01T00:00:00Z i1 u T Nn1,n2"), null);
});

test("closeGaps joins the nearest dangling ends first, each once", () => {
  // Two gaps: 0-1 is ~111 m, 2-3 is ~1.1 km; 1-2 is nearer than 2-3 but 1 is taken.
  const ends = [[0, 0], [0.001, 0], [0.005, 0], [0.015, 0]];
  assert.deepEqual(closeGaps(ends), [
    [[0, 0], [0.001, 0]],
    [[0.005, 0], [0.015, 0]],
  ]);
});

test("closeGaps leaves gaps longer than the limit, and an odd end over", () => {
  assert.deepEqual(closeGaps([[0, 0], [2, 0]], 100000), []);
  assert.equal(closeGaps([[0, 0], [0.001, 0], [0.002, 0]]).length, 1);
});
